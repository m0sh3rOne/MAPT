#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# MAPT Host Security Setup (idempotent)
# 1. Installe / démarre le micro-service isolé mapt-netplan-helper (socket Unix)
# 2. Génère le certificat TLS auto-signé /etc/mapt/ssl/mapt.{crt,key} si absent
# ==============================================================================

MAPT_DIR="${MAPT_DIR:-/opt/MAPT}"
SSL_DIR="/etc/mapt/ssl"

echo "[*] Configuration du micro-service isolé mapt-netplan-helper..."
mkdir -p /run/mapt-netplan
chmod 755 /run/mapt-netplan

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
RuntimeDirectory=mapt-netplan
RuntimeDirectoryMode=0755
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

echo "[*] Vérification du certificat TLS HTTPS (${SSL_DIR})..."
mkdir -p "${SSL_DIR}"
chmod 755 "${SSL_DIR}"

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
