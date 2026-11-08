#!/usr/bin/env bash
# Talking to n8n the way Alertmanager does. Source after common.sh.
#   N8N_URL            default http://127.0.0.1:5678 (run on the VM, or through the SSH tunnel)
#   N8N_WEBHOOK_BASE   "webhook" (workflow active, default) or "webhook-test" (workflow open in the editor)
#   KR_WEBHOOK_TOKEN_FILE  default compose/secrets/alertmanager_webhook_token

N8N_URL="${N8N_URL:-http://127.0.0.1:5678}"
N8N_WEBHOOK_BASE="${N8N_WEBHOOK_BASE:-webhook}"
TOKEN_FILE="${KR_WEBHOOK_TOKEN_FILE:-$KR_ROOT/compose/secrets/alertmanager_webhook_token}"
TEST_NS="kr-test"      # every fixture uses this namespace, so cleanup never touches real incidents

# post_alert <fixture name or path> [token]   prints the HTTP status code
post_alert() {
  local file=$1 token=${2:-}
  [[ -f $file ]] || file="$FIXTURES/alertmanager/$1"
  [[ -n $token ]] || token=$(cat "$TOKEN_FILE")
  curl -sS -o /dev/null -w '%{http_code}' --max-time 15 -X POST "$N8N_URL/$N8N_WEBHOOK_BASE/alertmanager" \
    -H "Authorization: Bearer $token" -H 'Content-Type: application/json' --data-binary "@$file"
}

# Deletes only incidents in the test namespace (events, approvals, actions go with them).
reset_test_data() { db "DELETE FROM incidents WHERE namespace = '$TEST_NS';" >/dev/null; }

# Stops early with a clear message when the environment is not ready.
require_n8n() {
  local code
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 "$N8N_URL/healthz" 2>/dev/null) || code=000
  [[ $code == 200 ]] || { echo "n8n is not reachable at $N8N_URL (got $code). Start it with: task stack:up" >&2; return 1; }
  db "SELECT 1;" >/dev/null 2>&1 || { echo "cannot reach the incidents database (see KR_PSQL_CMD in tests/README.md)" >&2; return 1; }
}

# ---- Slack requests (Phase 5) ----------------------------------------------------------------------------------------
#   KR_SLACK_SECRET_FILE   default compose/secrets/slack_signing_secret: a test copy of the signing secret (n8n keeps its own
#                          copy in the Crypto credential of workflow 14). The tests sign with it, exactly as Slack does, so it
#                          must hold the same value as that credential (not the REPLACE_ME placeholder).
SLACK_SECRET_FILE="${KR_SLACK_SECRET_FILE:-$KR_ROOT/compose/secrets/slack_signing_secret}"
SLACK_BODY_FILE="${TMPDIR:-/tmp}/kr-slack-response.$$"

# Stops early when the signing secret was not set up.
require_slack_secret() {
  local s; s=$(tr -d '\n' < "$SLACK_SECRET_FILE" 2>/dev/null)
  if [[ -z $s || $s == REPLACE_ME* ]]; then
    echo "the Slack signing secret is not set: put it in $SLACK_SECRET_FILE (see slack/README.md)" >&2; return 1
  fi
}
urlenc() { python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""), end="")' "$1"; }

# slack_signature <timestamp> <body> [secret]   prints v0=<hex>
slack_signature() {
  local secret=${3:-$(tr -d '\n' < "$SLACK_SECRET_FILE")}
  printf 'v0=%s' "$(printf 'v0:%s:%s' "$1" "$2" | openssl dgst -sha256 -hmac "$secret" -hex | awk '{print $NF}')"
}

# post_slack <webhook path> <body> [timestamp] [signature]   prints the HTTP status; the response body is in $SLACK_BODY_FILE
# Without a timestamp and signature the request is signed correctly with the current time.
post_slack() {
  local path=$1 body=$2 ts=${3:-$(date +%s)} sig=${4:-}
  [[ -n $sig ]] || sig=$(slack_signature "$ts" "$body")
  curl -sS -o "$SLACK_BODY_FILE" -w '%{http_code}' --max-time 15 -X POST "$N8N_URL/$N8N_WEBHOOK_BASE/$path" \
    -H "X-Slack-Request-Timestamp: $ts" -H "X-Slack-Signature: $sig" \
    -H 'Content-Type: application/x-www-form-urlencoded' --data-binary "$body"
}

# click_body <approve|reject> <approval id> <incident id> <slack user id>   a signed-looking interactivity body (not signed yet)
click_body() {
  local action=kr_$1 json
  json=$(printf '{"type":"block_actions","user":{"id":"%s","username":"kr-test"},"channel":{"id":"C0KRTEST000"},"message":{"ts":"1700000000.000100"},"response_url":"https://hooks.slack.com/actions/T0KRTEST/0/kr-test","actions":[{"action_id":"%s","value":"%s:%s"}]}' "$4" "$action" "$2" "$3")
  printf 'payload=%s' "$(urlenc "$json")"
}

# command_body <slack user id> <text>   a slash command body for /investigate
command_body() {
  printf 'command=%%2Finvestigate&text=%s&user_id=%s&user_name=kr-test&channel_id=C0KRTEST000&response_url=%s' \
    "$(urlenc "$2")" "$1" "$(urlenc 'https://hooks.slack.com/commands/T0KRTEST/0/kr-test')"
}

# ---- AI (Phase 6) -----------------------------------------------------------------------------------------------------
# Integration tests of earlier phases must not spend Gemini calls (or have their decisions changed by an analysis).
# ai_off switches the AI off in the policy table and ai_restore puts the old `ai` row back; call `trap ai_restore EXIT` after ai_off.
ai_off() {
  AI_SAVED=$(db "SELECT value FROM policy_config WHERE app='kube-resolve' AND key='ai'" | head -1)
  db "INSERT INTO policy_config (app, key, value) VALUES ('kube-resolve', 'ai', '{\"enabled\": false}'::jsonb) ON CONFLICT (app, key) DO UPDATE SET value = EXCLUDED.value;" >/dev/null
}
ai_restore() {
  if [[ -n ${AI_SAVED:-} ]]; then
    db "UPDATE policy_config SET value = '${AI_SAVED//\'/\'\'}'::jsonb WHERE app='kube-resolve' AND key='ai';" >/dev/null
  else
    db "DELETE FROM policy_config WHERE app='kube-resolve' AND key='ai';" >/dev/null
  fi
}
