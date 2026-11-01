#!/usr/bin/env bash
# Validates policies/policy.yaml and loads it into the policy_config table of the running stack.
#   bash scripts/policy-seed.sh            on the VM, from the repo root
# Re-running is safe: every key is updated except kill_switch, which is only created when missing.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_env
python3 "$REPO_ROOT/scripts/policy.py" validate "$REPO_ROOT/policies/policy.yaml" || exit 1
python3 "$REPO_ROOT/scripts/policy.py" sql "$REPO_ROOT/policies/policy.yaml" \
  | docker compose --env-file "$REPO_ROOT/.env" -f "$COMPOSE_DIR/docker-compose.yaml" exec -T postgres \
      psql -U postgres -d incidents -v ON_ERROR_STOP=1 -q
log "policy_config loaded:"
docker compose --env-file "$REPO_ROOT/.env" -f "$COMPOSE_DIR/docker-compose.yaml" exec -T postgres \
  psql -U postgres -d incidents -At -c "SELECT key, left(value::text, 80) FROM policy_config ORDER BY key"
