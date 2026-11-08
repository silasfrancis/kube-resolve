#!/usr/bin/env bash
# Phase 5: Slack approvals (07 approval-callback, 14 slack-verify), the escalation timer (11) and /investigate (15).
# Needs n8n + Postgres with workflows 01, 02, 03, 05, 06, 07, 08, 09, 11, 13, 14 and 15 ACTIVE, and the real Slack signing
# secret in compose/secrets/slack_signing_secret (a test copy; the tests sign their requests with it, the way Slack does,
# so it must equal the value in the Crypto credential of workflow 14).
# Does NOT need the kr-test pods and NEVER changes the cluster: dry-run is forced on and the allowlist only names the fake
# workload kr-test-app. The policy is saved first and put back at the end (also when the script is interrupted).
# The Slack messages are real (06 notify posts to your channel); the clicks are posted to n8n directly.
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"
source "$KR_ROOT/tests/lib/n8n.sh"

require_n8n || exit 2
require_slack_secret || exit 2

NS="$TEST_NS"
WL="deployment/kr-test-app"
APPROVER=U0KRTEST01
STRANGER=U0KRTEST99

SAVED=$(db "SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM policy_config WHERE app='kube-resolve'" | head -1)
restore_policy() {
  db "DELETE FROM policy_config WHERE app='kube-resolve';" >/dev/null
  printf '%s' "$SAVED" | python3 -c "
import json,sys
for k,v in json.load(sys.stdin).items():
    print(\"INSERT INTO policy_config (app, key, value) VALUES ('kube-resolve', '%s', '%s'::jsonb);\" % (k.replace(\"'\",\"''\"), json.dumps(v).replace(\"'\",\"''\")))" | kr_psql >/dev/null
  reset_test_data
  rm -f "$SLACK_BODY_FILE"
}
trap restore_policy EXIT

setpol() { db "INSERT INTO policy_config (app, key, value) VALUES ('kube-resolve', '$1', '$2'::jsonb) ON CONFLICT (app, key) DO UPDATE SET value = EXCLUDED.value;" >/dev/null; }
test_policy() {
  setpol kill_switch '{"enabled": false, "reason": ""}'
  setpol dry_run '{"enabled": true}'
  setpol allowed_workloads "[{\"cluster\": \"kube-resolve\", \"namespace\": \"$NS\", \"workloads\": [\"$WL\"]}]"
  setpol actions '{"restart": {"enabled": true, "mode": "approval", "cooldown_minutes": 15, "max_attempts": 2, "blocked_categories": ["config", "deployment", "resource", "storage", "scheduling"]}}'
  setpol alert_actions '{"CrashLoopBackOff": "restart", "OOMKilled": "none", "DeploymentUnavailable": "none"}'
  setpol verify '{"deadline_minutes": 5, "poll_seconds": 30}'
  setpol approvals "{\"expiry_minutes\": 30, \"approvers\": [\"$APPROVER\"]}"
  setpol escalation '{"stale_minutes": 20}'
  setpol never_automate '[]'
  setpol ai '{"enabled": false}'
}
INC="SELECT id FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1"
STATUS="SELECT status FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1"
AP="SELECT id FROM approvals WHERE incident_id=($INC) ORDER BY id DESC LIMIT 1"
APSTATUS="SELECT status FROM approvals WHERE incident_id=($INC) ORDER BY id DESC LIMIT 1"
ACTIONS="SELECT count(*) FROM actions WHERE namespace='$NS'"
DECISIONS="SELECT count(*) FROM incident_events WHERE incident_id=($INC) AND event_type='decision' AND actor_type='human'"

# start <name>: a fresh incident that waits for approval
start_waiting() {
  reset_test_data; test_policy
  post_alert crashloop-firing.json >/dev/null
  poll "$STATUS" awaiting_approval 150
}
click() {   # click <approve|reject> <user> [approval id] [incident id]
  local a=${3:-$(db "$AP" | trim)} i=${4:-$(db "$INC" | trim)}
  post_slack slack-approval "$(click_body "$1" "$a" "$i" "$2")"
}

section "Phase 5: the signature check"
reset_test_data; test_policy
BODY=$(click_body approve 1 1 "$APPROVER")
expect "a request with a wrong signature is refused (401)"  "$(post_slack slack-approval "$BODY" "$(date +%s)" "v0=$(printf '0%.0s' {1..64})")" "401"
expect "a request with no signature headers is refused (401)" "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 -X POST "$N8N_URL/$N8N_WEBHOOK_BASE/slack-approval" --data-binary "$BODY")" "401"
OLD=$(( $(date +%s) - 600 ))
expect "a correctly signed but 10 minutes old request is refused (401)" "$(post_slack slack-approval "$BODY" "$OLD" "$(slack_signature "$OLD" "$BODY")")" "401"
expect "a body changed after signing is refused (401)"      "$(post_slack slack-approval "${BODY}x" "$(date +%s)" "$(slack_signature "$(date +%s)" "$BODY")")" "401"
expect "the same for /investigate (401)"                    "$(post_slack slack-investigate "$(command_body "$APPROVER" "$NS/kr-test-app")" "$(date +%s)" "v0=$(printf '0%.0s' {1..64})")" "401"
expect "nothing was created"                                "$(db "SELECT count(*) FROM incidents WHERE namespace='$NS'" | trim)" "0"

section "Phase 5: approve (dry run)"
start_waiting
check "the incident waits for approval"                      "$STATUS" "awaiting_approval" 5
expect "one pending approval for restart"                    "$(db "SELECT status || '/' || proposed_action FROM approvals WHERE incident_id=($INC)" | trim)" "pending/restart"
check "the Slack message carries the approval id"            "SELECT slack_message_ts IS NOT NULL FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1" "t" 10
expect "someone who is not an approver gets 200"             "$(click approve "$STRANGER")" "200"
check "and the approval is still pending"                    "$APSTATUS" "pending" 10
expect "the refused attempt is in the timeline"              "$(db "SELECT count(*) FROM incident_events WHERE incident_id=($INC) AND actor='$STRANGER' AND detail->>'refused_reason'='not_authorized'" | trim)" "1"
expect "no action was taken"                                 "$(db "$ACTIONS" | trim)" "0"
TS=$(date +%s); GOOD=$(click_body approve "$(db "$AP" | trim)" "$(db "$INC" | trim)" "$APPROVER")
expect "a signed body that is not a button click gets 200"   "$(post_slack slack-approval "foo=bar")" "200"
expect "an approver clicks Approve"                          "$(post_slack slack-approval "$GOOD" "$TS" "$(slack_signature "$TS" "$GOOD")")" "200"
check "the approval is approved by that user"                "SELECT status || '/' || decided_by FROM approvals WHERE incident_id=($INC) ORDER BY id DESC LIMIT 1" "approved/$APPROVER" 30
check "the restart ran as a dry run"                         "SELECT status || '/' || dry_run || '/' || requested_by FROM actions WHERE namespace='$NS' ORDER BY id DESC LIMIT 1" "succeeded/true/$APPROVER" 60
check "the action names the approval"                        "SELECT approval_id = ($AP) FROM actions WHERE namespace='$NS' ORDER BY id DESC LIMIT 1" "t" 10
check "a dry run returns the incident to analyzed"           "$STATUS" "analyzed" 30
expect "the same signed request replayed changes nothing"    "$(post_slack slack-approval "$GOOD" "$TS" "$(slack_signature "$TS" "$GOOD")")" "200"
sleep 3
expect "still exactly one action"                            "$(db "$ACTIONS" | trim)" "1"
expect "the replay is in the timeline as refused"            "$(db "SELECT count(*) FROM incident_events WHERE incident_id=($INC) AND detail->>'refused_reason'='already_decided'" | trim)" "1"

section "Phase 5: reject"
start_waiting
expect "an approver clicks Reject"                           "$(click reject "$APPROVER")" "200"
check "the approval is rejected"                             "$APSTATUS" "rejected" 30
check "the incident goes back to analyzed"                   "$STATUS" "analyzed" 30
expect "no action was taken"                                 "$(db "$ACTIONS" | trim)" "0"

section "Phase 5: an approval that expired before the click"
start_waiting
db "UPDATE approvals SET expires_at = now() - interval '1 minute' WHERE incident_id=($INC);" >/dev/null
expect "an approver clicks Approve too late"                 "$(click approve "$APPROVER")" "200"
check "the approval is expired"                              "$APSTATUS" "expired" 30
check "the incident is escalated"                            "$STATUS" "escalated" 30
expect "no action was taken"                                 "$(db "$ACTIONS" | trim)" "0"

section "Phase 5: an alert that clears while waiting"
start_waiting
expect "resolved alert is accepted"                          "$(post_alert crashloop-all-resolved.json)" "200"
check "the incident is resolved"                             "$STATUS" "resolved" 30
check "the pending approval is closed"                       "$APSTATUS" "expired" 30
expect "a click afterwards is refused, not acted on"         "$(click approve "$APPROVER")" "200"
sleep 3
expect "no action was taken"                                 "$(db "$ACTIONS" | trim)" "0"

section "Phase 5: 11 escalation timer"
start_waiting
db "UPDATE approvals SET expires_at = now() - interval '1 minute' WHERE incident_id=($INC);" >/dev/null
check "the timer expires the approval within its schedule"   "$APSTATUS" "expired" 150
check "and escalates the incident"                           "$STATUS" "escalated" 30
expect "the timeline names the timer"                        "$(db "SELECT count(*) FROM incident_events WHERE incident_id=($INC) AND actor='11-escalation-timer'" | trim)" "1"
reset_test_data; test_policy
db "ALTER TABLE incidents DISABLE TRIGGER incidents_set_updated_at;" >/dev/null
db "INSERT INTO incidents (fingerprint, cluster, namespace, workload, alert_type, status, updated_at) VALUES ('kr-test-stale-fp', 'kube-resolve', '$NS', '$WL', 'CrashLoopBackOff', 'verifying', now() - interval '60 minutes');" >/dev/null
db "ALTER TABLE incidents ENABLE TRIGGER incidents_set_updated_at;" >/dev/null
check "a verifying incident stuck for an hour is escalated"  "$STATUS" "escalated" 150

section "Phase 5: /investigate"
reset_test_data; test_policy
expect "an approver starts an investigation"                 "$(post_slack slack-investigate "$(command_body "$APPROVER" "$NS/kr-test-app")")" "200"
expect "the reply is private and says what happens"          "$(grep -c 'ephemeral' "$SLACK_BODY_FILE")" "1"
check  "an incident was created from Slack"                  "SELECT source || '/' || workload || '/' || alert_type FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1" "slack/$WL/DeploymentUnavailable" 30
check  "it is investigated and decided (no automatic action for this type)" "$STATUS" "analyzed" 150
check  "the diagnose step stored evidence"                   "SELECT count(*) > 0 FROM evidence WHERE incident_id=($INC)" "t" 30
expect "asking again does not create a second incident"      "$(post_slack slack-investigate "$(command_body "$APPROVER" "$NS/kr-test-app")")" "200"
sleep 3
expect "still one incident"                                  "$(db "SELECT count(*) FROM incidents WHERE namespace='$NS'" | trim)" "1"
expect "someone who is not an approver is told no"           "$(post_slack slack-investigate "$(command_body "$STRANGER" "$NS/other-app")")" "200"
expect "and gets a private answer"                           "$(grep -c 'approver' "$SLACK_BODY_FILE")" "1"
expect "bad usage gets the usage text"                       "$(post_slack slack-investigate "$(command_body "$APPROVER" 'not a target')")" "200"
expect "and it names the command"                            "$(grep -c 'investigate' "$SLACK_BODY_FILE")" "1"
sleep 2
expect "neither of them created an incident"                 "$(db "SELECT count(*) FROM incidents WHERE namespace='$NS'" | trim)" "1"

summary
