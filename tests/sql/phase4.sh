#!/usr/bin/env bash
# Phase 4 SQL tests: config-load, policy-context, decision-record, action-request (the guards), action-finish,
# verify-load, verify-finish, escalate, notify-load (decision and action), and the policy seed (scripts/policy.py sql).
# Started by tests/sql/run.sh on a throwaway database. Statements run as a role with n8n_app's rights
# (SELECT, INSERT, UPDATE; no DELETE). Needs python3 with PyYAML for the seed test.
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"
: "${KR_SQL_PSQL:?run this through tests/sql/run.sh}"
export KR_PSQL_CMD="$KR_SQL_PSQL"

one() { db "$1" | head -1 | trim; }
db "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='kr_app_test') THEN CREATE ROLE kr_app_test NOLOGIN; END IF; END \$\$;" >/dev/null
db "GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO kr_app_test;" >/dev/null

run() {   # run <sqlfile> <PREPARE types> <EXECUTE args>
  local f="$KR_ROOT/workflows/sql/$1" types=$2 args=$3
  { echo "SET ROLE kr_app_test;"; [[ -n $types ]] && echo "PREPARE q($types) AS" || echo "PREPARE q AS"
    sed 's/;[[:space:]]*$//' "$f" | grep -v '^--'; echo ';'; echo "EXECUTE q$([[ -n $args ]] && echo "($args)");"; } \
    | kr_psql 2>&1 | grep -v -e '^SET$' -e '^PREPARE$'
}
q() { printf '%s' "${1//\'/\'\'}"; }

NS=sqltest4
WL=deployment/app4
fire() {  # fire <fingerprint> [alert_type]   (real ingest query)
  local j; j=$(cat <<JSON
{"fingerprint":"$1","severity":"warning","source":"alertmanager","cluster":"kube-resolve","namespace":"$NS","workload":"$WL","alert_type":"${2:-CrashLoopBackOff}","group_key":null,"starts_at":"2026-10-26T10:00:00Z","summary":"summary for $1","pods":["pod-a"],"labels":{},"workload_resolved":true,"reopen_window_minutes":30}
JSON
)
  run ingest-firing.sql text "'$(q "$j")'"
}
idof()  { one "SELECT id FROM incidents WHERE fingerprint='$1' ORDER BY id DESC LIMIT 1"; }
status() { one "SELECT status FROM incidents WHERE id=$1"; }
setpol() { db "INSERT INTO policy_config (key, value) VALUES ('$1', '$2'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;" >/dev/null; }
policy_default() {
  setpol kill_switch '{"enabled": false, "reason": ""}'
  setpol dry_run '{"enabled": false}'
  setpol actions '{"restart": {"enabled": true, "mode": "auto", "cooldown_minutes": 15, "max_attempts": 2, "blocked_categories": []}}'
}
cleanup() { db "DELETE FROM incidents WHERE namespace='$NS';" >/dev/null; }

cleanup
db "DELETE FROM policy_config;" >/dev/null

section "config-load.sql"
expect "empty table gives an empty object" "$(run config-load.sql '' '' | tr -d ' ')" "{}"
policy_default
out=$(run config-load.sql '' '')
[[ $out == *'"kill_switch"'* && $out == *'"restart"'* && $out == *'"dry_run"'* ]] && pass "returns every key, kill switch included" || fail "returns every key" "$out"
expect "one row" "$(run config-load.sql '' '' | wc -l | trim)" "1"

section "policy-context.sql"
fire c1 >/dev/null; ID=$(idof c1)
db "INSERT INTO evidence (incident_id, source, kind, payload) VALUES ($ID, 'other', 'hints', '{\"likely_category\":\"app_error\",\"hints\":[]}');" >/dev/null
row=$(run policy-context.sql bigint "$ID")
[[ $row == "$ID|kube-resolve|$NS|$WL|CrashLoopBackOff|new|0|"* ]] && pass "row has the incident fields and attempt_count" || fail "incident fields" "$row"
[[ $row == *'"likely_category": "app_error"'* ]] && pass "includes the newest hints" || fail "hints" "$row"
expect "no actions yet: empty array"            "$(one "SELECT recent_actions FROM ( $(sed 's/;[[:space:]]*$//' "$KR_ROOT/workflows/sql/policy-context.sql" | grep -v '^--' | sed "s/\$1/$ID/g") ) x")" "[]"
db "INSERT INTO actions (incident_id, cluster, namespace, workload, action_type, status, requested_at) VALUES ($ID,'kube-resolve','$NS','$WL','restart','succeeded', now() - interval '10 minutes');" >/dev/null
db "INSERT INTO actions (incident_id, cluster, namespace, workload, action_type, status, requested_at) VALUES ($ID,'kube-resolve','$NS','$WL','restart','succeeded', now() - interval '2 days');" >/dev/null
db "INSERT INTO actions (incident_id, cluster, namespace, workload, action_type, status, requested_at) VALUES ($ID,'kube-resolve','$NS','deployment/other','restart','succeeded', now());" >/dev/null
expect "only this workload's actions from the last 24 hours" "$(one "SELECT jsonb_array_length(recent_actions) FROM ( $(sed 's/;[[:space:]]*$//' "$KR_ROOT/workflows/sql/policy-context.sql" | grep -v '^--' | sed "s/\$1/$ID/g") ) x")" "1"
expect "unknown incident returns no row"        "$(run policy-context.sql bigint 999999999 | wc -l | trim)" "0"
db "DELETE FROM actions WHERE namespace='$NS';" >/dev/null      # the rows above must not start a cooldown in the next section

section "decision-record.sql"
fire d1 >/dev/null; ID=$(idof d1)
db "UPDATE incidents SET status='investigating' WHERE id=$ID;" >/dev/null
DEC='{"decision":"auto_remediate","action":"restart","dry_run":false,"reasons":[]}'
expect "investigating becomes analyzed"         "$(run decision-record.sql 'bigint, text' "$ID, '$DEC'" | tr -d ' ')" "$ID|analyzed"
expect "status stored"                          "$(status $ID)" "analyzed"
expect "decision event written by 05-policy"    "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='decision' AND actor='05-policy' AND detail->>'decision'='auto_remediate' AND from_status='investigating' AND to_status='analyzed'")" "1"
expect "a second decision keeps the status"     "$(run decision-record.sql 'bigint, text' "$ID, '$DEC'" | tr -d ' ')" "$ID|analyzed"
expect "and adds a second event"                "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='decision'")" "2"
db "UPDATE incidents SET status='resolved', resolved_at=now() WHERE id=$ID;" >/dev/null
expect "a resolved incident stays resolved"     "$(run decision-record.sql 'bigint, text' "$ID, '$DEC'" | tr -d ' ')" "$ID|resolved"

section "action-request.sql: the guards"
policy_default
fire a1 >/dev/null; ID=$(idof a1)
db "UPDATE incidents SET status='analyzed' WHERE id=$ID;" >/dev/null
out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{\"k\":\"v\"}', 'policy'")
[[ $out =~ ^[0-9]+\|executing\|\|f\|$NS\|$WL$ ]] && pass "happy path: executing, not a dry run" || fail "happy path" "$out"
ACT=$(echo "$out" | cut -d'|' -f1)
expect "incident is remediating"                "$(status $ID)" "remediating"
expect "attempt_count is 1 and last_action_at set" "$(one "SELECT attempt_count || '/' || (last_action_at IS NOT NULL) FROM incidents WHERE id=$ID")" "1/true"
expect "params stored"                          "$(one "SELECT params->>'k' FROM actions WHERE id=$ACT")" "v"
expect "requested_by stored"                    "$(one "SELECT requested_by FROM actions WHERE id=$ACT")" "policy"
expect "state change event analyzed -> remediating" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='action' AND from_status='analyzed' AND to_status='remediating' AND (detail->>'action_id')::bigint=$ACT")" "1"
out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{}', 'policy'")
[[ $out =~ ^[0-9]+\|skipped\|incident_not_open\|f\| ]] && pass "second request for the same incident is skipped (incident_not_open)" || fail "second request" "$out"
expect "and nothing else changed"               "$(one "SELECT status || '/' || attempt_count FROM incidents WHERE id=$ID")" "remediating/1"
expect "the skip is recorded as an action row"  "$(one "SELECT count(*) FROM actions WHERE incident_id=$ID AND status='skipped' AND skipped_reason='incident_not_open'")" "1"

fire a2 >/dev/null; ID=$(idof a2); db "UPDATE incidents SET status='analyzed' WHERE id=$ID;" >/dev/null
setpol kill_switch '{"enabled": true, "reason": "test"}'
out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{}', 'policy'")
[[ $out =~ \|skipped\|kill_switch\| ]] && pass "kill switch: skipped" || fail "kill switch" "$out"
expect "kill switch leaves the incident alone"  "$(one "SELECT status || '/' || attempt_count FROM incidents WHERE id=$ID")" "analyzed/0"
setpol kill_switch '{"enabled": false, "reason": ""}'

setpol actions '{"restart": {"enabled": false, "mode": "auto", "cooldown_minutes": 15, "max_attempts": 2}}'
out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{}', 'policy'")
[[ $out =~ \|skipped\|action_disabled\| ]] && pass "disabled action: skipped" || fail "disabled action" "$out"
setpol actions '{}'
out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{}', 'policy'")
[[ $out =~ \|skipped\|action_disabled\| ]] && pass "action missing from the policy: skipped" || fail "missing action" "$out"
policy_default

# cooldown: a real restart of the same workload 5 minutes ago (another incident on the same workload)
db "INSERT INTO actions (incident_id, cluster, namespace, workload, action_type, status, requested_at) VALUES ($(idof a1),'kube-resolve','$NS','$WL','restart','succeeded', now() - interval '5 minutes');" >/dev/null
out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{}', 'policy'")
[[ $out =~ \|skipped\|cooldown\| ]] && pass "cooldown: a restart 5 minutes ago blocks" || fail "cooldown" "$out"
db "UPDATE actions SET requested_at = now() - interval '16 minutes' WHERE incident_id=$(idof a1) AND status='succeeded';" >/dev/null
db "UPDATE actions SET requested_at = now() - interval '16 minutes' WHERE incident_id=$(idof a1) AND status='executing';" >/dev/null
db "UPDATE actions SET requested_at = now() - interval '16 minutes' WHERE incident_id=$(idof a1);" >/dev/null
out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{}', 'policy'")
[[ $out =~ \|executing\| ]] && pass "cooldown: a restart 16 minutes ago does not block" || fail "cooldown expired" "$out"
db "UPDATE incidents SET status='analyzed' WHERE id=$ID;" >/dev/null    # reuse the incident for the next checks
db "UPDATE actions SET status='skipped', skipped_reason='x' WHERE incident_id=$ID AND status='executing';" >/dev/null

# max attempts
db "UPDATE incidents SET attempt_count=2 WHERE id=$ID;" >/dev/null
out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{}', 'policy'")
[[ $out =~ \|skipped\|max_attempts\| ]] && pass "maximum attempts: skipped" || fail "max attempts" "$out"
expect "and the incident is untouched"          "$(status $ID)" "analyzed"

# incident states that must never be acted on
for st in resolved escalated verifying awaiting_approval new; do
  db "UPDATE incidents SET status='$st', attempt_count=0 WHERE id=$ID;" >/dev/null
  out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{}', 'policy'")
  [[ $out =~ \|skipped\|incident_not_open\| ]] && pass "incident is $st: skipped" || fail "incident $st" "$out"
done
db "UPDATE incidents SET status='investigating', attempt_count=0 WHERE id=$ID;" >/dev/null
out=$(run action-request.sql 'bigint, text, text, text' "$ID, 'restart', '{}', 'policy'")
[[ $out =~ \|executing\| ]] && pass "an investigating incident can be acted on" || fail "investigating" "$out"

# failed and executing actions count for the cooldown, skipped ones do not
fire a3 >/dev/null; ID3=$(idof a3); db "UPDATE incidents SET status='analyzed' WHERE id=$ID3;" >/dev/null
db "DELETE FROM actions WHERE namespace='$NS';" >/dev/null 2>&1 || db "UPDATE actions SET requested_at = now() - interval '3 days' WHERE namespace='$NS';" >/dev/null
db "INSERT INTO actions (incident_id, cluster, namespace, workload, action_type, status, requested_at) VALUES ($ID3,'kube-resolve','$NS','$WL','restart','skipped', now());" >/dev/null
out=$(run action-request.sql 'bigint, text, text, text' "$ID3, 'restart', '{}', 'policy'")
[[ $out =~ \|executing\| ]] && pass "a skipped action does not start a cooldown" || fail "skipped does not count" "$out"
fire a4 other >/dev/null 2>&1; fire a4 OOMKilled >/dev/null; ID4=$(idof a4); db "UPDATE incidents SET status='analyzed' WHERE id=$ID4;" >/dev/null
db "UPDATE actions SET status='failed' WHERE incident_id=$ID3 AND status='executing';" >/dev/null
out=$(run action-request.sql 'bigint, text, text, text' "$ID4, 'restart', '{}', 'policy'")
[[ $out =~ \|skipped\|cooldown\| ]] && pass "a failed restart still starts the cooldown" || fail "failed counts" "$out"

# dry run
setpol dry_run '{"enabled": true}'
fire a5 >/dev/null 2>&1; fire a5 OOMKilled >/dev/null 2>&1
fire a6 BadThing >/dev/null 2>&1
db "UPDATE actions SET requested_at = now() - interval '3 days' WHERE namespace='$NS';" >/dev/null
fire a7 PodPending >/dev/null; ID7=$(idof a7); db "UPDATE incidents SET status='analyzed' WHERE id=$ID7;" >/dev/null
out=$(run action-request.sql 'bigint, text, text, text' "$ID7, 'restart', '{}', 'policy'")
[[ $out =~ \|executing\|\|t\| ]] && pass "dry run: executing with dry_run true" || fail "dry run" "$out"
expect "dry run does not change the incident"   "$(one "SELECT status || '/' || attempt_count || '/' || (last_action_at IS NULL) FROM incidents WHERE id=$ID7")" "analyzed/0/true"
out=$(run action-request.sql 'bigint, text, text, text' "$ID7, 'restart', '{}', 'policy'")
[[ $out =~ \|executing\|\|t\| ]] && pass "dry run again: no cooldown, no attempt limit" || fail "dry run twice" "$out"
setpol dry_run '{"enabled": false}'

# the database refuses anything that is not one of the four actions
out=$(run action-request.sql 'bigint, text, text, text' "$ID7, 'delete_pvc', '{}', 'policy' " 2>&1)
[[ $out == *violates* || $out == *ERROR* ]] && pass "an action outside the allowlisted four is rejected" || fail "delete_pvc" "$out"
expect "unknown incident returns no row"        "$(run action-request.sql 'bigint, text, text, text' "999999999, 'restart', '{}', 'policy'" | wc -l | trim)" "0"

section "action-request.sql: parallel callers"
fire p1 >/dev/null; IDP=$(idof p1); db "UPDATE incidents SET status='analyzed' WHERE id=$IDP;" >/dev/null
db "UPDATE actions SET requested_at = now() - interval '3 days' WHERE namespace='$NS';" >/dev/null
for n in 1 2 3 4 5 6 7 8; do ( run action-request.sql 'bigint, text, text, text' "$IDP, 'restart', '{}', 'policy'" >/dev/null ) & done; wait
expect "8 parallel requests: exactly one executes"  "$(one "SELECT count(*) FROM actions WHERE incident_id=$IDP AND status='executing'")" "1"
expect "the others are skipped as incident_not_open" "$(one "SELECT count(*) FROM actions WHERE incident_id=$IDP AND status='skipped' AND skipped_reason='incident_not_open'")" "7"
expect "attempt_count is 1"                     "$(one "SELECT attempt_count FROM incidents WHERE id=$IDP")" "1"
expect "incident is remediating"                "$(status $IDP)" "remediating"

section "action-finish.sql"
ACTP=$(one "SELECT id FROM actions WHERE incident_id=$IDP AND status='executing'")
RES='{"http_status":200,"baseline":{"ready":1}}'
expect "real success: incident goes to verifying" "$(run action-finish.sql 'bigint, text, text' "$ACTP, 'succeeded', '$RES'" | tr -d ' ')" "$ACTP|succeeded|verifying"
expect "result and finished_at stored"          "$(one "SELECT (result->>'http_status') || '/' || (finished_at IS NOT NULL) FROM actions WHERE id=$ACTP")" "200/true"
expect "event remediating -> verifying"         "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$IDP AND event_type='action' AND from_status='remediating' AND to_status='verifying'")" "1"
expect "a second finish changes nothing"        "$(run action-finish.sql 'bigint, text, text' "$ACTP, 'failed', '{}'" | wc -l | trim)" "0"
expect "and the action stays succeeded"         "$(one "SELECT status FROM actions WHERE id=$ACTP")" "succeeded"

fire f1 >/dev/null; IDF=$(idof f1); db "UPDATE incidents SET status='analyzed' WHERE id=$IDF;" >/dev/null
db "UPDATE actions SET requested_at = now() - interval '3 days' WHERE namespace='$NS';" >/dev/null
ACTF=$(run action-request.sql 'bigint, text, text, text' "$IDF, 'restart', '{}', 'policy'" | cut -d'|' -f1)
expect "real failure: incident is escalated"    "$(run action-finish.sql 'bigint, text, text' "$ACTF, 'failed', '{\"message\":\"forbidden\"}'" | tr -d ' ')" "$ACTF|failed|escalated"

fire f2 >/dev/null; IDD=$(idof f2); db "UPDATE incidents SET status='analyzed' WHERE id=$IDD;" >/dev/null
setpol dry_run '{"enabled": true}'
db "UPDATE actions SET requested_at = now() - interval '3 days' WHERE namespace='$NS';" >/dev/null
ACTD=$(run action-request.sql 'bigint, text, text, text' "$IDD, 'restart', '{}', 'policy'" | cut -d'|' -f1)
expect "dry run: the incident goes back to analyzed, nothing to verify" "$(run action-finish.sql 'bigint, text, text' "$ACTD, 'succeeded', '{\"dry_run\":true}'" | tr -d ' ')" "$ACTD|succeeded|analyzed"
setpol dry_run '{"enabled": false}'
expect "unknown action returns no row"          "$(run action-finish.sql 'bigint, text, text' "999999999, 'succeeded', '{}'" | wc -l | trim)" "0"

section "verify-load.sql / verify-finish.sql"
row=$(run verify-load.sql 'bigint, bigint' "$IDP, $ACTP")
[[ $row == "$IDP|kube-resolve|$NS|$WL|CrashLoopBackOff|verifying|$ACTP|restart|"* && $row == *'"baseline"'* ]] && pass "verify-load returns incident, action, finish time and result" || fail "verify-load" "$row"
expect "wrong action id returns no row"         "$(run verify-load.sql 'bigint, bigint' "$IDP, 999999999" | wc -l | trim)" "0"
expect "recovered: verifying -> resolved"       "$(run verify-finish.sql 'bigint, text, text' "$IDP, 'resolved', '{\"checks\":{\"pods_ready\":true},\"elapsed_seconds\":60}'" | tr -d ' ')" "$IDP|resolved"
expect "resolved_at is set"                     "$(one "SELECT resolved_at IS NOT NULL FROM incidents WHERE id=$IDP")" "t"
expect "outcome event by 09-verify with the checks" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$IDP AND event_type='outcome' AND actor='09-verify' AND detail->>'step'='verify' AND detail->'checks'->>'pods_ready'='true'")" "1"
expect "a second verify-finish changes nothing" "$(run verify-finish.sql 'bigint, text, text' "$IDP, 'escalated', '{}'" | wc -l | trim)" "0"
expect "and the incident stays resolved"        "$(status $IDP)" "resolved"
fire v1 >/dev/null; IDV=$(idof v1); db "UPDATE incidents SET status='verifying' WHERE id=$IDV;" >/dev/null
expect "not recovered: verifying -> escalated"  "$(run verify-finish.sql 'bigint, text, text' "$IDV, 'escalated', '{\"reason\":\"deadline_exceeded\"}'" | tr -d ' ')" "$IDV|escalated"
expect "escalation does not set resolved_at"    "$(one "SELECT resolved_at IS NULL FROM incidents WHERE id=$IDV")" "t"
fire v2 >/dev/null; IDW=$(idof v2)
expect "an incident that is not verifying is not touched" "$(run verify-finish.sql 'bigint, text, text' "$IDW, 'resolved', '{}'" | wc -l | trim)" "0"

section "escalate.sql"
db "UPDATE incidents SET status='analyzed' WHERE id=$IDW;" >/dev/null
expect "analyzed -> escalated"                  "$(run escalate.sql 'bigint, text' "$IDW, 'max_attempts'" | tr -d ' ')" "$IDW|escalated"
expect "event carries the reason"               "$(one "SELECT detail->>'reason' FROM incident_events WHERE incident_id=$IDW AND to_status='escalated' ORDER BY id DESC LIMIT 1")" "max_attempts"
expect "already escalated: no row"              "$(run escalate.sql 'bigint, text' "$IDW, 'again'" | wc -l | trim)" "0"
expect "a resolved incident is not escalated"   "$(run escalate.sql 'bigint, text' "$IDP, 'x'" | wc -l | trim)" "0"

section "notify-load.sql: decision and action"
fire n1 >/dev/null; IDN=$(idof n1)
row=$(run notify-load.sql bigint "$IDN")
[[ $row == *"||0|||summary for n1" ]] && pass "no hints, decision or action: empty columns, summary still last" || fail "empty columns" "$row"
db "UPDATE incidents SET status='investigating' WHERE id=$IDN;" >/dev/null
run decision-record.sql 'bigint, text' "$IDN, '{\"decision\":\"notify_only\",\"reasons\":[{\"code\":\"cooldown\",\"detail\":\"d\"}]}'" >/dev/null
db "INSERT INTO actions (incident_id, cluster, namespace, workload, action_type, status, dry_run, skipped_reason) VALUES ($IDN,'kube-resolve','$NS','$WL','restart','skipped',false,'cooldown');" >/dev/null
row=$(run notify-load.sql bigint "$IDN")
[[ $row == *'"decision": "notify_only"'* && $row == *'"status": "skipped"'* && $row == *'"skipped_reason": "cooldown"'* && $row == *"|summary for n1" ]] && pass "returns the latest decision and action, summary last" || fail "decision and action" "$row"

section "policy seed (scripts/policy.py sql)"
db "DELETE FROM policy_config;" >/dev/null
SEED=$(python3 "$KR_ROOT/scripts/policy.py" sql "$KR_ROOT/policies/policy.yaml") || { fail "policy.py sql ran" "needs python3 and PyYAML"; SEED=""; }
if [[ -n $SEED ]]; then
  printf '%s\n' "$SEED" | kr_psql >/dev/null 2>&1
  expect "seed creates all 8 keys"              "$(one "SELECT count(*) FROM policy_config")" "8"
  expect "seed value is the file's value"       "$(one "SELECT value->'restart'->>'cooldown_minutes' FROM policy_config WHERE key='actions'")" "15"
  printf '%s\n' "$SEED" | kr_psql >/dev/null 2>&1
  expect "seeding twice keeps 8 keys"           "$(one "SELECT count(*) FROM policy_config")" "8"
  setpol actions '{"restart": {"cooldown_minutes": 999}}'
  setpol kill_switch '{"enabled": true, "reason": "operator"}'
  printf '%s\n' "$SEED" | kr_psql >/dev/null 2>&1
  expect "re-seeding restores the file's policy" "$(one "SELECT value->'restart'->>'cooldown_minutes' FROM policy_config WHERE key='actions'")" "15"
  expect "re-seeding never turns the kill switch off" "$(one "SELECT value->>'enabled' FROM policy_config WHERE key='kill_switch'")" "true"
  expect "and keeps its reason"                 "$(one "SELECT value->>'reason' FROM policy_config WHERE key='kill_switch'")" "operator"
fi

cleanup
db "DELETE FROM policy_config;" >/dev/null
summary
