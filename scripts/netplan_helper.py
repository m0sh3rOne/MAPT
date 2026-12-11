#!/usr/bin/env python3
"""
mapt-netplan-helper — Micro-service système isolé pour la gestion Netplan de MAPT.

Écoute uniquement sur un socket Unix local (/run/mapt-netplan/helper.sock) sans aucun
port réseau. N'accepte qu'une liste blanche stricte de 4 actions JSON :
  - get_state : lit le fichier Netplan et l'état ip addr / ip route / ip rule
  - validate  : valide un YAML via `netplan generate` (sans appliquer)
  - apply     : sauvegarde .bak, valide `netplan generate`, applique `netplan apply` (rollback auto)
  - restore   : restaure .bak et réapplique Netplan

Permet de retirer `privileged: true` et `pid: host` du conteneur `mapt-backend`.
"""

import glob
import json
import os
import shutil
import socket
import subprocess
import sys

import yaml

SOCKET_DIR = "/run/mapt-netplan"
SOCKET_PATH = os.path.join(SOCKET_DIR, "helper.sock")
NETPLAN_DIR = "/etc/netplan"


def find_netplan_file(requested_filename=None):
    if requested_filename:
        safe = os.path.basename(str(requested_filename))
        if not safe.endswith((".yaml", ".yml")):
            raise ValueError("Le fichier Netplan doit se terminer par .yaml ou .yml.")
        return os.path.join(NETPLAN_DIR, safe)

    candidates = sorted(
        glob.glob(os.path.join(NETPLAN_DIR, "*.yaml"))
        + glob.glob(os.path.join(NETPLAN_DIR, "*.yml"))
    )
    if candidates:
        return candidates[0]
    return os.path.join(NETPLAN_DIR, "50-cloud-init.yaml")


def run_cmd(args, timeout=20):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout)


def collect_live_state():
    state = {
        "interfaces_live": [],
        "routes_main": "",
        "rules": "",
        "host_access_ok": False,
        "error": None,
    }
    try:
        r_addr = run_cmd(["ip", "-brief", "addr"], timeout=10)
        r_route = run_cmd(["ip", "route"], timeout=10)
        r_rule = run_cmd(["ip", "rule"], timeout=10)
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
            state["error"] = r_addr.stderr.strip() or "Impossible d'interroger ip addr."
        state["routes_main"] = r_route.stdout.strip()
        state["rules"] = r_rule.stdout.strip()
    except Exception as exc:
        state["error"] = str(exc)
    return state


def handle_request(req):
    action = req.get("action")
    if action == "get_state":
        target_path = find_netplan_file(req.get("filename"))
        raw_yaml = ""
        if os.path.exists(target_path):
            with open(target_path, "r", encoding="utf-8") as f:
                raw_yaml = f.read()
        return {
            "ok": True,
            "filename": os.path.basename(target_path),
            "has_backup": os.path.exists(target_path + ".bak"),
            "raw_yaml": raw_yaml,
            "live": collect_live_state(),
        }

    if action in ("validate", "apply"):
        new_yaml = str(req.get("raw_yaml") or "").strip()
        if not new_yaml:
            return {"ok": False, "status": 400, "error": "Contenu YAML Netplan vide."}
        new_yaml += "\n"
        try:
            parsed = yaml.safe_load(new_yaml)
            if not isinstance(parsed, dict) or "network" not in parsed:
                return {"ok": False, "status": 400, "error": "La clé racine 'network:' est obligatoire."}
        except Exception as exc:
            return {"ok": False, "status": 400, "error": f"Erreur de syntaxe YAML : {exc}"}

        target_path = find_netplan_file(req.get("filename"))
        backup_path = target_path + ".bak"
        had_existing = os.path.exists(target_path)
        previous_content = ""
        if had_existing:
            with open(target_path, "r", encoding="utf-8") as f:
                previous_content = f.read()
            shutil.copy2(target_path, backup_path)

        try:
            with open(target_path, "w", encoding="utf-8") as f:
                f.write(new_yaml)
            os.chmod(target_path, 0o600)

            gen_res = run_cmd(["netplan", "generate"], timeout=15)
            if gen_res.returncode != 0:
                if had_existing:
                    with open(target_path, "w", encoding="utf-8") as f:
                        f.write(previous_content)
                    os.chmod(target_path, 0o600)
                return {
                    "ok": False,
                    "status": 400,
                    "error": f"Validation Netplan échouée (configuration précédente restaurée) : {gen_res.stderr.strip() or gen_res.stdout.strip()}",
                }

            if action == "validate":
                if had_existing:
                    with open(target_path, "w", encoding="utf-8") as f:
                        f.write(previous_content)
                    os.chmod(target_path, 0o600)
                return {
                    "ok": True,
                    "dry_run": True,
                    "message": "Syntaxe Netplan validée avec succès (netplan generate OK, aucune modification appliquée).",
                    "generated_yaml": new_yaml,
                }

            apply_res = run_cmd(["netplan", "apply"], timeout=20)
            if apply_res.returncode != 0:
                if had_existing:
                    with open(target_path, "w", encoding="utf-8") as f:
                        f.write(previous_content)
                    os.chmod(target_path, 0o600)
                    run_cmd(["netplan", "apply"], timeout=20)
                return {
                    "ok": False,
                    "status": 500,
                    "error": f"Échec de netplan apply (rollback effectué) : {apply_res.stderr.strip() or apply_res.stdout.strip()}",
                }

            return {
                "ok": True,
                "dry_run": False,
                "message": "Configuration Netplan validée et appliquée avec succès.",
                "generated_yaml": new_yaml,
                "live": collect_live_state(),
            }
        except Exception as exc:
            if had_existing:
                with open(target_path, "w", encoding="utf-8") as f:
                    f.write(previous_content)
                os.chmod(target_path, 0o600)
            return {"ok": False, "status": 500, "error": f"Erreur lors de l'application Netplan : {exc}"}

    if action == "restore":
        target_path = find_netplan_file(req.get("filename"))
        backup_path = target_path + ".bak"
        if not os.path.exists(backup_path):
            return {"ok": False, "status": 404, "error": "Aucune sauvegarde Netplan (.bak) disponible."}
        shutil.copy2(backup_path, target_path)
        os.chmod(target_path, 0o600)
        gen_res = run_cmd(["netplan", "generate"], timeout=15)
        if gen_res.returncode != 0:
            return {"ok": False, "status": 500, "error": f"Erreur lors de la validation du backup : {gen_res.stderr.strip()}"}
        apply_res = run_cmd(["netplan", "apply"], timeout=20)
        if apply_res.returncode != 0:
            return {"ok": False, "status": 500, "error": f"Erreur lors de l'application du backup : {apply_res.stderr.strip()}"}
        with open(target_path, "r", encoding="utf-8") as f:
            restored_yaml = f.read()
        return {
            "ok": True,
            "message": "Sauvegarde Netplan restaurée et appliquée avec succès.",
            "raw_yaml": restored_yaml,
            "live": collect_live_state(),
        }

    return {"ok": False, "status": 400, "error": f"Action non autorisée : {action}"}


def serve():
    os.makedirs(SOCKET_DIR, exist_ok=True)
    if os.path.exists(SOCKET_PATH):
        os.unlink(SOCKET_PATH)

    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(SOCKET_PATH)
    os.chmod(SOCKET_PATH, 0o660)
    # Permet au conteneur mapt-backend (root interne) de parler au socket monté
    os.chmod(SOCKET_PATH, 0o666)
    srv.listen(8)
    print(f"[mapt-netplan-helper] Listening on {SOCKET_PATH}", flush=True)

    while True:
        conn, _ = srv.accept()
        try:
            conn.settimeout(10)
            chunks = []
            while True:
                data = conn.recv(65536)
                if not data:
                    break
                chunks.append(data)
                if b"\n" in data:
                    break
            raw = b"".join(chunks).decode("utf-8", errors="replace").strip()
            if not raw:
                continue
            try:
                req = json.loads(raw)
                resp = handle_request(req)
            except Exception as exc:
                resp = {"ok": False, "status": 400, "error": str(exc)}
            conn.sendall((json.dumps(resp) + "\n").encode("utf-8"))
        except Exception as exc:
            print(f"[mapt-netplan-helper] Error: {exc}", file=sys.stderr, flush=True)
        finally:
            conn.close()


if __name__ == "__main__":
    serve()
