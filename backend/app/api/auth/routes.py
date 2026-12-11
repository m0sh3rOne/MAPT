import io
import time
from collections import defaultdict
from datetime import datetime, timezone
from typing import Dict, List
from uuid import UUID
import pyotp
import qrcode
import qrcode.image.svg
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.config import settings
from app.core.database import get_db
from app.core.security import (
    UserRole,
    create_access_token,
    create_mfa_token,
    decode_token,
    verify_password,
)
from app.schemas.auth import (
    LoginRequest, MfaQrRequest, MfaVerifyRequest, Token, UserResponse, UserCreate, UserUpdate,
    ChangePasswordRequest, UpdateProfileRequest
)
from app.services.auth_service import AuthService
from app.repositories.user_repository import UserRepository
from app.repositories.audit_repository import AuditRepository
from app.models.audit import AuditAction
from app.api.deps import get_current_user, require_roles, SESSION_COOKIE_NAME
from app.models.user import User

router = APIRouter(prefix="/auth", tags=["Authentification & Utilisateurs"])

# Rate limiting anti-bruteforce sur /login et /2fa/verify : max 10 échecs / 5 min par IP
_LOGIN_WINDOW_SECONDS = 300
_LOGIN_MAX_ATTEMPTS = 10
_failed_login_attempts: Dict[str, List[float]] = defaultdict(list)


def _get_client_ip(request: Request) -> str:
    xff = request.headers.get("x-forwarded-for")
    if xff:
        return xff.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _set_session_cookie(response: Response, request: Request, access_token: str) -> None:
    is_https = (
        request.url.scheme == "https"
        or request.headers.get("x-forwarded-proto", "").lower() == "https"
    )
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=access_token,
        httponly=True,
        secure=is_https,
        samesite="strict",
        path="/",
        max_age=int(settings.ACCESS_TOKEN_EXPIRE_MINUTES) * 60,
    )


def _generate_qr_svg(otpauth_uri: str) -> str:
    factory = qrcode.image.svg.SvgPathImage
    img = qrcode.make(otpauth_uri, image_factory=factory, box_size=8, border=2)
    buf = io.BytesIO()
    img.save(buf)
    return buf.getvalue().decode("utf-8")


def _default_issuer_name(request: Request) -> str:
    host = (
        request.headers.get("x-forwarded-host")
        or request.headers.get("host")
        or ""
    ).split(",")[0].strip()
    if host.endswith(":443"):
        host = host[:-4]
    elif host.endswith(":80"):
        host = host[:-3]
    host = host.replace(":", "_")
    return f"MAPT ({host})" if host else "MAPT"


def _sanitize_issuer_name(raw: str, fallback: str) -> str:
    cleaned = " ".join((raw or "").replace(":", "-").split()).strip()
    if not cleaned:
        return fallback
    return cleaned[:48]


@router.post("/login", response_model=Token)
async def login(
    login_data: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db)
):
    client_ip = _get_client_ip(request)
    now = time.monotonic()
    recent = [t for t in _failed_login_attempts.get(client_ip, []) if now - t < _LOGIN_WINDOW_SECONDS]
    _failed_login_attempts[client_ip] = recent
    if len(recent) >= _LOGIN_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Trop de tentatives de connexion échouées. Réessayez dans 5 minutes.",
        )

    user_repo = UserRepository(db)
    user = await user_repo.get_by_username(login_data.username)
    if not user or not verify_password(login_data.password, user.password_hash):
        _failed_login_attempts[client_ip].append(now)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Nom d'utilisateur ou mot de passe incorrect.",
        )
    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Ce compte utilisateur est désactivé.",
        )

    # 2FA TOTP obligatoire pour Super Admin et Administrator (ou tout compte l'ayant activé)
    must_use_2fa = (user.role in UserRole.ADMIN_ROLES) or bool(user.totp_enabled)
    if must_use_2fa:
        setup_required = not bool(user.totp_enabled)
        otpauth_uri = None
        qr_svg = None
        secret_out = None
        issuer_out = None
        if setup_required:
            if not user.totp_secret:
                user.totp_secret = pyotp.random_base32()
                await user_repo.update(user)
                await db.commit()
            secret_out = user.totp_secret
            issuer_out = _default_issuer_name(request)
            otpauth_uri = pyotp.TOTP(user.totp_secret).provisioning_uri(
                name=user.username,
                issuer_name=issuer_out,
            )
            qr_svg = _generate_qr_svg(otpauth_uri)

        mfa_token = create_mfa_token(
            subject=str(user.id),
            role=user.role,
            setup_required=setup_required,
        )
        return Token(
            access_token="",
            token_type="mfa_required",
            user_id=user.id,
            username=user.username,
            role=user.role,
            requires_2fa=True,
            setup_required=setup_required,
            mfa_token=mfa_token,
            otpauth_uri=otpauth_uri,
            totp_secret=secret_out,
            qr_svg=qr_svg,
            issuer_name=issuer_out,
        )

    _failed_login_attempts.pop(client_ip, None)
    auth_service = AuthService(db)
    tok = await auth_service.authenticate(login_data, ip_address=client_ip)
    await db.commit()
    _set_session_cookie(response, request, tok.access_token)
    return tok


@router.post("/2fa/qr")
async def refresh_2fa_qr(
    payload_in: MfaQrRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Régénère le QR code 2FA avec un nom personnalisé (émetteur) avant activation."""
    decoded = decode_token(payload_in.mfa_token)
    if not decoded or decoded.get("type") != "mfa_pending" or not decoded.get("sub"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session 2FA expirée ou invalide. Veuillez vous reconnecter.",
        )

    user_repo = UserRepository(db)
    user = await user_repo.get_by_id(UUID(decoded["sub"]))
    if not user or not user.is_active or not user.totp_secret or user.totp_enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Impossible de modifier le QR code pour ce compte.",
        )

    issuer = _sanitize_issuer_name(payload_in.issuer_name, _default_issuer_name(request))
    otpauth_uri = pyotp.TOTP(user.totp_secret).provisioning_uri(
        name=user.username,
        issuer_name=issuer,
    )
    return {
        "issuer_name": issuer,
        "otpauth_uri": otpauth_uri,
        "qr_svg": _generate_qr_svg(otpauth_uri),
    }


@router.post("/2fa/verify", response_model=Token)
async def verify_2fa(
    payload_in: MfaVerifyRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    client_ip = _get_client_ip(request)
    now = time.monotonic()
    recent = [t for t in _failed_login_attempts.get(client_ip, []) if now - t < _LOGIN_WINDOW_SECONDS]
    _failed_login_attempts[client_ip] = recent
    if len(recent) >= _LOGIN_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Trop de tentatives 2FA échouées. Réessayez dans 5 minutes.",
        )

    decoded = decode_token(payload_in.mfa_token)
    if not decoded or decoded.get("type") != "mfa_pending" or not decoded.get("sub"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session 2FA expirée ou invalide. Veuillez vous reconnecter.",
        )

    user_repo = UserRepository(db)
    user = await user_repo.get_by_id(UUID(decoded["sub"]))
    if not user or not user.is_active or not user.totp_secret:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Configuration 2FA introuvable.")

    code_clean = "".join(ch for ch in (payload_in.code or "") if ch.isdigit())
    totp = pyotp.TOTP(user.totp_secret)
    if not code_clean or not totp.verify(code_clean, valid_window=1):
        _failed_login_attempts[client_ip].append(now)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Code d'authentification à 6 chiffres invalide.",
        )

    _failed_login_attempts.pop(client_ip, None)
    if not user.totp_enabled:
        user.totp_enabled = True
    user.last_login_at = datetime.now(timezone.utc)
    await user_repo.update(user)

    audit_repo = AuditRepository(db)
    await audit_repo.create(
        action=AuditAction.USER_LOGIN,
        entity_type="user",
        user_id=user.id,
        entity_id=user.id,
        details={"username": user.username, "role": user.role, "mfa": "totp"},
        ip_address=client_ip,
    )
    await db.commit()

    access_token = create_access_token(
        subject=str(user.id),
        role=user.role,
        token_version=int(user.token_version or 1),
    )
    _set_session_cookie(response, request, access_token)
    return Token(
        access_token=access_token,
        token_type="bearer",
        user_id=user.id,
        username=user.username,
        role=user.role,
        requires_2fa=False,
    )


@router.post("/logout")
async def logout(
    response: Response,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Révoque immédiatement le JWT côté serveur (token_version++) et supprime le cookie HttpOnly."""
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if token:
        decoded = decode_token(token)
        if decoded and decoded.get("sub"):
            try:
                user_repo = UserRepository(db)
                user = await user_repo.get_by_id(UUID(decoded["sub"]))
                if user:
                    user.token_version = int(user.token_version or 1) + 1
                    await user_repo.update(user)
                    await db.commit()
            except Exception:
                await db.rollback()
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    return {"success": True, "message": "Déconnexion effectuée et session révoquée."}


@router.post("/users/{user_id}/reset-2fa")
async def reset_user_2fa(
    user_id: UUID,
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
    db: AsyncSession = Depends(get_db),
):
    """Réinitialise la configuration 2FA TOTP d'un utilisateur (Super Admin uniquement)."""
    user_repo = UserRepository(db)
    target = await user_repo.get_by_id(user_id)
    if not target:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable.")
    target.totp_secret = None
    target.totp_enabled = False
    target.token_version = int(target.token_version or 1) + 1
    await user_repo.update(target)
    await db.commit()
    return {"success": True, "message": f"2FA réinitialisé pour {target.username}. Un nouveau QR code sera demandé à la prochaine connexion."}


@router.get("/me", response_model=UserResponse)
async def get_me(current_user: User = Depends(get_current_user)):
    return UserResponse(
        id=current_user.id,
        username=current_user.username,
        email=current_user.email,
        role=current_user.role,
        is_active=current_user.is_active,
        totp_enabled=bool(current_user.totp_enabled),
        created_at=current_user.created_at,
        last_login_at=current_user.last_login_at.isoformat() if current_user.last_login_at else None
    )


@router.put("/profile", response_model=UserResponse)
async def update_my_profile(
    profile_in: UpdateProfileRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    auth_service = AuthService(db)
    client_ip = request.client.host if request.client else None
    user = await auth_service.update_profile(current_user, email=profile_in.email, ip_address=client_ip)
    await db.commit()
    return UserResponse(
        id=user.id,
        username=user.username,
        email=user.email,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        last_login_at=user.last_login_at.isoformat() if user.last_login_at else None
    )


@router.post("/change-password")
async def change_password(
    pwd_in: ChangePasswordRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    auth_service = AuthService(db)
    client_ip = request.client.host if request.client else None
    await auth_service.change_password(
        user=current_user,
        current_password=pwd_in.current_password,
        new_password=pwd_in.new_password,
        ip_address=client_ip
    )
    await db.commit()
    return {"message": "Mot de passe modifié avec succès."}


@router.get("/enrollment-token")
async def get_enrollment_token(current_user: User = Depends(get_current_user)):
    from app.core.config import settings
    return {"enrollment_token": settings.DEFAULT_ENROLLMENT_TOKEN}


# ==================== SUPER ADMIN / ADMIN - GESTION DES UTILISATEURS ====================

@router.get("/users", response_model=List[UserResponse])
async def list_users(
    skip: int = 0,
    limit: int = 100,
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN, UserRole.ADMINISTRATOR])),
    db: AsyncSession = Depends(get_db)
):
    auth_service = AuthService(db)
    users = await auth_service.get_all_users(skip=skip, limit=limit)
    return [
        UserResponse(
            id=u.id,
            username=u.username,
            email=u.email,
            role=u.role,
            is_active=u.is_active,
            totp_enabled=bool(u.totp_enabled),
            created_at=u.created_at,
            last_login_at=u.last_login_at.isoformat() if u.last_login_at else None
        )
        for u in users
    ]


@router.post("/users", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def create_user(
    user_in: UserCreate,
    request: Request,
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN, UserRole.ADMINISTRATOR])),
    db: AsyncSession = Depends(get_db)
):
    auth_service = AuthService(db)
    client_ip = request.client.host if request.client else None
    user = await auth_service.create_user(user_in, current_user_id=current_user.id, ip_address=client_ip)
    await db.commit()
    return UserResponse(
        id=user.id,
        username=user.username,
        email=user.email,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        last_login_at=None
    )


@router.get("/users/{user_id}", response_model=UserResponse)
async def get_user_by_id(
    user_id: UUID,
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN, UserRole.ADMINISTRATOR])),
    db: AsyncSession = Depends(get_db)
):
    auth_service = AuthService(db)
    user = await auth_service.get_user_by_id(user_id)
    return UserResponse(
        id=user.id,
        username=user.username,
        email=user.email,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        last_login_at=user.last_login_at.isoformat() if user.last_login_at else None
    )


@router.put("/users/{user_id}", response_model=UserResponse)
async def update_user(
    user_id: UUID,
    user_in: UserUpdate,
    request: Request,
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN, UserRole.ADMINISTRATOR])),
    db: AsyncSession = Depends(get_db)
):
    auth_service = AuthService(db)
    client_ip = request.client.host if request.client else None
    user = await auth_service.update_user(
        user_id=user_id,
        user_in=user_in,
        current_user_id=current_user.id,
        ip_address=client_ip
    )
    await db.commit()
    return UserResponse(
        id=user.id,
        username=user.username,
        email=user.email,
        role=user.role,
        is_active=user.is_active,
        created_at=user.created_at,
        last_login_at=user.last_login_at.isoformat() if user.last_login_at else None
    )


@router.delete("/users/{user_id}")
async def delete_user(
    user_id: UUID,
    request: Request,
    current_user: User = Depends(require_roles([UserRole.SUPER_ADMIN])),
    db: AsyncSession = Depends(get_db)
):
    auth_service = AuthService(db)
    client_ip = request.client.host if request.client else None
    await auth_service.delete_user(
        user_id=user_id,
        current_user_id=current_user.id,
        ip_address=client_ip
    )
    await db.commit()
    return {"message": "Utilisateur supprimé avec succès."}
