#!/usr/bin/env bash
# Phase 5 SQL tests: approval-request, approval-decide (including the race), the approved path of action-request,
# action-finish for an approved dry run, approval-sweep, stale-escalate, slack-user-allowed, notify-load (approval) and
# ingest-resolved for an incident in 'analyzed'.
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

NS=sqltest5
WL=deployment/app5
APPROVER=U0APPROVER1
OTHER=U0APPROVER2
STRANGER=U0STRANGER9
fire() {  # fire <fingerprint>   (real ingest query)
  local j; j=$(cat <<JSON
{"fingerprint":"$1","severity":"warning","source":"alertmanager","cluster":"kube-resolve","namespace":"$NS","workload":"$WL","alert_type":"CrashLoopBackOff","group_key":null,"starts_at":"2026-11-03T10:00:00Z","summary":"summary for $1","pods":["pod-a"],"labels":{},"workload_resolved":true,"reopen_window_minutes":30}
JSON
)
  run ingest-firing.sql text "'$(q "$j")'"
}
resolve_alert() {  # resolve_alert <fingerprint>
  run ingest-resolved.sql text "'{\"fingerprint\":\"$1\",\"status\":\"resolved\",\"pods\":[\"pod-a\"]}'"
}
idof()   { one "SELECT id FROM incidents WHERE fingerprint='$1' ORDER BY id DESC LIMIT 1"; }
status() { one "SELECT status FROM incidents WHERE id=$1"; }
setpol() { db "INSERT INTO policy_config (app, key, value) VALUES ('kube-resolve', '$1', '$2'::jsonb) ON CONFLICT (app, key) DO UPDATE SET value = EXCLUDED.value;" >/dev/null; }
policy_default() {
  setpol kill_switch '{"enabled": false, "reason": ""}'
  setpol dry_run '{"enabled": false}'
  setpol actions '{"restart": {"enabled": true, "mode": "approval", "cooldown_minutes": 15, "max_attempts": 2, "blocked_categories": []}}'
  setpol allowed_workloads "[{\"cluster\": \"kube-resolve\", \"namespace\": \"$NS\", \"workloads\": [\"$WL\"]}]"
  setpol approvals "{\"expiry_minutes\": 30, \"approvers\": [\"$APPROVER\", \"$OTHER\"]}"
  setpol escalation '{"stale_minutes": 20}'
}
cleanup() { db "DELETE FROM incidents WHERE namespace='$NS';" >/dev/null; }
uncool()  { db "UPDATE actions SET requested_at = now() - interval '3 hours' WHERE namespace='$NS';" >/dev/null; }   # clear cooldowns
new_incident() {   # new_incident <fingerprint> [status]  -> prints the id, incident left in 'analyzed' by default
  fire "$1" >/dev/null; local id; id=$(idof "$1")
  db "UPDATE incidents SET status='${2:-analyzed}' WHERE id=$id;" >/dev/null
  echo "$id"
}
req()  { run approval-request.sql 'bigint, text, text' "$1, 'restart', '{}'"; }          # req <incident id>
dec()  { run approval-decide.sql 'bigint, bigint, text, text' "$1, $2, '$3', '$4'"; }     # dec <approval id> <incident id> <user> <approve|reject>
act()  { run action-request.sql 'bigint, text, text, text, text' "$1, '${3:-restart}', '{}', '$APPROVER', '$2'"; }   # act <incident id> <approval id or ''> [action]
apid() { one "SELECT id FROM approvals WHERE incident_id=$1 ORDER BY id DESC LIMIT 1"; }
apst() { one "SELECT status FROM approvals WHERE id=$1"; }

cleanup
db "DELETE FROM policy_config;" >/dev/null
policy_default

# ---------------------------------------------------------------------------------------------------------------------
section "approval-request.sql"
ID=$(new_incident r1)
out=$(req "$ID")
AP=$(echo "$out" | cut -d'|' -f1)
[[ $out =~ ^[0-9]+\|requested\|\| ]] && pass "an analyzed incident gets an approval" || fail "request" "$out"
expect "incident is awaiting_approval"           "$(status "$ID")" "awaiting_approval"
expect "one pending approval with the action and params" "$(one "SELECT status || '/' || proposed_action || '/' || params::text FROM approvals WHERE id=$AP")" "pending/restart/{}"
expect "expiry is 30 minutes after the request"  "$(one "SELECT (expires_at - requested_at) = interval '30 minutes' FROM approvals WHERE id=$AP")" "t"
expect "state change event analyzed -> awaiting_approval" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='state_change' AND from_status='analyzed' AND to_status='awaiting_approval' AND (detail->>'approval_id')::bigint=$AP")" "1"
out=$(req "$ID")
[[ $out =~ ^\|skipped\|incident_not_open\| ]] && pass "second request: skipped (incident_not_open)" || fail "second request" "$out"
expect "and there is still one approval"         "$(one "SELECT count(*) FROM approvals WHERE incident_id=$ID")" "1"
expect "the skip is logged as an outcome event"  "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='outcome' AND detail->>'approval'='not_requested'")" "1"

ID=$(new_incident r2 investigating); out=$(req "$ID")
[[ $out =~ ^\|skipped\|incident_not_open\| ]] && pass "an investigating incident is not asked yet" || fail "investigating" "$out"
ID=$(new_incident r3); setpol kill_switch '{"enabled": true, "reason": "test"}'; out=$(req "$ID"); setpol kill_switch '{"enabled": false, "reason": ""}'
[[ $out =~ ^\|skipped\|kill_switch\| ]] && pass "kill switch: no approval" || fail "kill switch" "$out"
expect "kill switch leaves the incident analyzed" "$(status "$ID")" "analyzed"
setpol actions '{"restart": {"enabled": true, "mode": "auto", "cooldown_minutes": 15, "max_attempts": 2, "blocked_categories": []}}'
out=$(req "$ID"); [[ $out =~ ^\|skipped\|mode_not_approval\| ]] && pass "an action in mode auto is not approval-gated" || fail "mode" "$out"
setpol actions '{"restart": {"enabled": false, "mode": "approval", "cooldown_minutes": 15, "max_attempts": 2, "blocked_categories": []}}'
out=$(req "$ID"); [[ $out =~ ^\|skipped\|action_disabled\| ]] && pass "a disabled action: skipped" || fail "disabled" "$out"
policy_default
setpol approvals '{"expiry_minutes": 30, "approvers": []}'
out=$(req "$ID"); [[ $out =~ ^\|skipped\|no_approvers\| ]] && pass "no approvers configured: skipped" || fail "no approvers" "$out"
expect "and the incident is still analyzed"      "$(status "$ID")" "analyzed"
setpol approvals "{\"expiry_minutes\": 5, \"approvers\": [\"$APPROVER\"]}"
out=$(req "$ID"); AP5=$(echo "$out" | cut -d'|' -f1)
expect "the expiry follows the policy (5 minutes)" "$(one "SELECT (expires_at - requested_at) = interval '5 minutes' FROM approvals WHERE id=$AP5")" "t"
policy_default
ID=$(new_incident r4)
for n in 1 2 3 4 5 6 7 8; do ( req "$ID" >/dev/null ) & done; wait
expect "8 parallel requests: one approval"       "$(one "SELECT count(*) FROM approvals WHERE incident_id=$ID")" "1"
expect "incident is awaiting_approval"           "$(status "$ID")" "awaiting_approval"
out=$(run approval-request.sql 'bigint, text, text' "999999999, 'restart', '{}'")
expect "unknown incident returns no row"         "$(echo "$out" | grep -c .)" "0"

# ---------------------------------------------------------------------------------------------------------------------
section "approval-decide.sql"
ID=$(new_incident d1); AP=$(req "$ID" | cut -d'|' -f1)
out=$(dec "$AP" "$ID" "$APPROVER" approve)
[[ $out =~ ^$AP\|approved\|\|$ID\|restart\|\{\}\|$NS\|$WL$ ]] && pass "an approver approves" || fail "approve" "$out"
expect "approval is approved, who and when stored" "$(one "SELECT status || '/' || decided_by || '/' || (decided_at IS NOT NULL) FROM approvals WHERE id=$AP")" "approved/$APPROVER/true"
expect "incident stays awaiting_approval until 08 acts" "$(status "$ID")" "awaiting_approval"
expect "timeline: a decision by the human"       "$(one "SELECT actor_type || '/' || actor || '/' || (detail->>'result') FROM incident_events WHERE incident_id=$ID AND event_type='decision' ORDER BY id DESC LIMIT 1")" "human/$APPROVER/approved"
out=$(dec "$AP" "$ID" "$OTHER" approve)
[[ $out =~ ^$AP\|refused\|already_decided\| ]] && pass "a second click is refused (already_decided)" || fail "double click" "$out"
expect "the first decision stands"               "$(one "SELECT decided_by FROM approvals WHERE id=$AP")" "$APPROVER"
out=$(dec "$AP" "$ID" "$OTHER" reject)
[[ $out =~ ^$AP\|refused\|already_decided\| ]] && pass "reject after approve is refused too" || fail "reject after approve" "$out"
expect "and it is still approved"                "$(apst "$AP")" "approved"

ID=$(new_incident d2); AP=$(req "$ID" | cut -d'|' -f1)
out=$(dec "$AP" "$ID" "$OTHER" reject)
[[ $out =~ ^$AP\|rejected\|\| ]] && pass "an approver rejects" || fail "reject" "$out"
expect "approval is rejected"                    "$(apst "$AP")" "rejected"
expect "incident goes back to analyzed"          "$(status "$ID")" "analyzed"
expect "timeline: awaiting_approval -> analyzed by the human" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='decision' AND actor='$OTHER' AND from_status='awaiting_approval' AND to_status='analyzed'")" "1"

ID=$(new_incident d3); AP=$(req "$ID" | cut -d'|' -f1)
out=$(dec "$AP" "$ID" "$STRANGER" approve)
[[ $out =~ ^$AP\|refused\|not_authorized\| ]] && pass "someone who is not an approver is refused" || fail "unauthorized" "$out"
expect "the approval is still pending"           "$(apst "$AP")" "pending"
expect "the incident is still awaiting_approval" "$(status "$ID")" "awaiting_approval"
expect "the attempt is in the timeline, by that user" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='decision' AND actor='$STRANGER' AND detail->>'refused_reason'='not_authorized'")" "1"
out=$(dec "$AP" "$ID" "$STRANGER" reject)
[[ $out =~ ^$AP\|refused\|not_authorized\| ]] && pass "an unauthorized reject is refused as well" || fail "unauthorized reject" "$out"
out=$(dec "$AP" "$ID" "$APPROVER" maybe)
[[ $out =~ ^$AP\|refused\|bad_decision\| ]] && pass "an unknown decision is refused" || fail "bad decision" "$out"
expect "still pending"                           "$(apst "$AP")" "pending"
EV_BEFORE=$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='decision'")
out=$(dec "$AP" 999999 "$APPROVER" approve)
[[ $out =~ ^\|refused\|unknown_approval\| ]] && pass "approval id with the wrong incident id: unknown_approval" || fail "wrong incident" "$out"
expect "and nothing was recorded for it"         "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='decision'")" "$EV_BEFORE"
setpol approvals '{"expiry_minutes": 30, "approvers": []}'
out=$(dec "$AP" "$ID" "$APPROVER" approve)
[[ $out =~ ^$AP\|refused\|not_authorized\| ]] && pass "an empty approver list authorizes nobody" || fail "empty approvers" "$out"
policy_default
db "UPDATE incidents SET status='investigating' WHERE id=$ID;" >/dev/null
out=$(dec "$AP" "$ID" "$APPROVER" approve)
[[ $out =~ ^$AP\|refused\|incident_not_waiting\| ]] && pass "an incident that moved on cannot be approved" || fail "not waiting" "$out"
expect "and the approval did not change"         "$(apst "$AP")" "pending"

ID=$(new_incident d4); AP=$(req "$ID" | cut -d'|' -f1)
db "UPDATE approvals SET expires_at = now() - interval '1 minute' WHERE id=$AP;" >/dev/null
out=$(dec "$AP" "$ID" "$APPROVER" approve)
[[ $out =~ ^$AP\|refused\|expired\| ]] && pass "an approval past its expiry is refused (expired)" || fail "expired" "$out"
expect "it is marked expired"                    "$(apst "$AP")" "expired"
expect "the incident is escalated"               "$(status "$ID")" "escalated"
expect "timeline: awaiting_approval -> escalated" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='decision' AND from_status='awaiting_approval' AND to_status='escalated'")" "1"

ID=$(new_incident d5); AP=$(req "$ID" | cut -d'|' -f1)
for n in 1 2 3 4 5 6 7 8; do
  if (( n % 2 )); then ( dec "$AP" "$ID" "$APPROVER" approve >/dev/null ) & else ( dec "$AP" "$ID" "$OTHER" reject >/dev/null ) & fi
done; wait
expect "8 parallel clicks (approve and reject): exactly one decision" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='decision' AND detail->>'refused_reason' IS NULL")" "1"
expect "the other 7 are logged as refused (already_decided)" "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND detail->>'refused_reason'='already_decided'")" "7"
expect "the approval is decided once"            "$(one "SELECT (status IN ('approved','rejected')) AND decided_by IS NOT NULL FROM approvals WHERE id=$AP")" "t"

# ---------------------------------------------------------------------------------------------------------------------
section "action-request.sql: the approved path"
ID=$(new_incident a1); AP=$(req "$ID" | cut -d'|' -f1); dec "$AP" "$ID" "$APPROVER" approve >/dev/null
out=$(act "$ID" "$AP")
[[ $out =~ ^[0-9]+\|executing\|\|f\|$NS\|$WL$ ]] && pass "approved: the restart executes (real, not a dry run)" || fail "approved path" "$out"
ACT=$(echo "$out" | cut -d'|' -f1)
expect "incident is remediating"                 "$(status "$ID")" "remediating"
expect "the action row names the approval and the approver" "$(one "SELECT approval_id || '/' || requested_by FROM actions WHERE id=$ACT")" "$AP/$APPROVER"
expect "event awaiting_approval -> remediating"  "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID AND event_type='action' AND from_status='awaiting_approval' AND to_status='remediating'")" "1"
db "UPDATE incidents SET status='awaiting_approval' WHERE id=$ID;" >/dev/null
out=$(act "$ID" "$AP")
[[ $out =~ ^[0-9]+\|skipped\|approval_invalid\| ]] && pass "an approval is good for one action only (approval_invalid)" || fail "reuse" "$out"

ID=$(new_incident a2); AP=$(req "$ID" | cut -d'|' -f1)
out=$(act "$ID" "$AP"); [[ $out =~ ^[0-9]+\|skipped\|approval_invalid\| ]] && pass "a pending approval does not allow the action" || fail "pending" "$out"
expect "and the incident is still awaiting_approval" "$(status "$ID")" "awaiting_approval"
dec "$AP" "$ID" "$APPROVER" reject >/dev/null; db "UPDATE incidents SET status='awaiting_approval' WHERE id=$ID;" >/dev/null
out=$(act "$ID" "$AP"); [[ $out =~ ^[0-9]+\|skipped\|approval_invalid\| ]] && pass "a rejected approval does not allow the action" || fail "rejected" "$out"

ID=$(new_incident a3); AP=$(req "$ID" | cut -d'|' -f1); dec "$AP" "$ID" "$APPROVER" approve >/dev/null
ID2=$(new_incident a3b); db "UPDATE incidents SET status='awaiting_approval' WHERE id=$ID2;" >/dev/null
out=$(act "$ID2" "$AP"); [[ $out =~ ^[0-9]+\|skipped\|approval_invalid\| ]] && pass "an approval of another incident does not count" || fail "other incident" "$out"
out=$(act "$ID" "$AP" scale); [[ $out =~ ^[0-9]+\|skipped\|approval_invalid\| ]] && pass "an approval for restart does not allow scale" || fail "other action" "$out"
db "UPDATE incidents SET status='analyzed' WHERE id=$ID;" >/dev/null
out=$(act "$ID" "$AP"); [[ $out =~ ^[0-9]+\|skipped\|incident_not_open\| ]] && pass "an approval with an incident that is not awaiting_approval: incident_not_open" || fail "analyzed with approval" "$out"
db "UPDATE incidents SET status='awaiting_approval' WHERE id=$ID;" >/dev/null
out=$(act "$ID" ""); [[ $out =~ ^[0-9]+\|skipped\|incident_not_open\| ]] && pass "no approval id and an awaiting_approval incident: incident_not_open" || fail "no approval id" "$out"
setpol kill_switch '{"enabled": true, "reason": "test"}'
out=$(act "$ID" "$AP"); [[ $out =~ ^[0-9]+\|skipped\|kill_switch\| ]] && pass "kill switch beats an approval" || fail "kill switch" "$out"
setpol kill_switch '{"enabled": false, "reason": ""}'
expect "the incident stays awaiting_approval"    "$(status "$ID")" "awaiting_approval"
db "INSERT INTO actions (incident_id, cluster, namespace, workload, action_type, requested_by, status, started_at) VALUES ($ID, 'kube-resolve', '$NS', '$WL', 'restart', 'policy', 'succeeded', now());" >/dev/null
out=$(act "$ID" "$AP"); [[ $out =~ ^[0-9]+\|skipped\|cooldown\| ]] && pass "cooldown still applies to an approved action" || fail "cooldown" "$out"
db "DELETE FROM actions WHERE incident_id=$ID AND approval_id IS NULL;" >/dev/null 2>&1 || db "UPDATE actions SET requested_at = now() - interval '2 hours' WHERE incident_id=$ID AND approval_id IS NULL;" >/dev/null
db "UPDATE actions SET requested_at = now() - interval '2 hours' WHERE incident_id=$ID;" >/dev/null
setpol allowed_workloads "[{\"cluster\": \"kube-resolve\", \"namespace\": \"$NS\", \"workloads\": [\"deployment/other\"]}]"
out=$(act "$ID" "$AP"); [[ $out =~ ^[0-9]+\|skipped\|not_allowlisted\| ]] && pass "the allowlist still applies to an approved action" || fail "allowlist" "$out"
policy_default

uncool
setpol dry_run '{"enabled": true}'
ID=$(new_incident a4); AP=$(req "$ID" | cut -d'|' -f1); dec "$AP" "$ID" "$APPROVER" approve >/dev/null
out=$(act "$ID" "$AP")
[[ $out =~ ^[0-9]+\|executing\|\|t\|$NS\|$WL$ ]] && pass "approved dry run: executing with dry_run true" || fail "dry run" "$out"
ACT=$(echo "$out" | cut -d'|' -f1)
expect "the incident stays awaiting_approval until the dry run is finished" "$(status "$ID")" "awaiting_approval"
out=$(run action-finish.sql 'bigint, text, text' "$ACT, 'succeeded', '{\"dry_run\": true}'")
[[ $out =~ ^$ACT\|succeeded\|analyzed$ ]] && pass "finishing the dry run returns the incident to analyzed" || fail "finish dry run" "$out"
db "UPDATE incidents SET status='awaiting_approval' WHERE id=$ID;" >/dev/null
out=$(act "$ID" "$AP"); [[ $out =~ ^[0-9]+\|skipped\|approval_invalid\| ]] && pass "a dry run consumes the approval too" || fail "dry run reuse" "$out"
policy_default

uncool
ID=$(new_incident a5); AP=$(req "$ID" | cut -d'|' -f1); dec "$AP" "$ID" "$APPROVER" approve >/dev/null
for n in 1 2 3 4 5 6 7 8; do ( act "$ID" "$AP" >/dev/null ) & done; wait
expect "8 parallel approved requests: exactly one executes" "$(one "SELECT count(*) FROM actions WHERE incident_id=$ID AND status='executing'")" "1"
expect "the others are skipped"                  "$(one "SELECT count(*) FROM actions WHERE incident_id=$ID AND status='skipped'")" "7"
expect "attempt_count is 1"                      "$(one "SELECT attempt_count FROM incidents WHERE id=$ID")" "1"

# ---------------------------------------------------------------------------------------------------------------------
section "approval-sweep.sql"
ID1=$(new_incident s1); AP1=$(req "$ID1" | cut -d'|' -f1)
ID2=$(new_incident s2); AP2=$(req "$ID2" | cut -d'|' -f1)
ID3=$(new_incident s3); AP3=$(req "$ID3" | cut -d'|' -f1); dec "$AP3" "$ID3" "$APPROVER" approve >/dev/null
db "UPDATE approvals SET expires_at = now() - interval '1 minute' WHERE id IN ($AP1, $AP3);" >/dev/null
out=$(run approval-sweep.sql "" "")
expect "one row per expired pending approval"    "$(echo "$out" | grep -c .)" "1"
[[ $out =~ ^$AP1\|$ID1\|t$ ]] && pass "the expired approval and its incident are returned" || fail "sweep row" "$out"
expect "approval 1 is expired"                   "$(apst "$AP1")" "expired"
expect "its incident is escalated"               "$(status "$ID1")" "escalated"
expect "timeline: by 11-escalation-timer"       "$(one "SELECT count(*) FROM incident_events WHERE incident_id=$ID1 AND actor='11-escalation-timer' AND from_status='awaiting_approval' AND to_status='escalated'")" "1"
expect "a pending approval that is not due stays" "$(apst "$AP2")" "pending"
expect "an approval that was already decided is left alone" "$(apst "$AP3")" "approved"
expect "a second sweep finds nothing"            "$(run approval-sweep.sql "" "" | grep -c .)" "0"

# ---------------------------------------------------------------------------------------------------------------------
section "stale-escalate.sql"
db "ALTER TABLE incidents DISABLE TRIGGER incidents_set_updated_at;" >/dev/null
SI=$(new_incident t1 investigating); SR=$(new_incident t2 remediating); SV=$(new_incident t3 verifying); SN=$(new_incident t4 new)
SA=$(new_incident t5 analyzed); SW=$(new_incident t6 awaiting_approval); SF=$(new_incident t7 investigating)
db "UPDATE incidents SET updated_at = now() - interval '25 minutes' WHERE id IN ($SI, $SR, $SV, $SN, $SA, $SW);" >/dev/null
db "ALTER TABLE incidents ENABLE TRIGGER incidents_set_updated_at;" >/dev/null
out=$(run stale-escalate.sql text "'20'")
expect "four stale incidents are escalated"     "$(echo "$out" | grep -c .)" "4"
expect "investigating -> escalated"              "$(status "$SI")" "escalated"
expect "remediating -> escalated"                "$(status "$SR")" "escalated"
expect "verifying -> escalated"                  "$(status "$SV")" "escalated"
expect "new -> escalated"                        "$(status "$SN")" "escalated"
expect "analyzed is a resting state: untouched"  "$(status "$SA")" "analyzed"
expect "awaiting_approval has its own timer: untouched" "$(status "$SW")" "awaiting_approval"
expect "a fresh investigating incident is untouched" "$(status "$SF")" "investigating"
expect "the reason names the state and the time" "$(one "SELECT detail->>'reason' FROM incident_events WHERE incident_id=$SV AND actor='11-escalation-timer'")" "no progress for 20 minutes in verifying"
expect "a second run finds nothing"              "$(run stale-escalate.sql text "'20'" | grep -c .)" "0"

# ---------------------------------------------------------------------------------------------------------------------
section "slack-user-allowed.sql"
expect "a listed approver is allowed"            "$(run slack-user-allowed.sql text "'$APPROVER'")" "t"
expect "someone else is not"                     "$(run slack-user-allowed.sql text "'$STRANGER'")" "f"
setpol approvals '{"expiry_minutes": 30, "approvers": []}'
expect "an empty list allows nobody"             "$(run slack-user-allowed.sql text "'$APPROVER'")" "f"
db "DELETE FROM policy_config WHERE key='approvals';" >/dev/null
expect "no approvals policy at all allows nobody" "$(run slack-user-allowed.sql text "'$APPROVER'")" "f"
policy_default

# ---------------------------------------------------------------------------------------------------------------------
section "notify-load.sql: approval"
ID=$(new_incident n1); AP=$(req "$ID" | cut -d'|' -f1)
expect "a pending approval is returned"         "$(run notify-load.sql bigint "$ID" | awk -F'|' '{print $0}' | grep -c "\"status\": \"pending\"")" "1"
dec "$AP" "$ID" "$APPROVER" approve >/dev/null
expect "an approved one shows who decided"      "$(run notify-load.sql bigint "$ID" | grep -c "\"decided_by\": \"$APPROVER\"")" "1"
ID=$(new_incident n2)
expect "no approval: the column is empty"       "$(run notify-load.sql bigint "$ID" | grep -c '"action_type": "restart"')" "0"

# ---------------------------------------------------------------------------------------------------------------------
section "ingest-resolved.sql: an incident in analyzed"
fire res1 >/dev/null; ID=$(idof res1)
db "UPDATE incidents SET status='analyzed' WHERE id=$ID;" >/dev/null
resolve_alert res1 >/dev/null
expect "an analyzed incident is resolved when the alert clears" "$(status "$ID")" "resolved"
expect "resolved_at is set"                      "$(one "SELECT resolved_at IS NOT NULL FROM incidents WHERE id=$ID")" "t"
ID=$(new_incident res2); AP=$(req "$ID" | cut -d'|' -f1)
resolve_alert res2 >/dev/null
expect "awaiting_approval: resolved and the approval is closed" "$(status "$ID")/$(apst "$AP")" "resolved/expired"

cleanup
db "DELETE FROM policy_config;" >/dev/null
summary
