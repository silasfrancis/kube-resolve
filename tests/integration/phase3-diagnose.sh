#!/usr/bin/env bash
# Phase 3: 02 orchestrator moves the incident to investigating, 03 diagnose collects evidence,
# 06 notify updates the message. Needs n8n + Postgres with workflows 01, 02, 03 diagnose and 06 ACTIVE.
# Does NOT need the kr-test pods: the namespace kr-test does not exist (or n8n-diagnose cannot read it), so the
# Kubernetes requests fail and the evidence is partial. That is the point: the pipeline must still finish, store
# what it has, and say that it is partial. Scenarios with a real failing pod belong to chaos/ (Phase 9).
# Allow up to ~2 minutes: if the cluster is down every request waits for its timeout.
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"
source "$KR_ROOT/tests/lib/n8n.sh"

require_n8n || exit 2
ai_off; trap ai_restore EXIT   # no Gemini calls in this phase's tests

NS="$TEST_NS"
# From Phase 4 on, 05 policy moves the incident from investigating to analyzed once it has decided. For the Phase 3
# checks both mean "being worked on", so they are reported as the same state.
STATUS="SELECT CASE WHEN status IN ('investigating','analyzed') THEN 'investigating' ELSE status END FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1"
HINTS="SELECT count(*) FROM evidence ev JOIN incidents i ON i.id = ev.incident_id WHERE i.namespace='$NS' AND ev.kind = 'hints'"
OUTCOMES="SELECT count(*) FROM incident_events e JOIN incidents i ON i.id = e.incident_id WHERE i.namespace='$NS' AND e.event_type = 'outcome' AND e.detail->>'step' = 'diagnose'"
DETAIL() { echo "SELECT e.detail->>'$1' FROM incident_events e JOIN incidents i ON i.id = e.incident_id WHERE i.namespace='$NS' AND e.event_type = 'outcome' AND e.detail->>'step' = 'diagnose' ORDER BY e.id DESC LIMIT 1"; }

section "Phase 3: investigation starts and evidence is stored"
reset_test_data

expect "firing alert is accepted (HTTP 200)" "$(post_alert crashloop-firing.json)" "200"
check  "incident moves to investigating"     "$STATUS" "investigating" 30
check  "state change new -> investigating was logged by 02-orchestrator" \
       "SELECT count(*) FROM incident_events e JOIN incidents i ON i.id=e.incident_id WHERE i.namespace='$NS' AND e.event_type='state_change' AND e.from_status='new' AND e.to_status='investigating' AND e.actor='02-orchestrator'" "1" 30
check  "a hints evidence row is stored"      "$HINTS" "1" 150
check  "one diagnose outcome event"          "$OUTCOMES" "1" 30
check  "outcome names the alert type"        "$(DETAIL alert_type)" "CrashLoopBackOff" 30
check  "evidence is marked partial (kr-test has no pods)" "$(DETAIL partial)" "true" 30
check  "hints row says unknown category"     "SELECT ev.payload->>'likely_category' FROM evidence ev JOIN incidents i ON i.id=ev.incident_id WHERE i.namespace='$NS' AND ev.kind='hints' ORDER BY ev.id DESC LIMIT 1" "unknown" 30
check  "collection errors are stored as evidence" "SELECT count(*) > 0 FROM evidence ev JOIN incidents i ON i.id=ev.incident_id WHERE i.namespace='$NS' AND ev.kind='collection_error'" "t" 30
check  "every evidence row is marked redacted" "SELECT count(*) FROM evidence ev JOIN incidents i ON i.id=ev.incident_id WHERE i.namespace='$NS' AND NOT ev.redacted" "0" 30
check  "the diagnose outcome lists the evidence ids" "SELECT jsonb_array_length(e.detail->'evidence_ids') > 0 FROM incident_events e JOIN incidents i ON i.id=e.incident_id WHERE i.namespace='$NS' AND e.detail->>'step'='diagnose' ORDER BY e.id DESC LIMIT 1" "t" 30

section "Phase 3: duplicates do not investigate again"
expect "same alert again is accepted"        "$(post_alert crashloop-firing.json)" "200"
sleep 8
expect "still one hints row"                 "$(db "$HINTS" | trim)" "1"
expect "still one diagnose outcome"          "$(db "$OUTCOMES" | trim)" "1"

section "Phase 3: a reopened incident is investigated again"
expect "all pods resolved is accepted"      "$(post_alert crashloop-all-resolved.json)" "200"
check  "incident is resolved"               "$STATUS" "resolved" 30
expect "recurrence inside window accepted"  "$(post_alert crashloop-firing.json)" "200"
check  "investigating again"                "$STATUS" "investigating" 30
check  "a second hints row is stored"       "$HINTS" "2" 150
check  "two diagnose outcomes"              "$OUTCOMES" "2" 30
expect "still one incident"                 "$(db "SELECT count(*) FROM incidents WHERE namespace='$NS'" | trim)" "1"

reset_test_data
summary
