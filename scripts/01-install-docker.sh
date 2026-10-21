#!/usr/bin/env bash
# Installs Docker Engine + Compose plugin from Docker's official apt repo,
# sets log rotation, and adds you to the docker group. Idempotent.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

. /etc/os-release
[[ $ID == ubuntu || $ID == debian ]] || die "Ubuntu/Debian only (found: $ID)"

if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
  log "Docker and Compose already installed: $(docker --version)"
else
  log "Installing Docker Engine from the official repo"
  as_root apt-get update -y
  as_root apt-get install -y ca-certificates curl gnupg
  as_root install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/${ID}/gpg" \
    | as_root gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg
  as_root chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/${ID} ${VERSION_CODENAME} stable" \
    | as_root tee /etc/apt/sources.list.d/docker.list >/dev/null
  as_root apt-get update -y
  as_root apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi

DAEMON_JSON=/etc/docker/daemon.json
if [[ ! -f $DAEMON_JSON ]]; then
  log "Writing $DAEMON_JSON (log rotation so container logs cannot fill the disk)"
  as_root tee "$DAEMON_JSON" >/dev/null <<'JSON'
{
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
JSON
  as_root systemctl restart docker
else
  warn "$DAEMON_JSON already exists, leaving it alone"
fi

as_root systemctl enable --now docker

if ! id -nG "$USER" | grep -qw docker; then
  as_root usermod -aG docker "$USER"
  warn "Added $USER to the docker group. Log out and back in (or run: newgrp docker) before using docker without sudo."
fi

log "Done: $(docker --version) / $(docker compose version)"
