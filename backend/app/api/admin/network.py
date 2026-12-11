import ipaddress
import json
import os
import socket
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

NETPLAN_HELPER_SOCK = os.getenv("NETPLAN_HELPER_SOCK", "/run/mapt-netplan/helper.sock")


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


def _call_netplan_helper(payload: Dict[str, Any], timeout: int = 25) -> Dict[str, Any]:
    """Communique avec le micro-service hôte isolé `mapt-netplan-helper` via socket Unix."""
    if not os.path.exists(NETPLAN_HELPER_SOCK):
        raise HTTPException(
            status_code=503,
            detail=(
                "Service système mapt-netplan-helper non actif sur l'hôte "
                f"(socket {NETPLAN_HELPER_SOCK} introuvable). "
                "Exécutez le script de mise à jour serveur pour l'activer."
            ),
        )
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(timeout)
            sock.connect(NETPLAN_HELPER_SOCK)
            sock.sendall((json.dumps(payload) + "\n").encode("utf-8"))
            sock.shutdown(socket.SHUT_WR)
            chunks = []
            while True:
                data = sock.recv(65536)
                if not data:
                    break
                chunks.append(data)
        resp = json.loads(b"".join(chunks).decode("utf-8"))
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=503,
            detail=f"Impossible de contacter mapt-netplan-helper : {exc}",
        )

    if not resp.get("ok"):
        raise HTTPException(
            status_code=int(resp.get("status") or 500),
            detail=resp.get("error") or "Erreur du service mapt-netplan-helper.",
        )
    return resp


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


@router.get("/netplan")
async def get_netplan_config(
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
):
    """Lit la configuration Netplan actuelle et l'état réseau en direct via le helper isolé."""
    resp = _call_netplan_helper({"action": "get_state"})
    raw_yaml = resp.get("raw_yaml") or ""
    interfaces: List[Dict[str, Any]] = []
    if raw_yaml:
        try:
            parsed = yaml.safe_load(raw_yaml) or {}
            interfaces = _parse_netplan_to_interfaces(parsed)
        except Exception:
            interfaces = []

    return {
        "filename": resp.get("filename") or "50-cloud-init.yaml",
        "has_backup": bool(resp.get("has_backup")),
        "raw_yaml": raw_yaml,
        "interfaces": interfaces,
        "live": resp.get("live") or {},
    }


@router.post("/netplan")
async def update_netplan_config(
    payload: NetplanUpdateRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
):
    """Valide (netplan generate) et applique (netplan apply) la configuration Netplan via le helper isolé."""
    if payload.mode == "raw":
        if not payload.raw_yaml or not payload.raw_yaml.strip():
            raise HTTPException(status_code=400, detail="Le contenu YAML Netplan ne peut pas être vide.")
        new_yaml = payload.raw_yaml.strip() + "\n"
    else:
        if payload.interfaces is None:
            raise HTTPException(status_code=400, detail="Liste d'interfaces manquante.")
        new_yaml = _build_netplan_yaml(payload.interfaces)

    action = "validate" if payload.dry_run else "apply"
    resp = _call_netplan_helper(
        {
            "action": action,
            "filename": payload.filename,
            "raw_yaml": new_yaml,
        }
    )

    if not payload.dry_run:
        try:
            db.add(
                AuditLog(
                    user_id=current_user.id,
                    action=AuditAction.SYSTEM_SETTING_UPDATED if hasattr(AuditAction, "SYSTEM_SETTING_UPDATED") else AuditAction.USER_UPDATED,
                    entity_type="server_network",
                    details={"filename": payload.filename or "50-cloud-init.yaml", "mode": payload.mode},
                    ip_address=request.client.host if request.client else None,
                )
            )
            await db.commit()
        except Exception:
            await db.rollback()

    return {
        "success": True,
        "dry_run": payload.dry_run,
        "message": resp.get("message") or "Opération Netplan réussie.",
        "generated_yaml": resp.get("generated_yaml") or new_yaml,
        "live": resp.get("live"),
    }


@router.post("/netplan/restore")
async def restore_netplan_backup(
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
):
    """Restaure la dernière sauvegarde (.bak) et réapplique Netplan via le helper isolé."""
    resp = _call_netplan_helper({"action": "restore"})
    return {
        "success": True,
        "message": resp.get("message") or "Sauvegarde restaurée.",
        "raw_yaml": resp.get("raw_yaml") or "",
        "live": resp.get("live"),
    }
