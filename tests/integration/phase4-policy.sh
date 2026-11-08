#!/usr/bin/env bash
# Phase 4: 05 policy decides, 08 remediate-restart acts (always as a DRY RUN here), 09 verify is not reached.
# Needs n8n + Postgres with workflows 01, 02, 03, 05, 06, 08, 09 and 13 ACTIVE. Does NOT need the kr-test pods and
# NEVER changes the cluster: dry-run is forced on, and the allowlist only names the fake workload kr-test-app.
# The policy in policy_config is saved first and put back at the end (also when the script is interrupted).
# A real restart, verified recovery and escalation of a failed one belong to the chaos suite (Phase 9) and to the
# runbook in workflows/specs/04-policy-remediate-verify.md.
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"
source "$KR_ROOT/tests/lib/n8n.sh"

require_n8n || exit 2

NS="$TEST_NS"
WL="deployment/kr-test-app"
FP=$(printf '%s' "kube-resolve|$NS|$WL|CrashLoopBackOff" | sha256sum | cut -d' ' -f1)

SAVED=$(db "SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM policy_config WHERE app='kube-resolve'" | head -1)
restore_policy() {
  db "DELETE FROM policy_config WHERE app='kube-resolve';" >/dev/null
  printf '%s' "$SAVED" | python3 -c "
import json,sys
for k,v in json.load(sys.stdin).items():
    print(\"INSERT INTO policy_config (app, key, value) VALUES ('kube-resolve', '%s', '%s'::jsonb);\" % (k.replace(\"'\",\"''\"), json.dumps(v).replace(\"'\",\"''\")))" | kr_psql >/dev/null
  reset_test_data
}
trap restore_policy EXIT

setpol() { db "INSERT INTO policy_config (app, key, value) VALUES ('kube-resolve', '$1', '$2'::jsonb) ON CONFLICT (app, key) DO UPDATE SET value = EXCLUDED.value;" >/dev/null; }
test_policy() {
  setpol kill_switch '{"enabled": false, "reason": ""}'
  setpol dry_run '{"enabled": true}'
  setpol allowed_workloads "[{\"cluster\": \"kube-resolve\", \"namespace\": \"$NS\", \"workloads\": [\"$WL\"]}]"
  setpol actions '{"restart": {"enabled": true, "mode": "auto", "cooldown_minutes": 15, "max_attempts": 2, "blocked_categories": ["config", "deployment", "resource", "storage", "scheduling"]}}'
  setpol alert_actions '{"CrashLoopBackOff": "restart", "OOMKilled": "none"}'
  setpol verify '{"deadline_minutes": 5, "poll_seconds": 30}'
  setpol approvals '{"expiry_minutes": 30, "approvers": []}'
  setpol never_automate '[]'
  setpol ai '{"enabled": false}'
}
STATUS="SELECT status FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1"
DECISION="SELECT detail->>'decision' FROM incident_events e JOIN incidents i ON i.id=e.incident_id WHERE i.namespace='$NS' AND e.event_type='decision' ORDER BY e.id DESC LIMIT 1"
REASONS="SELECT string_agg(r->>'code', ',' ORDER BY r->>'code') FROM incident_events e JOIN incidents i ON i.id=e.incident_id, jsonb_array_elements(e.detail->'reasons') r WHERE i.namespace='$NS' AND e.event_type='decision' AND e.id=(SELECT max(e2.id) FROM incident_events e2 JOIN incidents i2 ON i2.id=e2.incident_id WHERE i2.namespace='$NS' AND e2.event_type='decision')"
ACTIONS="SELECT count(*) FROM actions WHERE cluster='kube-resolve' AND namespace='$NS'"
REAL_ACTIONS="SELECT count(*) FROM actions WHERE namespace='$NS' AND NOT dry_run AND status <> 'skipped'"

section "Phase 4: automatic restart, dry run"
reset_test_data; test_policy
expect "firing alert is accepted"                     "$(post_alert crashloop-firing.json)" "200"
check  "policy decides auto_remediate"                "$DECISION" "auto_remediate" 150
check  "the decision has no reasons against it"       "$REASONS" "" 30
check  "the restart is recorded as a dry-run action"  "SELECT status || '/' || dry_run || '/' || action_type FROM actions WHERE namespace='$NS' ORDER BY id DESC LIMIT 1" "succeeded/true/restart" 60
check  "the dry run says nothing was sent"            "SELECT result->>'dry_run' FROM actions WHERE namespace='$NS' ORDER BY id DESC LIMIT 1" "true" 30
check  "a dry run leaves the incident at analyzed"    "$STATUS" "analyzed" 30
expect "no real action was recorded"                  "$(db "$REAL_ACTIONS" | trim)" "0"
check  "the timeline has decision before action"      "SELECT string_agg(event_type, ',' ORDER BY e.id) FROM incident_events e JOIN incidents i ON i.id=e.incident_id WHERE i.namespace='$NS' AND event_type IN ('decision','action')" "decision,action,action" 30

section "Phase 4: kill switch (through scripts/kill-switch.sh)"
reset_test_data; test_policy
bash "$KR_ROOT/scripts/kill-switch.sh" on "integration test" >/dev/null 2>&1
expect "kill switch row says enabled"                 "$(db "SELECT value->>'enabled' FROM policy_config WHERE app='kube-resolve' AND key='kill_switch'" | trim)" "true"
expect "firing alert is accepted"                     "$(post_alert crashloop-firing.json)" "200"
check  "policy answers notify_only"                   "$DECISION" "notify_only" 150
check  "because of the kill switch"                   "$REASONS" "kill_switch" 30
check  "the incident still gets analyzed"             "$STATUS" "analyzed" 30
expect "no action was even recorded"                  "$(db "$ACTIONS" | trim)" "0"
bash "$KR_ROOT/scripts/kill-switch.sh" off >/dev/null 2>&1
expect "kill switch row says disabled again"          "$(db "SELECT value->>'enabled' FROM policy_config WHERE app='kube-resolve' AND key='kill_switch'" | trim)" "false"

section "Phase 4: workload not in the allowlist"
reset_test_data; test_policy
setpol allowed_workloads '[]'
expect "firing alert is accepted"                     "$(post_alert crashloop-firing.json)" "200"
check  "policy answers notify_only"                   "$DECISION" "notify_only" 150
check  "because the workload is not allowlisted"      "$REASONS" "not_allowlisted" 30
expect "no action recorded"                           "$(db "$ACTIONS" | trim)" "0"

section "Phase 4: allowlist given as a pattern"
reset_test_data; test_policy
setpol allowed_workloads "[{\"cluster\": \"kube-resolve\", \"namespace\": \"$NS\", \"workloads\": [\"deployment/other\", \"deployment/kr-test-*\"]}]"
expect "firing alert is accepted"                     "$(post_alert crashloop-firing.json)" "200"
check  "policy accepts kr-test-app through the pattern" "$DECISION" "auto_remediate" 150
check  "the dry-run action is recorded"               "SELECT status || '/' || dry_run FROM actions WHERE namespace='$NS' ORDER BY id DESC LIMIT 1" "succeeded/true" 60

section "Phase 4: alert type with no automated action"
reset_test_data; test_policy
expect "OOMKilled alert is accepted"                  "$(post_alert oomkilled-firing.json)" "200"
check  "policy answers notify_only"                   "$DECISION" "notify_only" 150
check  "because OOMKilled has no action"              "$REASONS" "no_action_for_alert_type" 30
expect "no action recorded"                           "$(db "$ACTIONS" | trim)" "0"

section "Phase 4: approval mode waits for a human"
reset_test_data; test_policy
setpol actions '{"restart": {"enabled": true, "mode": "approval", "cooldown_minutes": 15, "max_attempts": 2, "blocked_categories": []}}'
expect "firing alert is accepted"                     "$(post_alert crashloop-firing.json)" "200"
check  "policy answers needs_approval"                "$DECISION" "needs_approval" 150
check  "the incident waits at analyzed"               "$STATUS" "analyzed" 30
expect "nothing was executed"                         "$(db "$ACTIONS" | trim)" "0"

section "Phase 4: cooldown after a real restart"
reset_test_data; test_policy
db "INSERT INTO incidents (fingerprint, cluster, namespace, workload, alert_type, status, resolved_at) VALUES ('kr-test-cooldown', 'kube-resolve', '$NS', '$WL', 'OOMKilled', 'resolved', now());" >/dev/null
db "INSERT INTO actions (incident_id, cluster, namespace, workload, action_type, status, dry_run, requested_at) SELECT id, cluster, namespace, workload, 'restart', 'succeeded', false, now() - interval '5 minutes' FROM incidents WHERE fingerprint='kr-test-cooldown';" >/dev/null
expect "firing alert is accepted"                     "$(post_alert crashloop-firing.json)" "200"
check  "policy answers notify_only"                   "$DECISION" "notify_only" 150
check  "because of the cooldown"                      "$REASONS" "cooldown" 30

section "Phase 4: maximum attempts escalates"
reset_test_data; test_policy
db "INSERT INTO incidents (fingerprint, cluster, namespace, workload, alert_type, status, resolved_at, attempt_count) VALUES ('$FP', 'kube-resolve', '$NS', '$WL', 'CrashLoopBackOff', 'resolved', now(), 2);" >/dev/null
expect "recurrence is accepted"                       "$(post_alert crashloop-firing.json)" "200"
check  "policy answers escalate"                      "$DECISION" "escalate" 150
check  "because of the attempt limit"                 "$REASONS" "max_attempts" 30
check  "the incident is escalated"                    "$STATUS" "escalated" 30
expect "it was the same incident, reopened"           "$(db "SELECT count(*) FROM incidents WHERE namespace='$NS'" | trim)" "1"

reset_test_data
summary
