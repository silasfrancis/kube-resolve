#!/usr/bin/env bash
# Turns the remediation kill switch on or off. With it on, no action is taken: policy answers notify-only and the
# remediate guards skip any action that is already in flight. Alerts, evidence and Slack messages keep working.
#   bash scripts/kill-switch.sh on "reason text"
#   bash scripts/kill-switch.sh off
#   bash scripts/kill-switch.sh status
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_env
psqlc() { docker compose --env-file "$REPO_ROOT/.env" -f "$COMPOSE_DIR/docker-compose.yaml" exec -T postgres \
            psql -U postgres -d incidents -At -v ON_ERROR_STOP=1 "$@"; }
case "${1:-}" in
  on)     reason="${2:-switched on by an operator}"
          psqlc -v reason="$reason" <<'SQL'
INSERT INTO policy_config (key, value) VALUES ('kill_switch', jsonb_build_object('enabled', true, 'reason', :'reason'))
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
SQL
          log "kill switch ON" ;;
  off)    psqlc <<'SQL'
INSERT INTO policy_config (key, value) VALUES ('kill_switch', '{"enabled": false, "reason": ""}')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;
SQL
          log "kill switch OFF" ;;
  status) psqlc -c "SELECT value FROM policy_config WHERE key = 'kill_switch'" ;;
  *)      die "usage: bash scripts/kill-switch.sh on \"reason\" | off | status" ;;
esac
