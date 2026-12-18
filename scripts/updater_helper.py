#!/usr/bin/env python3
"""
mapt-updater — Micro-service système isolé pour la mise à jour de MAPT depuis l'interface web.

Écoute uniquement sur un socket Unix local (/run/mapt-updater/updater.sock) sans aucun
port réseau. N'accepte qu'une liste blanche stricte de 3 actions JSON :
  - check  : compare le dépôt local /opt/MAPT avec origin/main sur GitHub
  - update : lance la mise à jour détachée via scripts/update-server-production.sh
  - status : retourne l'état courant et les dernières lignes de /var/log/mapt-update.log

Permet au Super Admin de mettre à jour MAPT depuis le frontend sans accès SSH ni
donner de privilèges root / Docker au conteneur mapt-backend.
"""

import json
import os
import re
import socket
import subprocess
import sys
import threading
from datetime import datetime, timezone

SOCKET_DIR = "/run/mapt-updater"
SOCKET_PATH = os.path.join(SOCKET_DIR, "updater.sock")
STATE_DIR = "/var/lib/mapt-updater"
STATE_FILE = os.path.join(STATE_DIR, "status.json")
LOG_FILE = "/var/log/mapt-update.log"
MAPT_DIR = os.environ.get("MAPT_DIR", "/opt/MAPT")

ANSI_RE = re.compile(r"\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])")
_update_lock = threading.Lock()


def utc_now_iso():
    return datetime.now(timezone.utc).isoformat()


def run_git(args, timeout=25, insecure_ssl=False):
    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"
    if os.path.exists("/etc/ssl/certs/ca-certificates.crt"):
        env.setdefault("GIT_SSL_CAINFO", "/etc/ssl/certs/ca-certificates.crt")
    cmd = ["git", "-c", f"safe.directory={MAPT_DIR}"]
    if insecure_ssl:
        cmd += ["-c", "http.sslVerify=false"]
    cmd += ["-C", MAPT_DIR] + args
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout,
        env=env,
    )


def ensure_safe_directory():
    try:
        subprocess.run(
            ["git", "config", "--global", "--add", "safe.directory", MAPT_DIR],
            capture_output=True,
            text=True,
            timeout=5,
        )
    except Exception:
        pass


def read_agent_version_local():
    p = os.path.join(MAPT_DIR, "agent", "internal", "config", "version.txt")
    try:
        with open(p, "r", encoding="utf-8") as f:
            return f.read().strip()
    except Exception:
        return None


def read_state():
    default_state = {
        "status": "idle",
        "pid": None,
        "started_at": None,
        "finished_at": None,
        "exit_code": None,
        "from_commit": None,
        "new_commit": None,
        "error": None,
    }
    if not os.path.exists(STATE_FILE):
        return default_state
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        default_state.update(data)
    except Exception:
        return default_state

    # Vérifier si un PID marqué "running" est toujours vivant
    if default_state["status"] == "running" and default_state.get("pid"):
        try:
            os.kill(int(default_state["pid"]), 0)
        except OSError:
            default_state["status"] = "failed"
            default_state["finished_at"] = default_state.get("finished_at") or utc_now_iso()
            default_state["error"] = "Le processus de mise à jour s'est interrompu de façon inattendue."
            write_state(default_state)
    return default_state


def write_state(state):
    os.makedirs(STATE_DIR, exist_ok=True)
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2)
    os.replace(tmp, STATE_FILE)


def read_recent_logs(max_lines=250):
    if not os.path.exists(LOG_FILE):
        return ""
    try:
        with open(LOG_FILE, "r", encoding="utf-8", errors="replace") as f:
            lines = f.readlines()
        tail = "".join(lines[-max_lines:])
        return ANSI_RE.sub("", tail)
    except Exception:
        return ""


def get_commit_info(ref="HEAD"):
    r = run_git(["log", "-1", "--format=%H|%h|%s|%ci|%an", ref], timeout=10)
    if r.returncode != 0 or not r.stdout.strip():
        return None
    parts = r.stdout.strip().split("|", 4)
    if len(parts) < 5:
        return None
    return {
        "hash": parts[0],
        "short_hash": parts[1],
        "subject": parts[2],
        "date": parts[3],
        "author": parts[4],
    }


def action_check():
    ensure_safe_directory()
    is_git = os.path.isdir(os.path.join(MAPT_DIR, ".git"))
    local_agent_version = read_agent_version_local()

    if not is_git:
        return {
            "ok": True,
            "is_git_repo": False,
            "local": None,
            "remote": None,
            "local_agent_version": local_agent_version,
            "remote_agent_version": None,
            "commits_behind": 0,
            "update_available": False,
            "pending_commits": [],
            "remote_error": f"Aucun dépôt Git détecté dans {MAPT_DIR}.",
            "updater_state": read_state(),
        }

    local_info = get_commit_info("HEAD")
    branch_r = run_git(["rev-parse", "--abbrev-ref", "HEAD"], timeout=10)
    branch = branch_r.stdout.strip() if branch_r.returncode == 0 else "main"
    remote_url_r = run_git(["remote", "get-url", "origin"], timeout=10)
    remote_url = remote_url_r.stdout.strip() if remote_url_r.returncode == 0 else ""

    remote_error = None
    remote_info = None
    remote_agent_version = None
    commits_behind = 0
    pending_commits = []

    try:
        fetch_r = run_git(["fetch", "origin", "main"], timeout=25)
        if fetch_r.returncode != 0 and "certificate" in (fetch_r.stderr or "").lower():
            fetch_r = run_git(["fetch", "origin", "main"], timeout=25, insecure_ssl=True)
        if fetch_r.returncode != 0:
            remote_error = (fetch_r.stderr or fetch_r.stdout or "Échec git fetch origin main").strip()
        else:
            remote_info = get_commit_info("origin/main")
            cnt_r = run_git(["rev-list", "--count", "HEAD..origin/main"], timeout=10)
            if cnt_r.returncode == 0 and cnt_r.stdout.strip().isdigit():
                commits_behind = int(cnt_r.stdout.strip())

            if commits_behind > 0:
                log_r = run_git(
                    ["log", "--format=%h|%s|%ci|%an", "-n", "25", "HEAD..origin/main"],
                    timeout=10,
                )
                if log_r.returncode == 0:
                    for line in log_r.stdout.splitlines():
                        parts = line.split("|", 3)
                        if len(parts) == 4:
                            pending_commits.append({
                                "short_hash": parts[0],
                                "subject": parts[1],
                                "date": parts[2],
                                "author": parts[3],
                            })

            ver_r = run_git(["show", "origin/main:agent/internal/config/version.txt"], timeout=10)
            if ver_r.returncode == 0:
                remote_agent_version = ver_r.stdout.strip()
    except subprocess.TimeoutExpired:
        remote_error = "Délai dépassé lors de la connexion à GitHub (git fetch)."
    except Exception as exc:
        remote_error = str(exc)

    return {
        "ok": True,
        "is_git_repo": True,
        "branch": branch,
        "remote_url": remote_url,
        "local": local_info,
        "remote": remote_info,
        "local_agent_version": local_agent_version,
        "remote_agent_version": remote_agent_version,
        "commits_behind": commits_behind,
        "update_available": commits_behind > 0,
        "pending_commits": pending_commits,
        "remote_error": remote_error,
        "checked_at": utc_now_iso(),
        "updater_state": read_state(),
    }


def _run_update_worker(from_commit):
    env = os.environ.copy()
    env["HOME"] = env.get("HOME") or "/root"
    env["TERM"] = "dumb"
    env["DEBIAN_FRONTEND"] = "noninteractive"
    env["MAPT_IN_UPDATER"] = "1"
    env["GIT_TERMINAL_PROMPT"] = "0"

    if os.path.exists("/etc/ssl/certs/ca-certificates.crt"):
        env.setdefault("GIT_SSL_CAINFO", "/etc/ssl/certs/ca-certificates.crt")

    update_script = os.path.join(MAPT_DIR, "scripts", "update-server-production.sh")
    cmd_str = (
        f"cd '{MAPT_DIR}' && "
        f"(git -c safe.directory='{MAPT_DIR}' fetch origin main || git -c safe.directory='{MAPT_DIR}' -c http.sslVerify=false fetch origin main) && "
        f"git -c safe.directory='{MAPT_DIR}' checkout -f -B main origin/main && "
        f"GIT_SSL_NO_VERIFY=true bash '{update_script}'"
    )

    os.makedirs(os.path.dirname(LOG_FILE), exist_ok=True)
    with open(LOG_FILE, "w", encoding="utf-8") as logf:
        logf.write(f"=== [MAPT-UPDATER] Début de la mise à jour ({utc_now_iso()}) ===\n")
        logf.write(f"Commit initial : {from_commit or 'inconnu'}\n\n")
        logf.flush()

        proc = subprocess.Popen(
            ["/bin/bash", "-c", cmd_str],
            stdout=logf,
            stderr=subprocess.STDOUT,
            env=env,
            start_new_session=True,
        )

        state = {
            "status": "running",
            "pid": proc.pid,
            "started_at": utc_now_iso(),
            "finished_at": None,
            "exit_code": None,
            "from_commit": from_commit,
            "new_commit": None,
            "error": None,
        }
        write_state(state)

        exit_code = proc.wait()
        new_info = get_commit_info("HEAD")
        new_commit = new_info["short_hash"] if new_info else None

        logf.write(f"\n=== [MAPT-UPDATER] Fin de la mise à jour (code={exit_code}, {utc_now_iso()}) ===\n")
        logf.flush()

        state["pid"] = None
        state["exit_code"] = exit_code
        state["finished_at"] = utc_now_iso()
        state["new_commit"] = new_commit
        if exit_code == 0:
            state["status"] = "succeeded"
            state["error"] = None
        else:
            state["status"] = "failed"
            state["error"] = f"Le script de mise à jour s'est terminé avec le code {exit_code}."
        write_state(state)


def action_update():
    ensure_safe_directory()
    with _update_lock:
        current = read_state()
        if current["status"] == "running":
            return {"ok": False, "error": "Une mise à jour est déjà en cours."}

        if not os.path.isdir(os.path.join(MAPT_DIR, ".git")):
            return {"ok": False, "error": f"Aucun dépôt Git trouvé dans {MAPT_DIR}."}

        local_info = get_commit_info("HEAD")
        from_commit = local_info["short_hash"] if local_info else None

        initial_state = {
            "status": "running",
            "pid": os.getpid(),
            "started_at": utc_now_iso(),
            "finished_at": None,
            "exit_code": None,
            "from_commit": from_commit,
            "new_commit": None,
            "error": None,
        }
        write_state(initial_state)

        t = threading.Thread(target=_run_update_worker, args=(from_commit,), daemon=False)
        t.start()

        return {
            "ok": True,
            "status": "running",
            "started_at": initial_state["started_at"],
            "from_commit": from_commit,
            "message": "Mise à jour du serveur MAPT démarrée en arrière-plan.",
        }


def action_status():
    state = read_state()
    return {
        "ok": True,
        "status": state["status"],
        "started_at": state["started_at"],
        "finished_at": state["finished_at"],
        "exit_code": state["exit_code"],
        "from_commit": state["from_commit"],
        "new_commit": state["new_commit"],
        "error": state["error"],
        "logs": read_recent_logs(250),
    }


def handle_request(req):
    action = req.get("action")
    if action == "check":
        return action_check()
    if action == "update":
        return action_update()
    if action == "status":
        return action_status()
    return {"ok": False, "error": f"Action non autorisée : {action}"}


def serve():
    os.makedirs(SOCKET_DIR, exist_ok=True)
    os.makedirs(STATE_DIR, exist_ok=True)
    if os.path.exists(SOCKET_PATH):
        os.unlink(SOCKET_PATH)

    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(SOCKET_PATH)
    os.chmod(SOCKET_PATH, 0o666)
    srv.listen(16)
    print(f"[mapt-updater] Listening on {SOCKET_PATH} (repo={MAPT_DIR})", flush=True)

    while True:
        conn, _ = srv.accept()
        try:
            conn.settimeout(35.0)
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
                resp = {"ok": False, "error": str(exc)}
            conn.sendall((json.dumps(resp) + "\n").encode("utf-8"))
        except Exception as exc:
            print(f"[mapt-updater] Client error: {exc}", file=sys.stderr, flush=True)
        finally:
            conn.close()


if __name__ == "__main__":
    serve()
