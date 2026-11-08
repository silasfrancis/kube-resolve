#!/usr/bin/env bash
# Phase 3 SQL tests: orchestrator-start, diagnose-load, evidence-insert, notify-load.
# Started by tests/sql/run.sh (KR_SQL_PSQL = command that reads SQL on stdin, on the throwaway database).
# The statements run as a role with the same rights as n8n_app (SELECT, INSERT, UPDATE; no DELETE), so a missing
# privilege shows up here and not in n8n.
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"
: "${KR_SQL_PSQL:?run this through tests/sql/run.sh}"
export KR_PSQL_CMD="$KR_SQL_PSQL"

one() { db "$1" | head -1 | trim; }
db "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='kr_app_test') THEN CREATE ROLE kr_app_test NOLOGIN; END IF; END \$\$;" >/dev/null
db "GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO kr_app_test;" >/dev/null

# run <sqlfile> <PREPARE types> <EXECUTE args>  ->  rows (as n8n_app-like role)
run() {
  local f="$KR_ROOT/workflows/sql/$1" types=$2 args=$3
  { echo "SET ROLE kr_app_test;"; echo "PREPARE q($types) AS"; sed 's/;[[:space:]]*$//' "$f" | grep -v '^--'; echo ';'; echo "EXECUTE q($args);"; } \
    | kr_psql 2>&1 | grep -v -e '^SET$' -e '^PREPARE$'
}
q() { printf '%s' "${1//\'/\'\'}"; }     # escape for a SQL string literal

NS=sqltest3
fire() { # fire <fingerprint> <pods json>   (uses the real ingest query, as the app role)
  local j; j=$(cat <<JSON
{"fingerprint":"$1","severity":"warning","source":"alertmanager","cluster":"kube-resolve","namespace":"$NS","workload":"deployment/app","alert_type":"CrashLoopBackOff","group_key":null,"starts_at":"2026-10-26T10:00:00Z","summary":"summary for $1","pods":$2,"labels":{},"workload_resolved":true,"reopen_window_minutes":30}
JSON
)
  run ingest-firing.sql text "'$(q "$j")'"
}
resolve() { # resolve <fingerprint> <pods json>
  local j; j=$(cat <<JSON
{"fingerprint":"$1","severity":"warning","source":"alertmanager","cluster":"kube-resolve","namespace":"$NS","workload":"deployment/app","alert_type":"CrashLoopBackOff","group_key":null,"starts_at":"2026-10-26T10:00:00Z","summary":"s","pods":$2,"labels":{},"workload_resolved":true,"reopen_window_minutes":30}
JSON
)
  run ingest-resolved.sql text "'$(q "$j")'"
}
idof() { one "SELECT id FROM incidents WHERE fingerprint='$1' ORDER BY id DESC LIMIT 1"; }

db "DELETE FROM incidents WHERE namespace='$NS';" >/dev/null

section "orchestrator-start.sql"
fire p3a '["pod-a","pod-b"]' >/dev/null
ID=$(idof p3a)
expect "first call starts the investigation"   "$(run orchestrator-start.sql bigint "$ID" | tr -d ' ')" "$ID|new|t"
expect "status is investigating"               "$(one "SELECT status FROM incidents WHERE id=$ID")" "investigating"
expect "one state_change new -> investigating" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='state_change' AND from_status='new' AND to_status='investigating' AND actor='02-orchestrator'")" "1"
expect "second call does not start it again"   "$(run orchestrator-start.sql bigint "$ID" | tr -d ' ')" "$ID|investigating|f"
expect "and writes no second event"            "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND to_status='investigating'")" "1"
expect "unknown incident: started is false"    "$(run orchestrator-start.sql bigint 999999999 | tr -d ' ')" "999999999||f"
resolve p3a '["pod-a","pod-b"]' >/dev/null
expect "resolved incident is not restarted"    "$(run orchestrator-start.sql bigint "$ID" | tr -d ' ')" "$ID|resolved|f"
expect "and stays resolved"                    "$(one "SELECT status FROM incidents WHERE id=$ID")" "resolved"
fire p3a '["pod-a"]' >/dev/null       # recurrence inside the reopen window: status new again
expect "reopened incident (status new) starts again" "$(run orchestrator-start.sql bigint "$ID" | cut -d'|' -f3 | trim)" "t"

section "diagnose-load.sql"
fire p3b '["pod-a","pod-b"]' >/dev/null
ID=$(idof p3b)
expect "pods come from the firing alert" "$(run diagnose-load.sql bigint "$ID" | cut -d'|' -f9 | tr -d ' ')" '["pod-a","pod-b"]'
resolve p3b '["pod-a"]' >/dev/null          # a resolved alert must not replace the list of failing pods
expect "a resolved alert does not change the pods" "$(run diagnose-load.sql bigint "$ID" | cut -d'|' -f9 | tr -d ' ')" '["pod-a","pod-b"]'
fire p3b '["pod-c"]' >/dev/null             # duplicate with new pods: latest firing wins
expect "latest firing alert wins" "$(run diagnose-load.sql bigint "$ID" | cut -d'|' -f9 | tr -d ' ')" '["pod-c"]'
row=$(run diagnose-load.sql bigint "$ID")
[[ $row == "$ID|kube-resolve|$NS|deployment/app|CrashLoopBackOff|warning|"* ]] && pass "row has cluster, namespace, workload, type, severity" || fail "row shape" "$row"
expect "unknown incident returns no row" "$(run diagnose-load.sql bigint 999999999 | wc -l | trim)" "0"

section "evidence-insert.sql"
fire p3c '["pod-a"]' >/dev/null
ID=$(idof p3c)
ROWS='[{"source":"kubernetes","kind":"pod_status","payload":{"ref":"pod-a","note":"it'"'"'s a \"quoted\" value"},"redacted":true},{"source":"prometheus","kind":"metric","payload":{"ref":"restarts"},"redacted":true},{"source":"other","kind":"hints","payload":{"likely_category":"resource","hints":[{"code":"oom_killed"}]}}]'
DET='{"alert_type":"OOMKilled","partial":false,"likely_category":"resource","hint_codes":["oom_killed"],"error_count":0}'
out=$(run evidence-insert.sql "bigint, text, text" "$ID, '$(q "$ROWS")', '$(q "$DET")'" | tr -d ' ')
[[ $out =~ ^\[[0-9]+,[0-9]+,[0-9]+\]$ ]] && pass "returns three evidence ids" || fail "returns three evidence ids" "$out"
expect "three evidence rows stored"          "$(one "SELECT count(*) FROM evidence WHERE incident_id=$ID")" "3"
expect "quotes survive the round trip"       "$(one "SELECT payload->>'note' FROM evidence WHERE incident_id=$ID AND kind='pod_status'")" 'it'"'"'s a "quoted" value'
expect "redacted defaults to true"           "$(one "SELECT redacted FROM evidence WHERE incident_id=$ID AND kind='hints'")" "t"
expect "one outcome event for the diagnose step" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='outcome' AND detail->>'step'='diagnose' AND actor='03-diagnose'")" "1"
expect "event lists the evidence kinds in order" "$(one "SELECT detail->'kinds' FROM incident_events WHERE incident_id=$ID AND event_type='outcome'")" '["pod_status", "metric", "hints"]'
expect "event carries the merged detail"     "$(one "SELECT detail->>'likely_category' || '/' || (detail->>'partial')  FROM incident_events WHERE incident_id=$ID AND event_type='outcome'")" "resource/false"
expect "event evidence_ids match the table"  "$(one "SELECT (SELECT jsonb_agg(id ORDER BY id) FROM evidence WHERE incident_id=$ID) = (SELECT detail->'evidence_ids' FROM incident_events WHERE incident_id=$ID AND event_type='outcome')")" "t"

out=$(run evidence-insert.sql "bigint, text, text" "$ID, '[]', '{}'" | tr -d ' ')
expect "empty list returns []"               "$out" "[]"
expect "and writes no event"                 "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='outcome'")" "1"

BAD='[{"source":"kubernetes","kind":"ok_row","payload":{}},{"source":"not-a-source","kind":"bad_row","payload":{}}]'
run evidence-insert.sql "bigint, text, text" "$ID, '$(q "$BAD")', '{}'" >/dev/null 2>&1
expect "a bad row stores nothing (atomic)"   "$(one "SELECT count(*) FROM evidence WHERE incident_id=$ID AND kind IN ('ok_row','bad_row')")" "0"
out=$(run evidence-insert.sql "bigint, text, text" "999999999, '$(q "$ROWS")', '{}'" 2>&1)
[[ $out == *violates* || $out == *ERROR* ]] && pass "unknown incident is rejected by the foreign key" || fail "unknown incident is rejected" "$out"

section "notify-load.sql"
row=$(run notify-load.sql bigint "$ID")
[[ $row == *'oom_killed'*"|3|||||summary for p3c" ]] && pass "returns the newest hints payload and the evidence count" || fail "hints payload and count" "$row"
fire p3d '["pod-a"]' >/dev/null
ID2=$(idof p3d)
row=$(run notify-load.sql bigint "$ID2")
[[ $row == *"||0|||||summary for p3d" ]] && pass "no evidence: hints empty, count 0" || fail "no evidence" "$row"
NEWER='[{"source":"other","kind":"hints","payload":{"likely_category":"config","hints":[{"code":"newer_hint"}]}}]'
run evidence-insert.sql "bigint, text, text" "$ID, '$(q "$NEWER")', '{}'" >/dev/null
row=$(run notify-load.sql bigint "$ID")
[[ $row == *newer_hint* && $row != *oom_killed* ]] && pass "newest hints row wins" || fail "newest hints row wins" "$row"

db "DELETE FROM incidents WHERE namespace='$NS';" >/dev/null
summary
