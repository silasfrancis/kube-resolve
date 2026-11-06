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

# The Slack signing secret comes from Slack (Basic Information -> App Credentials), it cannot be generated. n8n does NOT
# read this file: n8n keeps the secret in a Crypto credential. This is a TEST COPY of the same value, used only by
# tests/integration/phase5-approval.sh to sign its requests the way Slack does. Never overwritten.
if [[ ! -s "$DIR/slack_signing_secret" ]]; then
  printf '%s' 'REPLACE_ME_with_the_slack_signing_secret' > "$DIR/slack_signing_secret"
  chmod 644 "$DIR/slack_signing_secret"
  echo "created         : slack_signing_secret (placeholder: paste the real value from Slack, tests only)"
else
  echo "exists, keeping : slack_signing_secret"
fi

echo
echo "Done. Back up secrets/n8n_encryption_key separately (losing it makes stored n8n credentials unreadable)."