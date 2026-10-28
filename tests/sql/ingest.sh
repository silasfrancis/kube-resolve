#!/usr/bin/env bash
# SQL tests for workflows/sql/*.sql against a throwaway Postgres with the real migrations applied.
# Normally started by tests/sql/run.sh. KR_SQL_PSQL = a command that reads SQL on stdin and runs it
# on the throwaway database (set by run.sh).
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"
: "${KR_SQL_PSQL:?run this through tests/sql/run.sh}"
export KR_PSQL_CMD="$KR_SQL_PSQL"      # reuse db()/check() from common.sh

rec() { # rec <fingerprint> [pod]
  cat <<JSON
{"fingerprint":"$1","severity":"warning","source":"alertmanager","cluster":"kube-resolve","namespace":"sqltest","workload":"deployment/app","alert_type":"CrashLoopBackOff","group_key":null,"starts_at":"2026-10-24T10:00:00Z","summary":"s","pods":["${2:-p1}"],"labels":{},"workload_resolved":true,"reopen_window_minutes":30}
JSON
}
ingest() { # ingest firing|resolved '<json>'  ->  "<incident_id>|<outcome>"
  local f="$KR_ROOT/workflows/sql/ingest-$1.sql" j=${2//\'/\'\'}
  { echo "PREPARE q(text) AS"; sed 's/;[[:space:]]*$//' "$f"; echo ';'; echo "EXECUTE q('$j');"; } | kr_psql | grep -v '^PREPARE' | trim
}
one() { db "$1" | head -1 | trim; }

section "ingest-firing.sql / ingest-resolved.sql"
db "DELETE FROM incidents WHERE namespace='sqltest';" >/dev/null

expect "new alert creates an incident"       "$(ingest firing "$(rec fp1)" | cut -d'|' -f2)" "created"
expect "same alert is a duplicate"           "$(ingest firing "$(rec fp1)" | cut -d'|' -f2)" "duplicate"
expect "resolved closes it"                  "$(ingest resolved "$(rec fp1)" | cut -d'|' -f2)" "resolved"
expect "recurrence inside window reopens"    "$(ingest firing "$(rec fp1)" | cut -d'|' -f2)" "reopened"
expect "reopen_count is 1"                   "$(one "SELECT reopen_count FROM incidents WHERE fingerprint='fp1'")" "1"
ingest resolved "$(rec fp1)" >/dev/null
db "UPDATE incidents SET resolved_at = now() - interval '2 hours' WHERE fingerprint='fp1';" >/dev/null
expect "recurrence outside window is new"    "$(ingest firing "$(rec fp1)" | cut -d'|' -f2)" "created"
expect "two incidents for fp1 now"           "$(one "SELECT count(*) FROM incidents WHERE fingerprint='fp1'")" "2"

db "UPDATE incidents SET status='remediating' WHERE fingerprint='fp1' AND status <> 'resolved';" >/dev/null
expect "resolved while remediating is only logged" "$(ingest resolved "$(rec fp1)" | cut -d'|' -f2)" "alert_update"
expect "and the status is untouched"         "$(one "SELECT status FROM incidents WHERE fingerprint='fp1' AND status <> 'resolved'")" "remediating"

ingest firing "$(rec fp2)" >/dev/null
db "UPDATE incidents SET status='awaiting_approval' WHERE fingerprint='fp2';" >/dev/null
db "INSERT INTO approvals (incident_id, proposed_action, expires_at) SELECT id, 'restart', now() + interval '1 hour' FROM incidents WHERE fingerprint='fp2';" >/dev/null
expect "resolved while awaiting approval resolves" "$(ingest resolved "$(rec fp2)" | cut -d'|' -f2)" "resolved"
expect "and the pending approval is closed"  "$(one "SELECT ap.status FROM approvals ap JOIN incidents i ON i.id=ap.incident_id WHERE i.fingerprint='fp2'")" "expired"
expect "resolved with nothing open is ignored" "$(ingest resolved "$(rec fpX)" | cut -d'|' -f2)" "ignored"

for i in $(seq 1 20); do ingest firing "$(rec fp3)" >/dev/null 2>&1 & done
wait
expect "20 parallel identical alerts: one open incident" "$(one "SELECT count(*) FROM incidents WHERE fingerprint='fp3' AND status <> 'resolved'")" "1"

section "notify-load.sql / notify-store-ref.sql"
id=$(one "SELECT id FROM incidents WHERE fingerprint='fp3'")
load=$({ echo "PREPARE l(bigint) AS"; sed 's/;[[:space:]]*$//' "$KR_ROOT/workflows/sql/notify-load.sql" | grep -v '^--'; echo ';'; echo "EXECUTE l($id);"; } | kr_psql | grep -v '^PREPARE')
[[ $load == *fp3* && $load == *"|s" ]] && pass "load returns the incident with its latest summary" || fail "load returns the incident with its latest summary" "$load"
{ echo "PREPARE s(bigint, text, text, text) AS"; sed 's/;[[:space:]]*$//' "$KR_ROOT/workflows/sql/notify-store-ref.sql" | grep -v '^--'; echo ';'; echo "EXECUTE s($id, 'C123', '1700000000.000100', 'alert');"; } | kr_psql >/dev/null
expect "store-ref saves channel and timestamp" "$(one "SELECT slack_channel||'/'||slack_message_ts FROM incidents WHERE id=$id")" "C123/1700000000.000100"
expect "store-ref logs a notification event"   "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$id AND event_type='notification'")" "1"

db "DELETE FROM incidents WHERE namespace='sqltest';" >/dev/null
summary
