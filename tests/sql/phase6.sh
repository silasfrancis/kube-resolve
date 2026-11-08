#!/usr/bin/env bash
# Phase 6 SQL tests: ai-context (evidence of the newest diagnose run, call counters, newest valid analysis), ai-analysis-insert,
# and the AI column that policy-context and notify-load now return.
# Started by tests/sql/run.sh on a throwaway database. Statements run as a role with n8n_app's rights
# (SELECT, INSERT, UPDATE; no DELETE).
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

NS=sqltest6
WL=deployment/app6
fire() {  # fire <fingerprint>   (real ingest query)
  local j; j=$(cat <<JSON
{"fingerprint":"$1","severity":"warning","source":"alertmanager","cluster":"kube-resolve","namespace":"$NS","workload":"$WL","alert_type":"CrashLoopBackOff","group_key":null,"starts_at":"2026-11-07T10:00:00Z","summary":"summary for $1","pods":["pod-a"],"labels":{},"workload_resolved":true,"reopen_window_minutes":30}
JSON
)
  run ingest-firing.sql text "'$(q "$j")'"
}
idof() { one "SELECT id FROM incidents WHERE fingerprint='$1' ORDER BY id DESC LIMIT 1"; }
cleanup() { db "DELETE FROM incidents WHERE namespace='$NS';" >/dev/null; db "DELETE FROM ai_analyses WHERE prompt_version LIKE 'sqltest%';" >/dev/null; }
ctx() { run ai-context.sql bigint "$1"; }
evrows() {   # evrows <count>: n pod_status rows, then a hints row
  python3 -c "
import json,sys
n=int(sys.argv[1])
rows=[{'source':'kubernetes','kind':'pod_status','payload':{'ref':'p%d'%i}} for i in range(n)]
rows.append({'source':'other','kind':'hints','payload':{'likely_category':'app_error','hints':[]}})
print(json.dumps(rows))" "$1"
}
add_evidence() { run evidence-insert.sql "bigint, text, text" "$1, '$(q "$(evrows "$2")")', '{}'"; }
save() {   # save <json row>
  run ai-analysis-insert.sql text "'$(q "$1")'"
}
rowjson() {  # rowjson <incident> <status> <output json or null> [errors json or null] [version]
  printf '{"incident_id":%s,"prompt_version":"%s","model":"gemini-test","evidence_ids":[1,2],"output":%s,"validation_status":"%s","validation_errors":%s,"latency_ms":850}' \
    "$1" "${5:-sqltest-v1}" "$3" "$2" "${4:-null}"
}
GOOD='{"diagnosis":"d","category":"config","confidence":"high","evidence_refs":["ev_1"],"proposed_action":"none","params":{},"reasoning_summary":"r"}'

cleanup

section "ai-context.sql"
expect "an unknown incident returns no row"          "$(ctx 999999999 | wc -l | trim)" "0"
fire a1 >/dev/null; A1=$(idof a1)
row=$(ctx "$A1")
[[ $row == *"|[]|"* ]] && pass "no evidence: the evidence column is []" || fail "no evidence column" "$row"
[[ $row == *"|CrashLoopBackOff|warning|"* ]] && pass "the incident fields come first" || fail "incident fields" "$row"
ids=$(add_evidence "$A1" 3 | head -1)
[[ $ids =~ ^\[[0-9]+,\ [0-9]+,\ [0-9]+,\ [0-9]+\]$ ]] && pass "evidence-insert gave four ids (3 pods and the hints)" || fail "evidence ids" "$ids"
row=$(ctx "$A1")
n=$(echo "$row" | grep -o '"kind": "[a-z_]*"' | wc -l | trim)
expect "the context lists all four evidence rows"    "$n" "4"
[[ $row == *'"kind": "hints"'* ]] && pass "the hints row is included" || fail "hints row" "$row"

# a second diagnose run (a reopened incident): only the newest run's evidence is offered to the model
add_evidence "$A1" 1 >/dev/null
row=$(ctx "$A1")
expect "only the newest diagnose run is used"        "$(echo "$row" | grep -o '"kind": "[a-z_]*"' | wc -l | trim)" "2"

# the 60-row cap
fire a2 >/dev/null; A2=$(idof a2)
add_evidence "$A2" 69 >/dev/null
expect "at most 60 evidence rows"                    "$(ctx "$A2" | grep -o '"kind": "[a-z_]*"' | wc -l | trim)" "60"

section "ai-context.sql: counters and the newest valid analysis"
fire a3 >/dev/null; A3=$(idof a3)
add_evidence "$A3" 1 >/dev/null
last() { ctx "$A3"; }
read_counts() { last | awk -F'|' '{ n=NF; print $(n-2) "|" $(n-1) }'; }
expect "no analyses yet: 0 calls"                    "$(read_counts)" "0|0"
db "INSERT INTO ai_analyses (incident_id, prompt_version, model, validation_status) VALUES ($A3, 'sqltest-v1', 'm', 'unavailable');" >/dev/null
expect "a call just made counts in both windows"     "$(read_counts)" "1|1"
db "INSERT INTO ai_analyses (incident_id, prompt_version, model, validation_status, validation_errors) VALUES ($A3, 'sqltest-v1', 'm', 'unavailable', '{\"reason\":\"rate_limited_local\"}');" >/dev/null
expect "a call refused by our own limit is not counted" "$(read_counts)" "1|1"
db "INSERT INTO ai_analyses (incident_id, prompt_version, model, validation_status, created_at) VALUES ($A3, 'sqltest-v1', 'm', 'invalid', now() - interval '2 hours');" >/dev/null
expect "a call two hours ago counts for the day only" "$(read_counts)" "1|2"
db "INSERT INTO ai_analyses (incident_id, prompt_version, model, validation_status, created_at) VALUES ($A3, 'sqltest-v1', 'm', 'valid', now() - interval '2 days');" >/dev/null
expect "a call two days ago counts nowhere"          "$(read_counts)" "1|2"
expect "the newest valid analysis is returned (last column)" "$(last | grep -c '"evidence_ids": \[\]')" "1"
db "INSERT INTO ai_analyses (incident_id, prompt_version, model, validation_status, evidence_ids) VALUES ($A3, 'sqltest-v1', 'm', 'valid', '{7,8}');" >/dev/null
[[ $(last) == *'"evidence_ids": [7, 8]'* ]] && pass "a newer valid analysis replaces it" || fail "newer valid analysis" "$(last)"
db "INSERT INTO ai_analyses (incident_id, prompt_version, model, validation_status, evidence_ids) VALUES ($A3, 'sqltest-v1', 'm', 'invalid', '{9}');" >/dev/null
[[ $(last) == *'"evidence_ids": [7, 8]'* ]] && pass "an invalid analysis is never offered as the last valid one" || fail "invalid ignored" "$(last)"

section "ai-analysis-insert.sql"
fire b1 >/dev/null; B1=$(idof b1)
out=$(save "$(rowjson "$B1" valid "$GOOD")")
[[ $out =~ ^[0-9]+\|valid\|config\|high\|none\|$ ]] && pass "a valid analysis is stored and summarised" || fail "valid insert" "$out"
expect "evidence ids are stored as numbers"          "$(one "SELECT evidence_ids::text FROM ai_analyses WHERE incident_id=$B1")" "{1,2}"
expect "the output is stored as JSON"                "$(one "SELECT output->>'category' FROM ai_analyses WHERE incident_id=$B1")" "config"
expect "the latency is stored"                       "$(one "SELECT latency_ms FROM ai_analyses WHERE incident_id=$B1")" "850"
expect "one timeline event by the AI actor"          "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$B1 AND actor_type='ai' AND event_type='outcome' AND detail->>'step'='ai-analyze'")" "1"
expect "the event names the status and the action"   "$(one "SELECT detail->>'status' || '/' || (detail->>'proposed_action') FROM incident_events WHERE incident_id=$B1 AND actor_type='ai'")" "valid/none"

out=$(save "$(rowjson "$B1" unavailable null '{"reason":"rate_limited","message":"429 quota"}')")
[[ $out =~ ^[0-9]+\|unavailable\|\|\|\|rate_limited$ ]] && pass "an unavailable analysis returns its reason" || fail "unavailable insert" "$out"
expect "its output is SQL NULL, not a JSON null"     "$(one "SELECT count(*) FROM ai_analyses WHERE incident_id=$B1 AND validation_status='unavailable' AND output IS NULL")" "1"
expect "its error details are kept"                  "$(one "SELECT validation_errors->>'message' FROM ai_analyses WHERE incident_id=$B1 AND validation_status='unavailable'")" "429 quota"

out=$(save "$(rowjson "$B1" invalid "$GOOD" '[{"code":"unknown_evidence_ref","field":"evidence_refs","detail":"x"}]')")
[[ $out =~ ^[0-9]+\|invalid\|config\|high\|none\|$ ]] && pass "an invalid analysis keeps its output for the audit" || fail "invalid insert" "$out"
expect "invalid: no reason in the summary (errors are a list)" "$(one "SELECT validation_errors->0->>'code' FROM ai_analyses WHERE incident_id=$B1 AND validation_status='invalid'")" "unknown_evidence_ref"

out=$(save "$(rowjson "$B1" bogus "$GOOD")")
[[ $out == *violates* || $out == *ERROR* ]] && pass "an unknown status is refused by the table" || fail "bad status" "$out"
out=$(save "$(rowjson 999999999 valid "$GOOD")")
expect "an unknown incident stores nothing"          "$(echo "$out" | grep -c '[a-z]')" "0"
expect "and writes no timeline event for it"         "$(one "SELECT count(*) FROM incident_events WHERE incident_id=999999999")" "0"
expect "three analyses were stored for the real incident" "$(one "SELECT count(*) FROM ai_analyses WHERE incident_id=$B1")" "3"

section "policy-context.sql and notify-load.sql carry the newest analysis"
fire c1 >/dev/null; C1=$(idof c1)
row=$(run policy-context.sql bigint "$C1")
[[ $row == *"|" ]] && pass "policy-context: no analysis, the last column is empty" || fail "policy-context empty" "$row"
db "UPDATE incidents SET status='analyzed' WHERE id=$C1;" >/dev/null
save "$(rowjson "$C1" valid "$GOOD" null sqltest-v1)" >/dev/null
row=$(run policy-context.sql bigint "$C1")
[[ $row == *'"status": "valid"'* && $row == *'"category": "config"'* && $row == *'"prompt_version": "sqltest-v1"'* ]] && pass "policy-context returns the analysis (status, output, version)" || fail "policy-context ai" "$row"
save "$(rowjson "$C1" unavailable null '{"reason":"timeout","message":"t"}' sqltest-v2)" >/dev/null
row=$(run policy-context.sql bigint "$C1")
[[ $row == *'"status": "unavailable"'* && $row == *'"reason": "timeout"'* && $row != *'"category": "config"'* ]] && pass "policy-context: the NEWEST analysis wins, even an unavailable one" || fail "policy-context newest" "$row"
row=$(run notify-load.sql bigint "$C1")
[[ $row == *'"status": "unavailable"'* && $row == *'"reason": "timeout"'* && $row == *"|summary for c1" ]] && pass "notify-load: the AI column is there and summary is still last" || fail "notify-load ai" "$row"

cleanup
summary
