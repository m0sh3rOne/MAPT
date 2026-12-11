from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select
from app.core.config import settings
from app.core.logging import setup_logging, logger
from app.core.database import engine, Base, AsyncSessionLocal
from app.core.security import get_password_hash, UserRole
from app.models.user import User
from app.storage.minio import ensure_bucket_exists
from app.api.router import api_router


@asynccontextmanager
async def lifespan(app: FastAPI):
    setup_logging()
    logger.info("Initializing MAPT platform backend...")

    # Création des tables si nécessaire (mode direct/dev)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        from sqlalchemy import text
        try:
            await conn.execute(text("ALTER TABLE deployments ADD COLUMN IF NOT EXISTS max_concurrency INTEGER DEFAULT 8;"))
            await conn.execute(text("ALTER TABLE devices ADD COLUMN IF NOT EXISTS is_approved BOOLEAN NOT NULL DEFAULT TRUE;"))
            await conn.execute(text("ALTER TABLE devices ADD COLUMN IF NOT EXISTS previous_hostname VARCHAR(255);"))
            await conn.execute(text("ALTER TABLE devices ADD COLUMN IF NOT EXISTS wins_name VARCHAR(255);"))
            await conn.execute(text("ALTER TABLE devices ADD COLUMN IF NOT EXISTS mac_address VARCHAR(50);"))
            await conn.execute(text("ALTER TABLE device_inventory ADD COLUMN IF NOT EXISTS printers JSON;"))
            await conn.execute(text("ALTER TABLE device_inventory ADD COLUMN IF NOT EXISTS displays JSON;"))
            await conn.execute(text("ALTER TABLE device_inventory ADD COLUMN IF NOT EXISTS display_mode VARCHAR(100);"))
            await conn.execute(text("ALTER TABLE device_inventory ADD COLUMN IF NOT EXISTS audio_devices JSON;"))
            await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret VARCHAR(64);"))
            await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE;"))
            await conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1;"))
            await conn.execute(text("""
                UPDATE devices
                SET os_name = REPLACE(os_name, 'Windows 10', 'Windows 11')
                WHERE os_name ILIKE '%Windows 10%'
                  AND os_name NOT ILIKE '%Server%'
                  AND os_build ~ '^[0-9]+'
                  AND CAST(split_part(os_build, '.', 1) AS INTEGER) >= 22000;
            """))
        except Exception as e:
            logger.warning(f"Note on column check: {e}")

    # Initialisation du bucket MinIO
    ensure_bucket_exists()

    # Création du compte super administrateur initial si aucun utilisateur n'existe
    async with AsyncSessionLocal() as session:
        result = await session.execute(select(User).limit(1))
        if not result.scalar_one_or_none():
            admin_user = User(
                username=settings.INITIAL_ADMIN_USERNAME,
                email=settings.INITIAL_ADMIN_EMAIL,
                password_hash=get_password_hash(settings.INITIAL_ADMIN_PASSWORD),
                role=UserRole.SUPER_ADMIN,
                is_active=True
            )
            session.add(admin_user)
            await session.commit()
            logger.info(f"Super Admin user created (username: '{settings.INITIAL_ADMIN_USERNAME}')")

        # Initialisation des scripts système officiels (ex: Réparation Profil Utilisateur Migré)
        from app.services.default_scripts import ensure_default_scripts
        await ensure_default_scripts(session)
    yield
    logger.info("Shutting down MAPT backend...")


app = FastAPI(
    title=settings.PROJECT_NAME,
    openapi_url=f"{settings.API_V1_STR}/openapi.json",
    docs_url=f"{settings.API_V1_STR}/docs",
    redoc_url=f"{settings.API_V1_STR}/redoc",
    lifespan=lifespan
)

# Configuration CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.BACKEND_CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Enregistrement des routes de l'API REST v1
app.include_router(api_router, prefix=settings.API_V1_STR)


@app.get("/scripts/install-agent.ps1")
@app.get("/scripts/install.ps1")
async def get_ps1_root(request: Request, token: str = None):
    from app.api.agent.enroll import get_agent_installer_script
    return await get_agent_installer_script(request, token)


@app.get("/scripts/install-agent.bat")
@app.get("/scripts/install.bat")
async def get_bat_root(request: Request, token: str = None):
    from app.api.agent.enroll import get_agent_installer_batch
    return await get_agent_installer_batch(request, token)


@app.get("/health", tags=["Health"])
async def health_check():
    return {
        "status": "healthy",
        "service": "MAPT Backend",
        "version": "1.0.0"
    }


@app.get("/", tags=["Root"])
async def root():
    return {
        "message": "Bienvenue sur l'API MAPT (Plateforme de Déploiement et Administration de Parc)",
        "docs": f"{settings.API_V1_STR}/docs"
    }

