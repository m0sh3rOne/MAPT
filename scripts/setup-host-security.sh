#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# MAPT Host Security Setup (idempotent)
# 1. Installe / démarre le micro-service isolé mapt-netplan-helper (socket Unix)
# 2. Génère le certificat TLS auto-signé /etc/mapt/ssl/mapt.{crt,key} si absent
# ==============================================================================

MAPT_DIR="${MAPT_DIR:-/opt/MAPT}"
SSL_DIR="/etc/mapt/ssl"

echo "[*] Configuration des répertoires runtime persistants (/etc/tmpfiles.d/mapt.conf)..."
cat > /etc/tmpfiles.d/mapt.conf <<EOF
d /run/mapt-netplan 0755 root root -
d /run/mapt-updater 0755 root root -
EOF
mkdir -p /run/mapt-netplan /run/mapt-updater /var/lib/mapt-updater
chmod 755 /run/mapt-netplan /run/mapt-updater /var/lib/mapt-updater

echo "[*] Configuration du micro-service isolé mapt-netplan-helper..."

# S'assurer que python3-yaml est disponible sur l'hôte pour netplan_helper.py
if ! python3 -c "import yaml" 2>/dev/null; then
    apt-get update -qq && apt-get install -y -qq python3-yaml >/dev/null 2>&1 || true
fi

cat > /etc/systemd/system/mapt-netplan-helper.service <<EOF
[Unit]
Description=MAPT Isolated Netplan Helper (Unix Socket)
After=network.target

[Service]
Type=simple
ExecStart=/usr/bin/python3 ${MAPT_DIR}/scripts/netplan_helper.py
Restart=always
RestartSec=2
NoNewPrivileges=no
PrivateTmp=true
ProtectHome=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable mapt-netplan-helper.service >/dev/null 2>&1 || true
systemctl restart mapt-netplan-helper.service
echo "[+] Service mapt-netplan-helper actif (/run/mapt-netplan/helper.sock)."

echo "[*] Configuration du micro-service isolé mapt-updater..."

cat > /etc/systemd/system/mapt-updater.service <<EOF
[Unit]
Description=MAPT Isolated Self-Updater (Unix Socket)
After=network.target docker.service

[Service]
Type=simple
EnvironmentFile=-/etc/environment
Environment="MAPT_DIR=${MAPT_DIR}"
ExecStart=/usr/bin/python3 ${MAPT_DIR}/scripts/updater_helper.py
Restart=always
RestartSec=2
KillMode=process

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable mapt-updater.service >/dev/null 2>&1 || true
if [ "${MAPT_IN_UPDATER:-0}" != "1" ]; then
    systemctl restart mapt-updater.service
    echo "[+] Service mapt-updater actif (/run/mapt-updater/updater.sock)."
else
    echo "[+] Unité mapt-updater mise à jour (redémarrage différé car mise à jour en cours)."
fi

echo "[*] Vérification du certificat TLS HTTPS (${SSL_DIR})..."
mkdir -p "${SSL_DIR}"
chmod 755 "${SSL_DIR}"

if ! command -v openssl >/dev/null 2>&1; then
    apt-get update -qq && apt-get install -y -qq openssl >/dev/null 2>&1 || true
fi

if [ ! -f "${SSL_DIR}/mapt.crt" ] || [ ! -f "${SSL_DIR}/mapt.key" ]; then
    HOST_IPS=$(hostname -I 2>/dev/null | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' | grep -v '^172\.1[78]\.' | grep -v '^127\.' || true)
    SAN="DNS:localhost,IP:127.0.0.1"
    for ip in ${HOST_IPS}; do
        SAN="${SAN},IP:${ip}"
    done
    echo "[*] Génération d'un certificat TLS auto-signé (SAN: ${SAN})..."
    openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
        -keyout "${SSL_DIR}/mapt.key" \
        -out "${SSL_DIR}/mapt.crt" \
        -subj "/CN=MAPT-Server/O=MAPT/C=FR" \
        -addext "subjectAltName=${SAN}" >/dev/null 2>&1
    chmod 600 "${SSL_DIR}/mapt.key"
    chmod 644 "${SSL_DIR}/mapt.crt"
    echo "[+] Certificat TLS généré dans ${SSL_DIR}."
else
    echo "[+] Certificat TLS existant conservé dans ${SSL_DIR}."
fi

# Si le pare-feu UFW est actif, autoriser le port HTTPS 443
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
    ufw allow 443/tcp >/dev/null 2>&1 || true
fi

echo "[*] Vérification du fichier de secrets ${MAPT_DIR}/infrastructure/.env (0600)..."
ENV_FILE="${MAPT_DIR}/infrastructure/.env"
if [ ! -f "${ENV_FILE}" ]; then
    RAND_SECRET=$(openssl rand -hex 32)
    RAND_ADMIN_PW=$(openssl rand -base64 18 | tr -dc 'A-Za-z0-9' | head -c 20)
    # Si un volume Postgres existe déjà (migration d'un serveur existant), préserver ses credentials
    if docker volume ls --format '{{.Name}}' 2>/dev/null | grep -q 'postgres_data'; then
        PG_PASS="mapt_db_pass_2026"
        MINIO_USER="minioadmin"
        MINIO_PASS="minioadmin"
        ENROLL_TOK="mapt-enroll-secret-token-2026"
        echo "[*] Volume Postgres existant détecté : préservation des identifiants DB/MinIO existants + nouveau SECRET_KEY aléatoire."
    else
        PG_PASS=$(openssl rand -hex 20)
        MINIO_USER="maptminio"
        MINIO_PASS=$(openssl rand -hex 20)
        ENROLL_TOK="mapt-enroll-$(openssl rand -hex 12)"
        echo "[*] Nouvelle installation : génération de secrets aléatoires complets."
    fi
    cat > "${ENV_FILE}" <<EOF
POSTGRES_DB=mapt
POSTGRES_USER=mapt
POSTGRES_PASSWORD=${PG_PASS}
MINIO_ROOT_USER=${MINIO_USER}
MINIO_ROOT_PASSWORD=${MINIO_PASS}
SECRET_KEY=${RAND_SECRET}
ACCESS_TOKEN_EXPIRE_MINUTES=30
DEFAULT_ENROLLMENT_TOKEN=${ENROLL_TOK}
INITIAL_ADMIN_USERNAME=admin
INITIAL_ADMIN_PASSWORD=${RAND_ADMIN_PW}
INITIAL_ADMIN_EMAIL=admin@mapt.local
EOF
    chmod 600 "${ENV_FILE}"
    echo "[+] Fichier ${ENV_FILE} créé (permissions 0600)."
else
    chmod 600 "${ENV_FILE}"
    echo "[+] Fichier ${ENV_FILE} existant conservé (permissions 0600 vérifiées)."
fi
