# Workflows `13 config`, `05 policy`, `08 remediate-restart`, `09 verify` and the kill switch

How a diagnosed incident becomes a safe, bounded, verified action. The proposed
action comes from `category_actions` in `policies/kube-resolve/policy.yaml`: the alert type only starts the investigation, the cause the diagnosis finds picks the action (the AI's part is in `06-ai-analyze.md`). All rules live in that file, never in a node.

```
02 orchestrator ──> 05 policy ──┬─ auto_remediate ──> 08 remediate-restart ──> 09 verify ──> resolved | escalated
                                ├─ needs_approval ──> (Slack buttons, see 05-approval-flow.md)
                                ├─ escalate ────────> escalated
                                └─ notify_only ─────> Slack message with the reasons
```

## Before building: load the policy
```bash
bash scripts/install-tools.sh      # adds python3-yaml and python3-jsonschema
task dc -- run --rm migrate        # applies db/migrations/20261101000000_policy_config_app.sql (policy rows get an app column)
bash scripts/policy-seed.sh        # validates policies/kube-resolve/policy.yaml against schema.json and loads policy_config
bash scripts/kill-switch.sh status
```
`dry_run` is **on** in the committed policy. Leave it on until you have watched an incident go through. Re-seeding is
safe: every key is overwritten from the file except `kill_switch`, which is only created when missing, and a heading that
was removed from the file is removed from the table (for this application only).

Policy tooling in one paragraph: `policies/<app>/policy.yaml` is the file, `policies/<app>/schema.json` (JSON Schema) is
the rulebook, `scripts/policy.py` is generic. A new heading needs a schema entry, not a Python change; `x-seed-keep-existing`
in the schema names the keys that are only inserted when missing; `x-references` checks one heading's values against
another's keys. `policy_config` rows carry an `app` column, and every query in this repo reads `app = 'kube-resolve'`. A second
application keeps its own folder under `policies/` and its own rows; see `bash scripts/policy-seed.sh <app>`.

Kill switch: `bash scripts/kill-switch.sh on "reason"` and `... off`. While it is on, policy answers notify_only and the
database guard skips any action that is requested. Alerts, evidence and Slack messages keep working.

## `13 config`

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | no fields (Input Data Mode: Accept all data) |
| 2 | `Load policy` | Postgres | Execute Query, `incident-store`, `workflows/sql/config-load.sql`, no parameters |
| 3 | `Return` | Code | `return [{ json: { ok: true, data: { policy: $input.first().json.policy }, error: null } }];` |

Postgres gives `policy` back as an object. If a node later complains that it is a string, wrap it in `JSON.parse`.

## `05 policy`

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | field `incident_id` (Number) |
| 2 | `Config` | Execute Workflow | `13 config`, wait on |
| 3 | `Load context` | Postgres | `workflows/sql/policy-context.sql`, Query Parameters `{{ [$('Execute Workflow Trigger').item.json.incident_id] }}` |
| 4 | `Decide` | Code, Run Once for All Items | paste `workflows/code/8-policy-decide.js` |
| 5 | `Record decision` | Postgres | `workflows/sql/decision-record.sql`, Query Parameters `{{ [$('Decide').item.json.incident_id, JSON.stringify($('Decide').item.json)] }}` |
| 6 | `Return` | Code | `return [{ json: { ok: true, data: $('Decide').first().json, error: null } }];` |

Decisions: `auto_remediate`, `needs_approval`, `notify_only`, `escalate`. Every rule that said no is in `reasons`
(`kill_switch`, `incident_not_open`, `no_action_for_category`, `action_disabled`, `not_allowlisted`, `not_a_deployment`,
`cause_not_fixable_by_action`, `cooldown`, `max_attempts`, `mode_notify_only`). The SQL guard uses the same codes
(`kill_switch`, `incident_not_open`, `action_disabled`, `not_allowlisted`, `cooldown`, `max_attempts`). The decision is written to the timeline
by `Record decision`, which also moves a still-`investigating` incident to `analyzed`.

The diagnosis counts: a restart is refused when the hints say the cause is `config`, `deployment`, `cpu`, `memory`, `storage`
or `scheduling` (a restart does not fix a missing secret, a bad image, a memory limit or a full node).

## `08 remediate-restart`

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | fields `incident_id` (Number), `requested_by` (String) |
| 2 | `Request action` | Postgres | `workflows/sql/action-request.sql`, Query Parameters `{{ [$json.incident_id, 'restart', '{}', $json.requested_by ?? 'policy', $json.approval_id ?? ''] }}` (five values; see `05-approval-flow.md`) |
| 3 | `Build restart request` | Code | paste `workflows/code/9-remediate-restart-request.js` |
| 4 | `Skipped?` | IF | `{{ $json.skip }}` is true. True goes to `Return skipped` |
| 5 | `Dry run?` | IF | `{{ $json.dry_run }}` is true. True goes to `Finish dry run` |
| 6 | `Baseline` | HTTP Request | after the false branch of 5. GET `{{ $json.deployment_url }}`, credential `k8s-diagnose`, Response Autodetect, Include Response Headers and Status on, Never Error on, Timeout 8000 |
| 7 | `Restart` | HTTP Request | PATCH `{{ $('Build restart request').item.json.deployment_url }}`, credential **`k8s-remediate`**, Send Headers: `Content-Type` = `application/strategic-merge-patch+json`; Send Body on, Body Content Type Raw, Content Type `application/strategic-merge-patch+json`, Body `{{ $('Build restart request').item.json.patch_body_json }}`; Never Error on, Include Response Headers and Status on, Timeout 8000 |
| 8 | `Evaluate patch` | Code | paste `workflows/code/10-remediate-restart-result.js` |
| 9 | `Finish action` | Postgres | `workflows/sql/action-finish.sql`, Query Parameters `{{ [$json.action_id, $json.outcome, $json.result_json] }}` |
| 10 | `Succeeded?` | IF | `{{ $('Evaluate patch').item.json.outcome }}` is equal to `succeeded`. True goes to `Verify`, false to `Return failed` |
| 11 | `Verify` | Execute Workflow | `09 verify`, wait on, `incident_id` = `{{ Number($('Execute Workflow Trigger').item.json.incident_id) }}`, `action_id` = `{{ Number($('Evaluate patch').item.json.action_id) }}` |
| 12 | `Finish dry run` | Postgres | `workflows/sql/action-finish.sql`, Query Parameters `{{ [$('Build restart request').item.json.action_id, 'succeeded', JSON.stringify({ dry_run: true, would_patch: $('Build restart request').item.json.deployment_url, body: $('Build restart request').item.json.patch_body_json })] }}`. Then `Return dry run` |
| 13 | `Return skipped`, `Return dry run`, `Return failed`, `Return` | Code | each returns the envelope: `{ ok, data: { action_id, ... }, error }`. `Return skipped`: `ok: true, data: { skipped: true, reason }`; `Return dry run`: `ok: true, data: { dry_run: true }`; `Return failed`: `ok: false, error: 'restart failed'`; `Return` (after `Verify`): `ok: true` |

Guards, all in `action-request.sql` (the database, not the workflow): kill switch, incident still open, action enabled,
workload allowlisted, cooldown, maximum attempts. The allowlist (`allowed_workloads`: per cluster and namespace a list of
Deployment names, where `*` may stand for letters, digits and dashes) is checked by `05 policy` and again here, so a
caller that skips policy still cannot reach a workload the file does not name. Two callers cannot both pass: the incident row is the gate (`remediating` can only be set
once). Dry-run actions are recorded but do not count toward cooldown or attempts and do not touch the incident.
Known limit: the cooldown is per workload, but the gate is per incident, so two different incidents on one workload
requested in the same instant could both pass. They are separate alert types, which makes it rare.

`k8s-remediate` is used by `Restart` only. `Baseline` reads with `k8s-diagnose` because the remediate account cannot read.

## `09 verify`

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | fields `incident_id` (Number), `action_id` (Number) |
| 2 | `Config` | Execute Workflow | `13 config`, wait on |
| 3 | `Load verify context` | Postgres | `workflows/sql/verify-load.sql`, Query Parameters `{{ [$('Execute Workflow Trigger').item.json.incident_id, $('Execute Workflow Trigger').item.json.action_id] }}` |
| 4 | `Init loop` | Code | paste `workflows/code/11-verify-init.js` |
| 5 | `Wait` | Wait | Resume After Time Interval, amount `{{ $('Init loop').item.json.poll_seconds }}`, unit Seconds |
| 6 | `Get deployment` | HTTP Request | GET `{{ $('Init loop').item.json.deployment_url }}`, credential `k8s-diagnose`, Never Error on, Include Response Headers and Status on, Timeout 8000 |
| 7 | `Get alerts` | HTTP Request | GET `{{ $('Init loop').item.json.alerts_url }}`, no credential, same options |
| 8 | `Get restarts` | HTTP Request | GET `{{ $('Init loop').item.json.restarts_url }}`, no credential, same options |
| 9 | `Evaluate` | Code | paste `workflows/code/12-verify-evaluate.js` |
| 10 | `Outcome?` | Switch | on `{{ $json.state }}`: `recovered` to output 1, `failed` to output 2, `pending` to output 3 |
| 11 | `Resolve incident` | Postgres | output 1. `workflows/sql/verify-finish.sql`, Query Parameters `{{ [$('Init loop').item.json.incident_id, 'resolved', JSON.stringify($json)] }}` |
| 12 | `Escalate incident` | Postgres | output 2. Same query, outcome `'escalated'` |
| 13 | `Return` | Code | after 11 and 12: `return [{ json: { ok: true, data: { incident_id: $('Init loop').first().json.incident_id, outcome: $('Evaluate').first().json.state }, error: null } }];` |

Output 3 (`pending`) connects back to `Wait`: that is the loop. A successful API response is not recovery, so five checks must
pass together: `restart_applied`, `rollout_complete`, `pods_ready`, `restarts_stable`, `alert_cleared`. A check that cannot
be read counts as not recovered. A deployment that exceeds its progress deadline fails at once; otherwise a pending state
becomes `failed` at the deadline (`deadline_exceeded`, or `worse_than_before` when fewer replicas are ready than before).
Waiting executions survive an n8n restart because Wait stores them in the database.

While an incident is `remediating` or `verifying`, a resolved alert from Alertmanager is only logged (`01 ingest` does
this already); `09 verify` decides.

## `02 orchestrator` additions
After `Notify update` (evidence), add:

| # | Node | Type | Settings |
|---|---|---|---|
| 7 | `Decide` | Execute Workflow | `05 policy`, wait on, `incident_id` = `{{ Number($('Execute Workflow Trigger').item.json.incident_id) }}`. On Error: Continue (regular output) |
| 8 | `Which decision?` | Switch | on `{{ $json.data.decision }}`: `auto_remediate` to output 1, `escalate` to output 2, fallback (Extra Output) to `Notify result` |
| 9 | `Remediate restart` | Execute Workflow | output 1. `08 remediate-restart`, wait on, `incident_id` as above, `requested_by` = `policy`. On Error: Continue |
| 10 | `Escalate` | Postgres | output 2. `workflows/sql/escalate.sql`, Query Parameters `{{ [$('Execute Workflow Trigger').item.json.incident_id, $('Decide').item.json.data.reasons.map((r) => r.code).join(',')] }}` |
| 11 | `Notify result` | Execute Workflow | `06 notify`, wait on, `message_type` = `update`. Connected from `Remediate restart`, `Escalate` and the Switch fallback |

`Return` and `Skipped` stay as they are. `needs_approval` and `notify_only` both end at `Notify result`: the Slack message
shows the decision and every reason (`06 notify` now has Decision and Action sections).

## Live test on the real cluster (manual, not in `tests/run.sh`)
The automated suite never touches the cluster (dry-run is forced). To see a real restart once:
1. `kubectl get deploy -n workloads chaos-app` exists and is healthy; its pods are Running.
2. Make it crash without a diagnosis that blocks a restart: call the chaos app's `/crash` endpoint, or scale a faulty build in.
3. Set `dry_run` to `{"enabled": false}` in `policies/kube-resolve/policy.yaml`, run `bash scripts/policy-seed.sh`.
4. Wait for `KRPodCrashLooping` (2 minutes). Watch: Slack message (Decision, then Action), the `actions` row, and
   `SELECT status FROM incidents ORDER BY id DESC LIMIT 1` going `remediating`, `verifying`, `resolved`.
5. Set `dry_run` back to `true` and re-seed.

## First-run checks (n8n 2.45.3, not run yet)
1. `Config` returns `data.policy` as an object (`$('Config').first().json.data.policy.kill_switch.enabled` works).
2. A Raw body PATCH with the strategic-merge content type reaches the API (the API answers 200, not 415).
3. The Wait loop resumes and the Switch's `pending` output feeds `Wait` again.
4. `Execute Workflow` nodes with On Error = Continue still hand an item on when the called workflow fails.
