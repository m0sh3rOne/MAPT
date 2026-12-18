import json
import os
import socket
from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_roles
from app.core.database import get_db
from app.core.security import UserRole, verify_password
from app.models.audit import AuditLog
from app.models.user import User

router = APIRouter(prefix="/system/update", tags=["Super Admin - Mise à jour Serveur"])

UPDATER_SOCKET_PATH = "/run/mapt-updater/updater.sock"


class RunUpdateRequest(BaseModel):
    password: str


def _call_updater(payload: dict, timeout: float = 30.0) -> dict:
    if not os.path.exists(UPDATER_SOCKET_PATH):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Le micro-service hôte mapt-updater n'est pas joignable (/run/mapt-updater/updater.sock). "
                "Exécutez 'sudo bash /opt/MAPT/scripts/setup-host-security.sh' sur le serveur."
            ),
        )
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    sock.settimeout(timeout)
    try:
        sock.connect(UPDATER_SOCKET_PATH)
        sock.sendall((json.dumps(payload) + "\n").encode("utf-8"))
        chunks = []
        while True:
            data = sock.recv(65536)
            if not data:
                break
            chunks.append(data)
            if b"\n" in data:
                break
        raw = b"".join(chunks).decode("utf-8", errors="replace").strip()
        if not raw:
            raise HTTPException(status_code=502, detail="Réponse vide du service mapt-updater.")
        return json.loads(raw)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Erreur de communication avec mapt-updater : {exc}",
        )
    finally:
        sock.close()


@router.get("/check")
async def check_system_update(
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
):
    """Compare la version locale de MAPT avec la dernière version publiée sur GitHub (origin/main)."""
    res = _call_updater({"action": "check"}, timeout=35.0)
    if not res.get("ok"):
        raise HTTPException(status_code=500, detail=res.get("error", "Échec de vérification."))
    return res


@router.get("/status")
async def get_system_update_status(
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
):
    """Retourne l'état courant et les logs récents d'une mise à jour MAPT."""
    res = _call_updater({"action": "status"}, timeout=10.0)
    if not res.get("ok"):
        raise HTTPException(status_code=500, detail=res.get("error", "Échec de lecture du statut."))
    return res


@router.post("/run")
async def trigger_system_update(
    body: RunUpdateRequest,
    request: Request,
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
    db: AsyncSession = Depends(get_db),
):
    """
    Déclenche la mise à jour complète du serveur MAPT (git pull + update-server-production.sh)
    via le micro-service isolé mapt-updater après re-confirmation du mot de passe Super Admin.
    """
    if not body.password or not verify_password(body.password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Mot de passe Super Admin incorrect.",
        )

    res = _call_updater({"action": "update"}, timeout=15.0)
    if not res.get("ok"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=res.get("error", "Impossible de démarrer la mise à jour."),
        )

    audit = AuditLog(
        user_id=current_user.id,
        action="SYSTEM_UPDATE_TRIGGERED",
        entity_type="system",
        details={
            "username": current_user.username,
            "from_commit": res.get("from_commit"),
            "started_at": res.get("started_at"),
        },
        ip_address=request.client.host if request.client else None,
    )
    db.add(audit)
    await db.commit()

    return res
