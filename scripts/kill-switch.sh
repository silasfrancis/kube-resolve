#!/usr/bin/env bash
# Turns the kube-resolve remediation kill switch on or off. With it on, no action is taken: policy answers
# notify-only and the remediate guards skip any action that is requested. Alerts, evidence and Slack messages keep working.
#   bash scripts/kill-switch.sh on "reason text"
#   bash scripts/kill-switch.sh off
#   bash scripts/kill-switch.sh status
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_env
APP=kube-resolve
psqlc() { docker compose --env-file "$REPO_ROOT/.env" -f "$COMPOSE_DIR/docker-compose.yaml" exec -T postgres \
            psql -U postgres -d incidents -At -v ON_ERROR_STOP=1 -v app="$APP" "$@"; }
case "${1:-}" in
  on)     reason="${2:-switched on by an operator}"
          psqlc -v reason="$reason" <<'SQL'
INSERT INTO policy_config (app, key, value) VALUES (:'app', 'kill_switch', jsonb_build_object('enabled', true, 'reason', :'reason'))
ON CONFLICT (app, key) DO UPDATE SET value = EXCLUDED.value;
SQL
          log "kill switch ON" ;;
  off)    psqlc <<'SQL'
INSERT INTO policy_config (app, key, value) VALUES (:'app', 'kill_switch', '{"enabled": false, "reason": ""}')
ON CONFLICT (app, key) DO UPDATE SET value = EXCLUDED.value;
SQL
          log "kill switch OFF" ;;
  status) psqlc <<'SQL'
SELECT value FROM policy_config WHERE app = :'app' AND key = 'kill_switch'
SQL
          ;;
  *)      die "usage: bash scripts/kill-switch.sh on \"reason\" | off | status" ;;
esac
