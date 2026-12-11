from typing import Optional
from uuid import UUID
from datetime import datetime
from pydantic import BaseModel, EmailStr


class Token(BaseModel):
    access_token: str = ""
    token_type: str = "bearer"
    user_id: UUID
    username: str
    role: str
    requires_2fa: bool = False
    setup_required: bool = False
    mfa_token: Optional[str] = None
    otpauth_uri: Optional[str] = None
    totp_secret: Optional[str] = None
    qr_svg: Optional[str] = None
    issuer_name: Optional[str] = None


class MfaVerifyRequest(BaseModel):
    mfa_token: str
    code: str


class MfaQrRequest(BaseModel):
    mfa_token: str
    issuer_name: str


class TokenPayload(BaseModel):
    sub: Optional[str] = None
    role: Optional[str] = None


class LoginRequest(BaseModel):
    username: str
    password: str


class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


class UpdateProfileRequest(BaseModel):
    email: Optional[EmailStr] = None


class UserCreate(BaseModel):
    username: str
    password: str
    email: Optional[EmailStr] = None
    role: str = "operator"


class UserUpdate(BaseModel):
    username: Optional[str] = None
    email: Optional[EmailStr] = None
    password: Optional[str] = None
    role: Optional[str] = None
    is_active: Optional[bool] = None


class UserResponse(BaseModel):
    id: UUID
    username: str
    email: str
    role: str
    is_active: bool
    totp_enabled: bool = False
    created_at: Optional[datetime] = None
    last_login_at: Optional[str] = None

    class Config:
        from_attributes = True
