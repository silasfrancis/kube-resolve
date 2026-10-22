#!/usr/bin/env bash
# One command to prepare a fresh Ubuntu/Debian VM for KubeResolve:
#   preflight checks -> Docker Engine + Compose -> host tools (jq, git, cloudflared, ...) -> optional firewall
#
#   bash scripts/bootstrap-vm.sh                    # everything except the firewall
#   bash scripts/bootstrap-vm.sh --with-firewall    # also run the ufw step (asks for confirmation)
#
# Safe to re-run. Run it from the unzipped repo; it needs scripts/lib.sh and its siblings next to it.
# (Run with `bash` so it works even if unzipping dropped the executable bits.)
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[[ -f "$SCRIPT_DIR/lib.sh" ]] || { echo "lib.sh not found next to this script. Unzip the whole kuberesolve folder." >&2; exit 1; }
source "$SCRIPT_DIR/lib.sh"

WITH_FIREWALL=false
[[ "${1:-}" == "--with-firewall" ]] && WITH_FIREWALL=true

# unzip/scp from some systems drop exec bits; restore them
chmod +x "$SCRIPT_DIR"/*.sh "$SCRIPT_DIR"/local/*.sh "$COMPOSE_DIR"/scripts/*.sh \
         "$COMPOSE_DIR"/scripts/postgres/init/*.sh 2>/dev/null || true

step() { echo; log "=== $1 ==="; }

step "1/4 Preflight (read-only checks)"
bash "$SCRIPT_DIR/00-preflight.sh" || warn "preflight reported problems; review the output above"

step "2/4 Docker Engine + Compose"
bash "$SCRIPT_DIR/01-install-docker.sh"

step "3/4 Host tools (jq, git, curl, openssl, netcat, cloudflared)"
bash "$SCRIPT_DIR/02-install-tools.sh"

if $WITH_FIREWALL; then
  step "4/4 Firewall (ufw)"
  bash "$SCRIPT_DIR/03-firewall.sh"
else
  step "4/4 Firewall skipped (re-run with --with-firewall, or run scripts/03-firewall.sh)"
fi

echo
log "VM bootstrap complete."
cat <<'NEXT'

Next steps:
  1. Log out and back in so the docker group applies (or: newgrp docker).
  2. cp compose/.env.example compose/.env   and review it (versions, SUBDOMAIN, EDITOR_SUBDOMAIN, DOMAIN_NAME)
  3. On YOUR PC: bash scripts/cloudflared-tunnel.sh --copy-to user@this-vm:~/kuberesolve
     (creates the tunnel + DNS and sends the credentials and config to this VM)
  4. Create the Cloudflare Access application for the editor hostname (compose/README.md)
  5. Back on this VM: bash scripts/04-start-stack.sh   (starts the stack and runs the smoke test)
NEXT
