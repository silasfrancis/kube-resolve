#!/usr/bin/env bash
# KubeResolve demo: the whole flow through n8n and Postgres, with NO Kubernetes cluster.
# It sends Alertmanager fixtures to the real n8n webhook, then a signed /investigate request (the way Slack does), and checks the
# incident store after each step. Real Slack messages are posted to your channel by n8n, so you can watch them arrive.
# Run on the VM, from anywhere:   bash tests/demo.sh        (clean up afterwards:  bash tests/demo.sh clean)
# Needs: n8n running with the workflows published, the policy seeded with dry_run on, compose/secrets/slack_signing_secret
# holding your real Slack signing secret. See tests/README.md.
# Without a cluster the diagnose step finds nothing to read, so this shows the flow, not the quality of a diagnosis.

DEMO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "$DEMO_DIR/lib/common.sh"
# shellcheck source=lib/n8n.sh
source "$DEMO_DIR/lib/n8n.sh"

DEMO_WORKLOAD="deployment/chaos-app-demo"     # allowed by the policy (deployment/chaos-app-*), so the restart can be decided
clean_demo() {
  reset_test_data
  db "DELETE FROM incidents WHERE namespace = 'workloads' AND workload = '$DEMO_WORKLOAD';" >/dev/null
}

if [[ ${1:-} == clean ]]; then require_n8n || exit 1; clean_demo; echo "demo data removed"; exit 0; fi

require_n8n || exit 1
require_slack_secret || exit 1

section "0. Before we start"
check "policy: dry run is on (nothing is sent to a cluster)" \
  "SELECT value->>'enabled' FROM policy_config WHERE app='kube-resolve' AND key='dry_run'" true 5
if [[ $FAIL -gt 0 ]]; then echo "Set dry_run to true in policies/kube-resolve/policy.yaml and run scripts/policy-seed.sh first." >&2; exit 1; fi
if [[ ${DEMO_AI:-off} != on ]]; then ai_off; trap ai_restore EXIT; fi   # DEMO_AI=on keeps Gemini on (it spends calls)
clean_demo

section "1. A CrashLoopBackOff alert arrives (two pods of one Deployment)"
expect "n8n accepts the webhook (HTTP 200)" "$(post_alert crashloop-firing.json)" 200
check "one incident is opened for both pods" "SELECT count(*) FROM incidents WHERE namespace='kr-test'" 1 30
INC="SELECT id FROM incidents WHERE namespace='kr-test' ORDER BY id DESC LIMIT 1"

section "2. The same alert again is deduplicated"
expect "n8n accepts it (HTTP 200)" "$(post_alert crashloop-firing.json)" 200
sleep 3
check "still one incident" "SELECT count(*) FROM incidents WHERE namespace='kr-test'" 1 5

section "3. A malformed payload"
code=$(post_alert malformed-wrong-version.json)
printf '  info  n8n answered HTTP %s (Alertmanager payload version 3 is not accepted)\n' "$code"
check "no new incident was created" "SELECT count(*) FROM incidents WHERE namespace='kr-test'" 1 5

section "4. The investigation runs without a cluster"
check "the incident leaves new/investigating" \
  "SELECT CASE WHEN status IN ('new','investigating') THEN 'running' ELSE 'finished' END FROM incidents WHERE id = ($INC)" finished 120
printf '  info  status now: %s\n' "$(db "SELECT status FROM incidents WHERE id = ($INC)" | head -1)"
check "the policy recorded a decision with its reasons" \
  "SELECT count(*) > 0 FROM incident_events WHERE incident_id = ($INC) AND event_type = 'decision'" t 30
check "Slack got the alert message (its timestamp is stored)" \
  "SELECT coalesce(slack_message_ts, '') <> '' FROM incidents WHERE id = ($INC)" t 60
echo "  timeline of the incident:"
db "SELECT '    ' || event_type || ' | ' || actor || ' | ' || coalesce(from_status, '') || ' -> ' || coalesce(to_status, '') FROM incident_events WHERE incident_id = ($INC) ORDER BY id"

section "5. The alert clears"
expect "n8n accepts the resolved alert (HTTP 200)" "$(post_alert crashloop-all-resolved.json)" 200
check "the incident is resolved" "SELECT status FROM incidents WHERE id = ($INC)" resolved 30

section "6. An allowed workload: the restart is decided and recorded, but not sent (dry run)"
expect "n8n accepts the alert (HTTP 200)" "$(post_alert crashloop-allowlisted.json)" 200
check "a restart was recorded as a dry run" \
  "SELECT count(*) FROM actions WHERE namespace='workloads' AND workload='$DEMO_WORKLOAD' AND action_type='restart' AND dry_run AND status='succeeded'" 1 120
echo "  what would have been sent:"
db "SELECT '    ' || coalesce(result->>'would_patch', '(no would_patch in the result)') FROM actions WHERE namespace='workloads' AND workload='$DEMO_WORKLOAD' ORDER BY id DESC LIMIT 1"

section "7. /investigate from Slack (signed with your signing secret)"
APPROVER=$(db "SELECT coalesce(value->'approvers'->>0, '') FROM policy_config WHERE app='kube-resolve' AND key='approvals'" | head -1 | trim)
if [[ -z $APPROVER ]]; then
  echo "  skipped: the policy has no approvers, so nobody can run /investigate"
else
  expect "n8n accepts the slash command (HTTP 200)" "$(post_slack slack-investigate "$(command_body "$APPROVER" "workloads/chaos-app-demo")")" 200
  check "a manual incident was opened" \
    "SELECT count(*) > 0 FROM incidents WHERE source='slack' AND namespace='workloads' AND workload='$DEMO_WORKLOAD'" t 30
fi

section "What this showed"
echo "  Alertmanager payload -> authentication -> one incident per problem (dedup) -> investigation -> policy decision -> Slack message ->"
echo "  resolve on clear; a restart decided and recorded without touching a cluster; a signed /investigate. Not shown without a cluster:"
echo "  the evidence itself, real remediation and verification. Look at the Slack channel and run: bash tests/demo.sh clean  when done."
summary
