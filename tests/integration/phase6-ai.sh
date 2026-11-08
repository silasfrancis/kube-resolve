#!/usr/bin/env bash
# Phase 6: the AI step (workflow 04 ai-analyze) inside the real pipeline.
# Needs n8n + Postgres with workflows 01, 02, 03, 04, 05, 06, 08, 09 and 13 ACTIVE. Never touches the cluster: dry-run is forced on and
# the allowlist only names the fake workload kr-test-app. The policy is saved first and put back at the end.
#   KR_SKIP_GEMINI=1   skip the scenario that calls Gemini for real (the others never call it)
#   KR_SKIP_SLACK=1    skip checks that need a Slack message (this script has none)
# What it proves without Gemini: the AI can be switched off in policy, the local call limit stops a call and the incident still gets
# analysed by the deterministic path. With Gemini: an analysis is stored with refs that exist, and a failure of the model changes nothing.
source "$(dirname "${BASH_SOURCE[0]}")/../lib/common.sh"
source "$KR_ROOT/tests/lib/n8n.sh"

require_n8n || exit 2

NS="$TEST_NS"
WL="deployment/kr-test-app"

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
  setpol escalation '{"stale_minutes": 20}'
  setpol never_automate '[]'
}
ai_policy() {   # ai_policy <enabled> <mode> <max per minute> [model]
  local model=${4:-$(printf '%s' "$SAVED" | python3 -c "import json,sys; print((json.load(sys.stdin).get('ai') or {}).get('model','gemini-2.5-flash'))")}
  setpol ai "{\"enabled\": $1, \"mode\": \"$2\", \"model\": \"$model\", \"min_confidence\": \"medium\", \"max_calls_per_minute\": $3, \"max_calls_per_day\": 1000, \"max_evidence_chars\": 24000}"
}
INC="SELECT id FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1"
STATUS="SELECT status FROM incidents WHERE namespace='$NS' ORDER BY id DESC LIMIT 1"
AIROWS="SELECT count(*) FROM ai_analyses WHERE incident_id=($INC)"
DECISION_AI="SELECT detail->'ai'->>'status' FROM incident_events WHERE incident_id=($INC) AND event_type='decision' ORDER BY id DESC LIMIT 1"

section "Phase 6: the AI is off in policy"
reset_test_data; test_policy; ai_policy false advisory 4
expect "firing alert is accepted"                         "$(post_alert crashloop-firing.json)" "200"
check  "the incident is analysed without the AI"          "$STATUS" "analyzed" 150
expect "no analysis row, Gemini was not called"           "$(db "$AIROWS" | trim)" "0"
check  "the decision says the AI was off"                 "$DECISION_AI" "off" 30
check  "policy still decided as before (auto, dry run)"   "SELECT detail->>'decision' FROM incident_events WHERE incident_id=($INC) AND event_type='decision' ORDER BY id DESC LIMIT 1" "auto_remediate" 30

section "Phase 6: no ai heading at all behaves the same"
reset_test_data; test_policy; db "DELETE FROM policy_config WHERE app='kube-resolve' AND key='ai';" >/dev/null
expect "firing alert is accepted"                         "$(post_alert crashloop-firing.json)" "200"
check  "the incident is analysed"                         "$STATUS" "analyzed" 150
expect "no analysis row"                                  "$(db "$AIROWS" | trim)" "0"
check  "the decision says the AI was off"                 "$DECISION_AI" "off" 30

section "Phase 6: the local call limit stops a call, and the pipeline carries on"
reset_test_data; test_policy; ai_policy false advisory 1
post_alert crashloop-firing.json >/dev/null
poll "$STATUS" analyzed 150
# one call "just made" (an unavailable row on the first incident) fills the one-per-minute limit
db "INSERT INTO ai_analyses (incident_id, prompt_version, model, validation_status, validation_errors) SELECT id, 'kr-test', 'filler', 'unavailable', '{\"reason\":\"provider_error\"}'::jsonb FROM incidents WHERE namespace='$NS' LIMIT 1;" >/dev/null
ai_policy true advisory 1
expect "a second alert (another incident) is accepted"     "$(post_alert oomkilled-firing.json)" "200"
check  "the second incident is analysed"                  "SELECT status FROM incidents WHERE namespace='$NS' AND alert_type='OOMKilled'" "analyzed" 150
check  "its analysis is stored as unavailable"            "SELECT validation_status FROM ai_analyses WHERE incident_id=(SELECT id FROM incidents WHERE namespace='$NS' AND alert_type='OOMKilled')" "unavailable" 30
expect "with the reason: our own limit"                   "$(db "SELECT validation_errors->>'reason' FROM ai_analyses WHERE incident_id=(SELECT id FROM incidents WHERE namespace='$NS' AND alert_type='OOMKilled')" | trim)" "rate_limited_local"
expect "exactly one row (Gemini was not called)"          "$(db "SELECT count(*) FROM ai_analyses WHERE incident_id=(SELECT id FROM incidents WHERE namespace='$NS' AND alert_type='OOMKilled')" | trim)" "1"
check  "the decision records the AI as unavailable"       "SELECT detail->'ai'->>'status' FROM incident_events WHERE incident_id=(SELECT id FROM incidents WHERE namespace='$NS' AND alert_type='OOMKilled') AND event_type='decision' ORDER BY id DESC LIMIT 1" "unavailable" 30
check  "the timeline names the AI step"                   "SELECT count(*) FROM incident_events WHERE incident_id=(SELECT id FROM incidents WHERE namespace='$NS' AND alert_type='OOMKilled') AND actor_type='ai' AND detail->>'step'='ai-analyze'" "1" 30

if [[ ${KR_SKIP_GEMINI:-} == 1 ]]; then
  echo; echo "skipped: the scenario with a real Gemini call (KR_SKIP_GEMINI=1)"
else
  section "Phase 6: a real Gemini call (uses one request of your quota)"
  reset_test_data; test_policy; ai_policy true advisory 4
  expect "firing alert is accepted"                       "$(post_alert crashloop-firing.json)" "200"
  check  "the incident is analysed, whatever Gemini did"  "$STATUS" "analyzed" 240
  check  "one analysis row was stored"                    "$AIROWS" "1" 60
  ST=$(db "SELECT validation_status FROM ai_analyses WHERE incident_id=($INC) ORDER BY id DESC LIMIT 1" | trim)
  echo "        (Gemini answer was: $ST)"
  [[ $ST == valid || $ST == invalid || $ST == unavailable ]] && pass "its status is valid, invalid or unavailable" || fail "its status" "$ST"
  expect "the prompt version and model are recorded"      "$(db "SELECT (prompt_version <> '') AND (model <> '') FROM ai_analyses WHERE incident_id=($INC)" | trim)" "t"
  expect "the evidence ids it was given are recorded"     "$(db "SELECT cardinality(evidence_ids) > 0 FROM ai_analyses WHERE incident_id=($INC)" | trim)" "t"
  expect "those ids belong to this incident"              "$(db "SELECT count(*) FROM ai_analyses a, unnest(a.evidence_ids) x WHERE a.incident_id=($INC) AND x NOT IN (SELECT id FROM evidence WHERE incident_id=a.incident_id)" | trim)" "0"
  if [[ $ST == valid ]]; then
    expect "every ref in the answer is real evidence of this incident" \
      "$(db "SELECT count(*) FROM ai_analyses a, jsonb_array_elements_text(a.output->'evidence_refs') r WHERE a.incident_id=($INC) AND substr(r,4)::bigint NOT IN (SELECT id FROM evidence WHERE incident_id=a.incident_id)" | trim)" "0"
    expect "the proposed action is one of the allowed names" \
      "$(db "SELECT output->>'proposed_action' IN ('none','restart','scale','rollback','diagnostic_job') FROM ai_analyses WHERE incident_id=($INC)" | trim)" "t"
    check  "the decision records that the analysis was used or ignored" "SELECT detail->'ai'->>'status' IN ('valid','low_confidence') FROM incident_events WHERE incident_id=($INC) AND event_type='decision' ORDER BY id DESC LIMIT 1" "t" 30
  fi
  expect "no real action ran (dry run)"                   "$(db "SELECT count(*) FROM actions WHERE namespace='$NS' AND NOT dry_run AND status <> 'skipped'" | trim)" "0"
fi

reset_test_data
summary
