#!/usr/bin/env bash
# Generates compose/secrets/* (gitignored). Never overwrites an existing file,
# so re-running is safe. The n8n encryption key in particular must never change
# once credentials are stored: back it up somewhere other than the current host.
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/secrets"
mkdir -p "$DIR"
chmod 700 "$DIR"

gen() {
  local name=$1 bytes=$2 file="$DIR/$1"
  if [[ -s "$file" ]]; then
    echo "exists, keeping : $name"
  else
    openssl rand -hex "$bytes" | tr -d '\n' > "$file"
    # 644 on purpose: the file is bind-mounted into containers that run as
    # non-root users (postgres, node). The 700 directory keeps other host users out.
    chmod 644 "$file"
    echo "created         : $name"
  fi
}

gen postgres_superuser_password 24
gen n8n_db_password             24
gen migrator_password           24
gen n8n_app_password            24
gen n8n_encryption_key          32

# Cluster side: used by `task cluster:observability` (Alertmanager -> n8n token, Grafana admin password)
gen alertmanager_webhook_token  32
gen grafana_admin_password      24

echo
echo "Done. Back up secrets/n8n_encryption_key separately (losing it makes stored n8n credentials unreadable)."