#!/usr/bin/env bash
# Host tools the stack and the other scripts need: jq, git, curl, openssl, netcat,
# and the cloudflared CLI (used once, to create the tunnel). kubectl, kind and helm
# are installed later, in the kind phase.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

log "Installing base packages"
as_root apt-get update -y
as_root apt-get install -y jq git curl openssl netcat-openbsd make ca-certificates gnupg

if command -v cloudflared >/dev/null; then
  log "cloudflared already installed: $(cloudflared --version | head -n1)"
else
  log "Installing cloudflared from Cloudflare's apt repo"
  as_root install -m 0755 -d /usr/share/keyrings
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
    | as_root tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
  echo 'deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main' \
    | as_root tee /etc/apt/sources.list.d/cloudflared.list >/dev/null
  as_root apt-get update -y
  as_root apt-get install -y cloudflared
  log "Installed: $(cloudflared --version | head -n1)"
fi
