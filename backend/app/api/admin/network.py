import glob
import ipaddress
import os
import shutil
import subprocess
from typing import Any, Dict, List, Optional

import yaml
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_roles
from app.core.database import get_db
from app.core.security import UserRole
from app.models.audit import AuditAction, AuditLog
from app.models.user import User

router = APIRouter(prefix="/network", tags=["Super Admin - Réseau Serveur (Netplan)"])

HOST_NETPLAN_DIR = os.getenv("HOST_NETPLAN_DIR", "/host/etc/netplan")


class InterfaceConfig(BaseModel):
    name: str
    dhcp4: bool = False
    address: str = ""  # ex: 10.20.14.142/25
    gateway: str = ""  # ex: 10.20.14.245
    nameservers: List[str] = []
    search_domains: List[str] = []
    is_default_route: bool = False
    policy_routing: bool = True


class NetplanUpdateRequest(BaseModel):
    filename: Optional[str] = None
    mode: str = "structured"  # "structured" | "raw"
    interfaces: Optional[List[InterfaceConfig]] = None
    raw_yaml: Optional[str] = None
    dry_run: bool = False  # True => netplan generate uniquement, sans apply


def _run_host_cmd(args: List[str], timeout: int = 15) -> subprocess.CompletedProcess:
    """Exécute une commande dans les namespaces de l'hôte Linux (PID 1) via nsenter."""
    full_cmd = ["nsenter", "-t", "1", "-m", "-u", "-i", "-n", "-p", "--"] + args
    return subprocess.run(
        full_cmd,
        capture_output=True,
        text=True,
        timeout=timeout,
    )


def _find_netplan_file(requested_filename: Optional[str] = None) -> str:
    if not os.path.isdir(HOST_NETPLAN_DIR):
        raise HTTPException(
            status_code=503,
            detail=f"Répertoire Netplan introuvable ({HOST_NETPLAN_DIR}). Vérifiez le montage Docker /etc/netplan.",
        )

    if requested_filename:
        safe_name = os.path.basename(requested_filename)
        if not safe_name.endswith((".yaml", ".yml")):
            raise HTTPException(status_code=400, detail="Le fichier Netplan doit se terminer par .yaml ou .yml.")
        return os.path.join(HOST_NETPLAN_DIR, safe_name)

    candidates = sorted(
        glob.glob(os.path.join(HOST_NETPLAN_DIR, "*.yaml"))
        + glob.glob(os.path.join(HOST_NETPLAN_DIR, "*.yml"))
    )
    if candidates:
        return candidates[0]
    return os.path.join(HOST_NETPLAN_DIR, "50-cloud-init.yaml")


def _parse_netplan_to_interfaces(parsed: Dict[str, Any]) -> List[Dict[str, Any]]:
    eths = (parsed or {}).get("network", {}).get("ethernets", {}) or {}
    result: List[Dict[str, Any]] = []

    for name, cfg in eths.items():
        if not isinstance(cfg, dict):
            continue
        dhcp4 = bool(cfg.get("dhcp4", False))
        addresses = cfg.get("addresses") or []
        addr = str(addresses[0]) if addresses else ""

        ns_block = cfg.get("nameservers") or {}
        nameservers = [str(x) for x in (ns_block.get("addresses") or [])]
        search_domains = [str(x) for x in (ns_block.get("search") or [])]

        gateway = str(cfg.get("gateway4") or "")
        is_default_route = bool(gateway)
        policy_routing = bool(cfg.get("routing-policy"))

        for r in cfg.get("routes") or []:
            if not isinstance(r, dict):
                continue
            to_val = str(r.get("to") or "")
            via_val = str(r.get("via") or "")
            table_val = r.get("table")
            if to_val in ("default", "0.0.0.0/0") and via_val:
                if not gateway:
                    gateway = via_val
                if table_val is None:
                    is_default_route = True
                else:
                    policy_routing = True

        result.append(
            {
                "name": str(name),
                "dhcp4": dhcp4,
                "address": addr,
                "gateway": gateway,
                "nameservers": nameservers,
                "search_domains": search_domains,
                "is_default_route": is_default_route,
                "policy_routing": policy_routing,
            }
        )

    return result


def _build_netplan_yaml(interfaces: List[InterfaceConfig]) -> str:
    if not interfaces:
        raise HTTPException(status_code=400, detail="Au moins une interface réseau est requise.")

    ethernets: Dict[str, Any] = {}
    table_id = 100

    for iface in interfaces:
        if_name = iface.name.strip()
        if not if_name:
            raise HTTPException(status_code=400, detail="Le nom d'une interface ne peut pas être vide.")

        block: Dict[str, Any] = {}
        if iface.dhcp4:
            block["dhcp4"] = True
        else:
            addr_str = iface.address.strip()
            if not addr_str:
                raise HTTPException(
                    status_code=400,
                    detail=f"L'interface {if_name} doit avoir une adresse IP/CIDR (ex: 10.20.14.142/25) ou DHCP activé.",
                )
            try:
                ip_iface = ipaddress.IPv4Interface(addr_str)
            except Exception:
                raise HTTPException(
                    status_code=400,
                    detail=f"Adresse CIDR invalide pour {if_name} : '{addr_str}' (attendu ex: 10.20.14.142/25).",
                )

            block["addresses"] = [str(ip_iface)]

            ns_clean = [s.strip() for s in iface.nameservers if s.strip()]
            dom_clean = [d.strip() for d in iface.search_domains if d.strip()]
            if ns_clean or dom_clean:
                ns_dict: Dict[str, Any] = {}
                if ns_clean:
                    ns_dict["addresses"] = ns_clean
                if dom_clean:
                    ns_dict["search"] = dom_clean
                block["nameservers"] = ns_dict

            gw_str = iface.gateway.strip()
            if gw_str:
                try:
                    ipaddress.IPv4Address(gw_str)
                except Exception:
                    raise HTTPException(
                        status_code=400,
                        detail=f"Passerelle IPv4 invalide pour {if_name} : '{gw_str}'.",
                    )

                routes: List[Dict[str, Any]] = []
                if iface.is_default_route:
                    routes.append({"to": "default", "via": gw_str})

                if iface.policy_routing:
                    routes.append(
                        {
                            "to": str(ip_iface.network),
                            "scope": "link",
                            "table": table_id,
                        }
                    )
                    routes.append(
                        {
                            "to": "default",
                            "via": gw_str,
                            "table": table_id,
                        }
                    )
                    block["routing-policy"] = [
                        {
                            "from": f"{ip_iface.ip}/32",
                            "table": table_id,
                        }
                    ]
                    table_id += 100

                if routes:
                    block["routes"] = routes

        ethernets[if_name] = block

    doc = {
        "network": {
            "version": 2,
            "ethernets": ethernets,
        }
    }
    return yaml.safe_dump(doc, sort_keys=False, default_flow_style=False, allow_unicode=True)


def _collect_live_network_state() -> Dict[str, Any]:
    state: Dict[str, Any] = {
        "interfaces_live": [],
        "routes_main": "",
        "rules": "",
        "host_access_ok": False,
        "error": None,
    }
    try:
        r_addr = _run_host_cmd(["ip", "-brief", "addr"])
        r_route = _run_host_cmd(["ip", "route"])
        r_rule = _run_host_cmd(["ip", "rule"])

        if r_addr.returncode == 0:
            state["host_access_ok"] = True
            live_list = []
            for line in r_addr.stdout.splitlines():
                parts = line.split()
                if len(parts) < 2:
                    continue
                if_name = parts[0]
                if if_name == "lo" or if_name.startswith(("veth", "br-", "docker")):
                    continue
                status = parts[1]
                addrs = [p for p in parts[2:] if not p.startswith("fe80::")]
                live_list.append({"name": if_name, "status": status, "addresses": addrs})
            state["interfaces_live"] = live_list
        else:
            state["error"] = r_addr.stderr.strip() or "Impossible d'interroger les interfaces de l'hôte."

        state["routes_main"] = r_route.stdout.strip()
        state["rules"] = r_rule.stdout.strip()
    except Exception as exc:
        state["error"] = str(exc)

    return state


@router.get("/netplan")
async def get_netplan_config(
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
):
    """Lit la configuration Netplan actuelle et l'état réseau en direct de l'hôte (Super Admin)."""
    target_path = _find_netplan_file()
    filename = os.path.basename(target_path)
    backup_path = target_path + ".bak"

    raw_yaml = ""
    interfaces: List[Dict[str, Any]] = []
    if os.path.exists(target_path):
        with open(target_path, "r", encoding="utf-8") as f:
            raw_yaml = f.read()
        try:
            parsed = yaml.safe_load(raw_yaml) or {}
            interfaces = _parse_netplan_to_interfaces(parsed)
        except Exception:
            interfaces = []

    live_state = _collect_live_network_state()
    return {
        "filename": filename,
        "has_backup": os.path.exists(backup_path),
        "raw_yaml": raw_yaml,
        "interfaces": interfaces,
        "live": live_state,
    }


@router.post("/netplan")
async def update_netplan_config(
    payload: NetplanUpdateRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
):
    """Valide (netplan generate) et applique (netplan apply) la configuration Netplan avec sauvegarde auto."""
    target_path = _find_netplan_file(payload.filename)
    backup_path = target_path + ".bak"

    if payload.mode == "raw":
        if not payload.raw_yaml or not payload.raw_yaml.strip():
            raise HTTPException(status_code=400, detail="Le contenu YAML Netplan ne peut pas être vide.")
        new_yaml = payload.raw_yaml.strip() + "\n"
        try:
            parsed = yaml.safe_load(new_yaml)
            if not isinstance(parsed, dict) or "network" not in parsed:
                raise ValueError("La clé racine 'network:' est obligatoire.")
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Erreur de syntaxe YAML : {exc}")
    else:
        if payload.interfaces is None:
            raise HTTPException(status_code=400, detail="Liste d'interfaces manquante.")
        new_yaml = _build_netplan_yaml(payload.interfaces)

    # 1. Sauvegarde de l'existant avant toute écriture
    had_existing = os.path.exists(target_path)
    previous_content = ""
    if had_existing:
        with open(target_path, "r", encoding="utf-8") as f:
            previous_content = f.read()
        shutil.copy2(target_path, backup_path)

    # 2. Écriture temporaire et validation stricte via `netplan generate`
    try:
        with open(target_path, "w", encoding="utf-8") as f:
            f.write(new_yaml)
        os.chmod(target_path, 0o600)

        gen_res = _run_host_cmd(["netplan", "generate"], timeout=15)
        if gen_res.returncode != 0:
            # Restauration automatique en cas d'erreur Netplan
            if had_existing:
                with open(target_path, "w", encoding="utf-8") as f:
                    f.write(previous_content)
                os.chmod(target_path, 0o600)
            raise HTTPException(
                status_code=400,
                detail=f"Validation Netplan échouée (configuration précédente restaurée) : {gen_res.stderr.strip() or gen_res.stdout.strip()}",
            )

        if payload.dry_run:
            # En mode test uniquement, on restaure le fichier d'origine
            if had_existing:
                with open(target_path, "w", encoding="utf-8") as f:
                    f.write(previous_content)
                os.chmod(target_path, 0o600)
            return {
                "success": True,
                "dry_run": True,
                "message": "Syntaxe Netplan validée avec succès (netplan generate OK, aucune modification appliquée).",
                "generated_yaml": new_yaml,
            }

        # 3. Application effective via `netplan apply`
        apply_res = _run_host_cmd(["netplan", "apply"], timeout=20)
        if apply_res.returncode != 0:
            if had_existing:
                with open(target_path, "w", encoding="utf-8") as f:
                    f.write(previous_content)
                os.chmod(target_path, 0o600)
                _run_host_cmd(["netplan", "apply"], timeout=20)
            raise HTTPException(
                status_code=500,
                detail=f"Échec de netplan apply (rollback effectué) : {apply_res.stderr.strip() or apply_res.stdout.strip()}",
            )
    except HTTPException:
        raise
    except Exception as exc:
        if had_existing:
            with open(target_path, "w", encoding="utf-8") as f:
                f.write(previous_content)
            os.chmod(target_path, 0o600)
        raise HTTPException(status_code=500, detail=f"Erreur lors de l'application Netplan : {exc}")

    # Audit log
    try:
        db.add(
            AuditLog(
                user_id=current_user.id,
                action=AuditAction.SYSTEM_SETTING_UPDATED if hasattr(AuditAction, "SYSTEM_SETTING_UPDATED") else AuditAction.USER_UPDATED,
                entity_type="server_network",
                details={"filename": os.path.basename(target_path), "mode": payload.mode},
                ip_address=request.client.host if request.client else None,
            )
        )
        await db.commit()
    except Exception:
        await db.rollback()

    return {
        "success": True,
        "dry_run": False,
        "message": "Configuration Netplan validée et appliquée avec succès.",
        "generated_yaml": new_yaml,
        "live": _collect_live_network_state(),
    }


@router.post("/netplan/restore")
async def restore_netplan_backup(
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
):
    """Restaure la dernière sauvegarde (.bak) et réapplique Netplan."""
    target_path = _find_netplan_file()
    backup_path = target_path + ".bak"
    if not os.path.exists(backup_path):
        raise HTTPException(status_code=404, detail="Aucune sauvegarde Netplan (.bak) disponible.")

    shutil.copy2(backup_path, target_path)
    os.chmod(target_path, 0o600)

    gen_res = _run_host_cmd(["netplan", "generate"], timeout=15)
    if gen_res.returncode != 0:
        raise HTTPException(status_code=500, detail=f"Erreur lors de la validation du backup : {gen_res.stderr.strip()}")

    apply_res = _run_host_cmd(["netplan", "apply"], timeout=20)
    if apply_res.returncode != 0:
        raise HTTPException(status_code=500, detail=f"Erreur lors de l'application du backup : {apply_res.stderr.strip()}")

    with open(target_path, "r", encoding="utf-8") as f:
        restored_yaml = f.read()

    return {
        "success": True,
        "message": "Sauvegarde Netplan restaurée et appliquée avec succès.",
        "raw_yaml": restored_yaml,
        "live": _collect_live_network_state(),
    }
