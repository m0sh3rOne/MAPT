#!/usr/bin/env bash
# ==============================================================================
# MAPT - Script de secours : Réinitialisation 2FA (TOTP) d'un administrateur
# ==============================================================================
# Utilisation sur le serveur MAPT (SSH / console locale) :
#   sudo bash /opt/MAPT/scripts/reset-admin-2fa.sh              # Réinitialise 'admin'
#   sudo bash /opt/MAPT/scripts/reset-admin-2fa.sh <username>   # Réinitialise un compte précis
#   sudo bash /opt/MAPT/scripts/reset-admin-2fa.sh --list       # Liste les comptes et leur état 2FA
#
# Effet :
#   - Supprime le secret TOTP (totp_secret = NULL, totp_enabled = FALSE)
#   - Incrémente token_version (révoque immédiatement les sessions JWT actives)
#   - Au prochain login, MAPT affichera un nouveau QR code à scanner
# ==============================================================================

set -euo pipefail

ENV_FILE="/opt/MAPT/infrastructure/.env"
POSTGRES_DB="mapt"
POSTGRES_USER="mapt"
CONTAINER="mapt-postgres"

if [ -f "$ENV_FILE" ]; then
    DB_VAL=$(grep -E '^POSTGRES_DB=' "$ENV_FILE" | head -n1 | cut -d'=' -f2- | tr -d '\r"'"'" || true)
    USER_VAL=$(grep -E '^POSTGRES_USER=' "$ENV_FILE" | head -n1 | cut -d'=' -f2- | tr -d '\r"'"'" || true)
    [ -n "${DB_VAL:-}" ] && POSTGRES_DB="$DB_VAL"
    [ -n "${USER_VAL:-}" ] && POSTGRES_USER="$USER_VAL"
fi

if ! docker ps --format '{{.Names}}' | grep -qx "$CONTAINER"; then
    echo "[ERREUR] Le conteneur '$CONTAINER' n'est pas démarré." >&2
    exit 1
fi

ARG="${1:-admin}"

if [ "$ARG" = "--help" ] || [ "$ARG" = "-h" ]; then
    sed -n '2,14p' "$0"
    exit 0
fi

if [ "$ARG" = "--list" ] || [ "$ARG" = "-l" ]; then
    echo "=== Comptes MAPT et statut 2FA ==="
    docker exec -i "$CONTAINER" psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
        "SELECT username, role, is_active, COALESCE(totp_enabled, FALSE) AS totp_enabled, COALESCE(token_version, 1) AS token_version FROM users ORDER BY role, username;"
    exit 0
fi

TARGET_USER="$ARG"

# Vérifier l'existence du compte
EXISTS=$(docker exec -i "$CONTAINER" psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAq -v target="$TARGET_USER" <<'SQL'
SELECT username || ' (' || role || ', 2FA=' || COALESCE(totp_enabled, FALSE) || ')'
FROM users
WHERE username = :'target';
SQL
)

if [ -z "$EXISTS" ]; then
    echo "[ERREUR] Aucun utilisateur MAPT trouvé avec l'identifiant '$TARGET_USER'." >&2
    echo "Astuce : lancez '$0 --list' pour voir les comptes disponibles." >&2
    exit 1
fi

echo "[*] Compte trouvé : $EXISTS"
read -r -p "Confirmer la réinitialisation du 2FA pour '$TARGET_USER' ? [o/N] " CONFIRM
case "$CONFIRM" in
    o|O|oui|OUI|y|Y|yes|YES) ;;
    *)
        echo "[*] Opération annulée."
        exit 0
        ;;
esac

docker exec -i "$CONTAINER" psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -v target="$TARGET_USER" <<'SQL'
UPDATE users
SET totp_secret = NULL,
    totp_enabled = FALSE,
    token_version = COALESCE(token_version, 1) + 1
WHERE username = :'target';
SQL

echo ""
echo "[OK] 2FA réinitialisé avec succès pour '$TARGET_USER'."
echo "     - Toutes les sessions JWT actives de ce compte ont été révoquées."
echo "     - À la prochaine connexion sur l'interface web, un nouveau QR code TOTP sera affiché."
echo "     - Si le compte était temporairement bloqué (HTTP 429), attendez 5 min ou lancez : sudo docker restart mapt-backend"
