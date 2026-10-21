#!/usr/bin/env bash
# Brings the compose stack up on the VM and runs the smoke test.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

need_cmd docker
cd "$COMPOSE_DIR"

if [[ ! -f .env ]]; then
  cp .env.example .env
  warn "Created compose/.env from the template. Review it (versions, SUBDOMAIN, DOMAIN_NAME), then re-run."
  exit 0
fi

bash ./scripts/gen-secrets.sh

# Before the kind cluster exists, only the base stack + tunnel can run
# (the kind override needs the external 'kind' network).
if ! grep -q '^COMPOSE_FILE=' .env; then
  if [[ -s secrets/cloudflared-credentials.json ]]; then
    echo 'COMPOSE_FILE=docker-compose.yaml:docker-compose.tunnel.yaml' >> .env
    log "Added COMPOSE_FILE (base + tunnel) to .env"
  else
    warn "No cloudflared credentials yet: starting the base stack only (run scripts/cloudflared-tunnel.sh on your PC and copy the files over)"
  fi
fi

docker compose config -q
docker compose pull
docker compose up -d

log "Waiting for services to become healthy (up to 3 minutes)"
for _ in $(seq 1 36); do
  if ! docker compose ps --format '{{.Name}} {{.Health}}' | grep -Eq 'starting|unhealthy'; then break; fi
  sleep 5
done
docker compose ps

bash ./scripts/smoke-test.sh
