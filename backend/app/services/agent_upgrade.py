import hashlib
import os
import time
from datetime import datetime, timedelta, timezone
from typing import Dict, Optional, Tuple
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import logger
from app.models.deployment import Deployment, DeploymentStatus, DeploymentTarget, TargetStatus
from app.models.device import Device

# Cooldown mémoire anti-boucle : (device_id, target_version) -> monotonic timestamp
_AUTO_UPGRADE_COOLDOWN: Dict[Tuple[UUID, str], float] = {}
_AUTO_UPGRADE_COOLDOWN_SECONDS = 900  # 15 minutes
_MAX_CONCURRENT_AUTO_UPGRADES = 10


def _find_agent_binary() -> Optional[str]:
    for bin_path in (
        "/agent/mapt-agent.exe",
        os.path.join(os.path.dirname(__file__), "../../../agent/mapt-agent.exe"),
    ):
        if os.path.isfile(bin_path) and os.path.getsize(bin_path) > 1_000_000:
            return bin_path
    return None


def read_server_agent_version() -> str:
    for p in (
        "/agent/internal/config/version.txt",
        os.path.join(os.path.dirname(__file__), "../../../agent/internal/config/version.txt"),
    ):
        if os.path.isfile(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    v = f.read().strip()
                    if v:
                        return v
            except Exception:
                pass
    return "1.1.0"


def get_server_agent_sha256() -> str:
    bin_path = _find_agent_binary()
    if not bin_path:
        return ""
    h = hashlib.sha256()
    with open(bin_path, "rb") as bf:
        for chunk in iter(lambda: bf.read(65536), b""):
            h.update(chunk)
    return h.hexdigest().lower()


def build_agent_self_update_ps(target_version: str, expected_sha256: str, fallback_url: str) -> str:
    return f'''$ErrorActionPreference = "Stop"
Write-Host "Updating local MAPT agent binary to v{target_version}..."

try {{ [System.Net.ServicePointManager]::SecurityProtocol = 3072 -bor 768 -bor 192 }} catch {{}}
try {{ [System.Net.ServicePointManager]::ServerCertificateValidationCallback = {{ $true }} }} catch {{}}

$expectedSha256 = "{expected_sha256}"
$serverUrl = ""
foreach ($cfgPath in @("C:\\ProgramData\\MAPT\\mapt-agent-config.json", "C:\\Program Files\\MAPT\\mapt-agent-config.json")) {{
    if (Test-Path $cfgPath) {{
        try {{
            $agentCfg = Get-Content -Path $cfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($agentCfg.server_url) {{
                $serverUrl = $agentCfg.server_url.TrimEnd('/')
                break
            }}
        }} catch {{}}
    }}
}}

$candidateUrls = @()
if ($serverUrl) {{
    $candidateUrls += "$serverUrl/agent/download/windows"
}}
if ("{fallback_url}") {{
    $candidateUrls += "{fallback_url}"
}}
$candidateUrls = $candidateUrls | Select-Object -Unique

$tempAgent = "C:\\ProgramData\\MAPT\\mapt-agent-update.exe"
New-Item -ItemType Directory -Force -Path "C:\\ProgramData\\MAPT" | Out-Null
Remove-Item -Path $tempAgent -Force -ErrorAction SilentlyContinue

$downloaded = $false
$lastError = ""
foreach ($url in $candidateUrls) {{
    try {{
        Write-Host "Downloading agent from $url ..."
        if ($PSVersionTable.PSVersion.Major -ge 6) {{
            Invoke-WebRequest -Uri $url -OutFile $tempAgent -SkipCertificateCheck -TimeoutSec 30
        }} else {{
            Invoke-WebRequest -Uri $url -OutFile $tempAgent -UseBasicParsing -TimeoutSec 30
        }}
        if ((Test-Path $tempAgent) -and ((Get-Item $tempAgent).Length -gt 1000000)) {{
            if ($expectedSha256) {{
                $actualHash = (Get-FileHash -Path $tempAgent -Algorithm SHA256).Hash.ToLower()
                if ($actualHash -ne $expectedSha256) {{
                    Remove-Item -Path $tempAgent -Force -ErrorAction SilentlyContinue
                    throw "SHA-256 mismatch (expected $expectedSha256, got $actualHash)"
                }}
                Write-Host "SHA-256 verified: $actualHash"
            }}
            $downloaded = $true
            break
        }}
    }} catch {{
        $lastError = $_.Exception.Message
        Write-Host "Attempt failed ($url): $lastError"
    }}
}}

if ($downloaded) {{
    $size = (Get-Item $tempAgent).Length
    Write-Host "Downloaded update successfully ($size bytes)."
    $updateScript = "C:\\ProgramData\\MAPT\\apply_update.bat"
    $batContent = @"
@echo off
timeout /t 2 /nobreak >nul
net stop mapt-agent >nul 2>&1
copy /Y "$tempAgent" "C:\\Program Files\\MAPT\\mapt-agent.exe" >nul
del "$tempAgent" >nul 2>&1
net start mapt-agent >nul 2>&1
"@
    Set-Content -Path $updateScript -Value $batContent -Encoding ASCII
    Start-Process -FilePath "cmd.exe" -ArgumentList "/c `"$updateScript`"" -WindowStyle Hidden
    Write-Host "Update to v{target_version} scheduled via batch wrapper."
    exit 0
}} else {{
    Write-Error "Failed to download update from all candidate URLs. Last error: $lastError"
    exit 1
}}
'''


async def maybe_schedule_auto_upgrade(
    db: AsyncSession,
    device: Device,
    reported_version: Optional[str],
    fallback_origin: Optional[str] = None,
) -> bool:
    """
    Si la version d'agent remontée par la machine diffère de celle du serveur,
    planifie automatiquement un job de self-update (avec cooldown 15 min et
    limitation de concurrence globale pour éviter toute surcharge réseau).
    """
    if not device.enabled or not device.is_approved or getattr(device, "is_archived", False):
        return False

    cur_ver = (reported_version or device.agent_version or "").strip()
    if not cur_ver:
        return False

    target_ver = read_server_agent_version()
    if not target_ver or cur_ver == target_ver:
        return False

    if not _find_agent_binary():
        return False

    now_mono = time.monotonic()
    key = (device.id, target_ver)
    last_attempt = _AUTO_UPGRADE_COOLDOWN.get(key)
    if last_attempt and (now_mono - last_attempt) < _AUTO_UPGRADE_COOLDOWN_SECONDS:
        return False

    # Vérifier qu'aucun upgrade n'est déjà actif ou récent (< 15 min) pour cette machine en base
    cutoff = datetime.now(timezone.utc) - timedelta(seconds=_AUTO_UPGRADE_COOLDOWN_SECONDS)
    active_statuses = [TargetStatus.PENDING, TargetStatus.OFFERED, TargetStatus.ACKED, TargetStatus.RUNNING]

    existing_stmt = (
        select(DeploymentTarget.id)
        .join(Deployment, Deployment.id == DeploymentTarget.deployment_id)
        .where(
            DeploymentTarget.device_id == device.id,
            Deployment.name.ilike(f"%Upgrade Agent v{target_ver}%"),
            (DeploymentTarget.status.in_(active_statuses)) | (Deployment.created_at >= cutoff),
        )
        .limit(1)
    )
    if (await db.execute(existing_stmt)).scalar_one_or_none():
        _AUTO_UPGRADE_COOLDOWN[key] = now_mono
        return False

    # Limiter le nombre d'auto-upgrades simultanés sur le parc (vagues de 10 machines)
    inflight_stmt = (
        select(func.count(DeploymentTarget.id))
        .join(Deployment, Deployment.id == DeploymentTarget.deployment_id)
        .where(
            Deployment.name.ilike("Auto-Upgrade Agent v%"),
            DeploymentTarget.status.in_(active_statuses),
        )
    )
    inflight_count = (await db.execute(inflight_stmt)).scalar() or 0
    if inflight_count >= _MAX_CONCURRENT_AUTO_UPGRADES:
        return False

    expected_sha256 = get_server_agent_sha256()
    fallback_url = f"{fallback_origin.rstrip('/')}/api/v1/agent/download/windows" if fallback_origin else ""
    ps_script = build_agent_self_update_ps(target_ver, expected_sha256, fallback_url)

    now_utc = datetime.now(timezone.utc)
    dep = Deployment(
        name=f"Auto-Upgrade Agent v{target_ver} - {device.hostname}",
        description=f"Mise à jour automatique de l'agent ({cur_ver} → {target_ver}) à la reconnexion réseau.",
        deployment_type="command",
        custom_command=ps_script,
        created_by=None,
        status=DeploymentStatus.RUNNING,
        is_recurring=False,
        schedule_type="immediate",
        target_all_devices=False,
        target_device_ids=[str(device.id)],
        target_group_ids=[],
        started_at=now_utc,
        last_run_at=now_utc,
    )
    db.add(dep)
    await db.flush()

    target = DeploymentTarget(
        deployment_id=dep.id,
        device_id=device.id,
        status=TargetStatus.PENDING,
        max_retries=1,
    )
    db.add(target)
    await db.commit()

    _AUTO_UPGRADE_COOLDOWN[key] = now_mono
    logger.info(
        f"[Auto-Upgrade] Agent obsolète détecté sur {device.hostname} (v{cur_ver} -> v{target_ver}). "
        f"Déploiement automatique {dep.id} planifié."
    )
    return True
