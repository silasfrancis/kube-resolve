#!/usr/bin/env bash
# Run on YOUR Linux PC (it needs a browser for the Cloudflare login). Not part of the VM sequence.
#
#   bash scripts/cloudflared-tunnel.sh
#   option: --tunnel-name NAME   (default: kube-resolve)
#
# Hostnames come from .env in the repo root. Override any of them for one run:
#   DOMAIN_NAME=lefrancis.org SUBDOMAIN=n8n EDITOR_SUBDOMAIN=n8n-admin bash scripts/cloudflared-tunnel.sh
#
# What it does:
#   1. cloudflared tunnel login          opens/prints a Cloudflare URL: pick your domain
#   2. creates the tunnel (or reuses it)
#   3. creates proxied CNAMEs for the webhook host and the editor host (from .env)
#   4. writes the tunnel UUID into compose/cloudflared/config.yaml
#   5. copies the credentials JSON to compose/secrets/cloudflared-credentials.json
# Getting config.yaml and the credentials onto the VM is scripts/push-to-vm.sh's job.
#
# Needs the cloudflared CLI on this machine: https://pkg.cloudflare.com
# (on Debian/Ubuntu: bash scripts/install-tools.sh --pc).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

TUNNEL_NAME="${TUNNEL_NAME:-kube-resolve}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --tunnel-name) TUNNEL_NAME="${2:?--tunnel-name needs a value}"; shift 2 ;;
    -h|--help)     sed -n '2,17p' "$0"; exit 0 ;;
    *)             die "unknown option: $1" ;;
  esac
done

command -v cloudflared >/dev/null 2>&1 || die "cloudflared CLI not found on this machine (see the top of this script)"
load_env

require_var DOMAIN_NAME
require_var SUBDOMAIN
require_var EDITOR_SUBDOMAIN
: "${PROMETHEUS_SUBDOMAIN:=prometheus}"
: "${GRAFANA_SUBDOMAIN:=grafana}"

DOMAIN="$DOMAIN_NAME"
HOOK_FQDN="${SUBDOMAIN}.${DOMAIN}"
EDITOR_FQDN="${EDITOR_SUBDOMAIN}.${DOMAIN}"
PROM_FQDN="${PROMETHEUS_SUBDOMAIN}.${DOMAIN}"
GRAFANA_FQDN="${GRAFANA_SUBDOMAIN}.${DOMAIN}"
HOSTS=("$HOOK_FQDN" "$EDITOR_FQDN" "$PROM_FQDN" "$GRAFANA_FQDN")

CF_DIR="$HOME/.cloudflared"
CONFIG="$COMPOSE_DIR/cloudflared/config.yaml"
CREDS_DEST="$COMPOSE_DIR/secrets/cloudflared-credentials.json"

[[ -f $CONFIG ]] || die "missing $CONFIG"
echo "Webhook host : $HOOK_FQDN"
echo "Editor host  : $EDITOR_FQDN"
echo "Prometheus   : $PROM_FQDN"
echo "Grafana      : $GRAFANA_FQDN"
echo "Tunnel name  : $TUNNEL_NAME"
echo

if [[ ! -f $CF_DIR/cert.pem ]]; then
  log "Login: open the URL below in a browser and pick $DOMAIN"
  cloudflared tunnel login
else
  log "Already logged in ($CF_DIR/cert.pem exists)"
fi

find_id() {
  cloudflared tunnel list --name "$TUNNEL_NAME" -o json 2>/dev/null \
    | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -n1 || true
}

TUNNEL_ID="$(find_id)"
if [[ -z $TUNNEL_ID ]]; then
  log "Creating tunnel '$TUNNEL_NAME'"
  cloudflared tunnel create "$TUNNEL_NAME"
  TUNNEL_ID="$(find_id)"
else
  log "Tunnel '$TUNNEL_NAME' already exists"
fi
[[ -n $TUNNEL_ID ]] || die "could not determine the tunnel UUID"
log "Tunnel UUID: $TUNNEL_ID"

[[ -f $CF_DIR/$TUNNEL_ID.json ]] || die "credentials file $CF_DIR/$TUNNEL_ID.json not found.
The tunnel exists but its credentials are not on this machine. Delete and recreate it:
  cloudflared tunnel delete $TUNNEL_NAME   (then re-run this script)"

for FQDN in "${HOSTS[@]}"; do
  log "Routing DNS: $FQDN -> tunnel"
  if out="$(cloudflared tunnel route dns "$TUNNEL_NAME" "$FQDN" 2>&1)"; then
    echo "$out" | sed 's/^/  /'
  elif grep -qi "already exists" <<<"$out"; then
    warn "A DNS record for $FQDN already exists."
    warn "If it is the CNAME from an earlier run, that is fine. If it is an old A record pointing at the VM IP,"
    warn "delete it in the Cloudflare dashboard and re-run this script."
  else
    echo "$out" >&2; die "route dns failed for $FQDN"
  fi
done

log "Writing tunnel UUID into compose/cloudflared/config.yaml"
sed -i -E "s|^tunnel:.*|tunnel: ${TUNNEL_ID}|" "$CONFIG"
for FQDN in "${HOSTS[@]}"; do
  grep -q "hostname: ${FQDN}\$" "$CONFIG" || warn "ingress hostname in config.yaml is missing ${FQDN}; edit it to match"
done

log "Saving credentials to compose/secrets/cloudflared-credentials.json"
mkdir -p "$COMPOSE_DIR/secrets"
chmod 700 "$COMPOSE_DIR/secrets"
cp "$CF_DIR/$TUNNEL_ID.json" "$CREDS_DEST"
chmod 644 "$CREDS_DEST"

if [[ -f $CF_DIR/cert.pem ]] && confirm "Delete $CF_DIR/cert.pem? (account-level credential, only needed to create tunnels/DNS; safe to delete)"; then
  rm -f "$CF_DIR/cert.pem"
fi

echo
log "Done. Next: bash scripts/push-to-vm.sh (sends config.yaml and the credentials to the VM)."
warn "Create the Cloudflare Access application for ${EDITOR_FQDN} BEFORE starting the stack (compose/README.md)."
warn "Do not commit compose/secrets/ (it is gitignored); commit the updated cloudflared/config.yaml."
