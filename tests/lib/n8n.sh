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
