#!/usr/bin/env bash
# Phase 2: workflow 01 ingest (and, unless KR_SKIP_SLACK=1, 06 notify). Needs n8n and Postgres, NOT a cluster.
# Pod and ReplicaSet lookups fail (the kr-test pods do not exist), so ingest falls back to the name guess and
# records workload_resolved=false; the expected workload is the same either way.
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"
source "$KR_ROOT/tests/lib/n8n.sh"

require_n8n || exit 2
ai_off; trap ai_restore EXIT   # no Gemini calls in this phase's tests

NS="$TEST_NS"
OPEN="SELECT count(*) FROM incidents WHERE namespace='$NS' AND status <> 'resolved'"
ALL="SELECT count(*) FROM incidents WHERE namespace='$NS'"
EVENTS="SELECT count(*) FROM incident_events e JOIN incidents i ON i.id = e.incident_id WHERE i.namespace='$NS' AND e.event_type = 'alert_update'"
FIELD() { echo "SELECT $1 FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1"; }
# From Phase 3 on, 02 orchestrator moves a new incident to 'investigating' straight away, and from Phase 4 on
# 05 policy moves it to 'analyzed', so "open and not yet acted on" is any of these states. Both mean the same thing for the ingest checks below.
OPEN_STATE() { echo "SELECT CASE WHEN status IN ('new','investigating','analyzed') THEN 'open' ELSE status END FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1"; }

section "Phase 2: ingest"
reset_test_data

expect "firing alert is accepted (HTTP 200)" "$(post_alert crashloop-firing.json)" "200"
check  "one open incident"                  "$OPEN" "1"
check  "workload is deployment/kr-test-app" "$(FIELD workload)" "deployment/kr-test-app"
check  "alert type is CrashLoopBackOff"     "$(FIELD alert_type)" "CrashLoopBackOff"
check  "status is open (new or investigating)"                      "$(OPEN_STATE)" "open"
check  "two pods collapsed into one record" "SELECT jsonb_array_length(detail->'pods') FROM incident_events e JOIN incidents i ON i.id=e.incident_id WHERE i.namespace='$NS' AND e.event_type='state_change' ORDER BY e.id LIMIT 1" "2"
if [[ -z ${KR_SKIP_SLACK:-} ]]; then
  check "Slack message was posted and its timestamp stored" "$(FIELD "slack_message_ts IS NOT NULL")" "t" 30
fi

expect "same alert again is accepted"       "$(post_alert crashloop-firing.json)" "200"
check  "still one incident (duplicate)"     "$ALL" "1"
check  "duplicate logged as alert_update"   "$EVENTS" "1"

expect "one pod resolved is accepted"       "$(post_alert crashloop-one-pod-resolved.json)" "200"
check  "other pod still fails: not resolved" "$(OPEN_STATE)" "open"
check  "logged as another alert_update"     "$EVENTS" "2"

expect "all pods resolved is accepted"      "$(post_alert crashloop-all-resolved.json)" "200"
check  "incident is resolved"               "$(FIELD status)" "resolved"
check  "resolved_at is set"                 "$(FIELD "resolved_at IS NOT NULL")" "t"

expect "recurrence inside window accepted"  "$(post_alert crashloop-firing.json)" "200"
check  "same incident reopened, not a new one" "$ALL" "1"
check  "reopen_count is 1"                  "$(FIELD reopen_count)" "1"
check  "status is new again"                "$(OPEN_STATE)" "open"

# recurrence outside the reopen window (30 minutes) creates a new incident
post_alert crashloop-all-resolved.json >/dev/null
check  "resolved again"                     "$(FIELD status)" "resolved"
db "UPDATE incidents SET resolved_at = now() - interval '2 hours' WHERE namespace='$NS';" >/dev/null
expect "recurrence outside window accepted" "$(post_alert crashloop-firing.json)" "200"
check  "a second incident was created"      "$ALL" "2"
check  "only the new one is open"           "$OPEN" "1"

section "Phase 2: rejected input"
code=$(post_alert crashloop-firing.json "wrong-token")
if [[ $code == 401 || $code == 403 ]]; then pass "wrong token is rejected ($code)"; else fail "wrong token is rejected" "got HTTP $code"; fi
reset_test_data
post_alert malformed-wrong-version.json >/dev/null
sleep 5
expect "malformed payload creates no incident" "$(db "$ALL" | trim)" "0"

section "Phase 2: burst"
reset_test_data
for _ in $(seq 1 20); do post_alert crashloop-firing.json >/dev/null & done
wait
check  "20 simultaneous identical alerts: one open incident" "$OPEN" "1" 30
sleep 2
expect "and still exactly one incident in total" "$(db "$ALL" | trim)" "1"

reset_test_data
summary
