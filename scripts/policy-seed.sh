#!/usr/bin/env bash
# Validates an application's policy file and loads it into the policy_config table of the running stack.
#   bash scripts/policy-seed.sh              the kube-resolve policy: policies/kube-resolve/policy.yaml
#   bash scripts/policy-seed.sh other-app    policies/other-app/policy.yaml against policies/other-app/schema.json (its own rows)
# Re-running is safe. Every key in the file is written, except keys the schema lists in x-seed-keep-existing
# (kube-resolve: kill_switch), which are only created when missing. A key that is no longer in the file is removed
# from the table, but only for this application: other applications' rows are never touched.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_env
APP="${1:-kube-resolve}"
python3 "$REPO_ROOT/scripts/policy.py" validate --app "$APP" || exit 1
python3 "$REPO_ROOT/scripts/policy.py" sql --app "$APP" \
  | docker compose --env-file "$REPO_ROOT/.env" -f "$COMPOSE_DIR/docker-compose.yaml" exec -T postgres \
      psql -U postgres -d incidents -v ON_ERROR_STOP=1 -q
log "policy_config for $APP:"
docker compose --env-file "$REPO_ROOT/.env" -f "$COMPOSE_DIR/docker-compose.yaml" exec -T postgres \
  psql -U postgres -d incidents -At -v app="$APP" <<'SQL'
SELECT key, left(value::text, 80) FROM policy_config WHERE app = :'app' ORDER BY key
SQL
