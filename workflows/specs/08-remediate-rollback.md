# 08 remediate-rollback

## Purpose

Rolls a Deployment back to its previous revision, the same as `kubectl rollout undo`: it takes the pod template of the newest older ReplicaSet whose containers differ and replaces the Deployment's template with it. Nothing comes from the AI. The database guard refuses when there is no earlier revision or the current revision is older than `max_change_age_minutes`.

## Trigger

Execute Workflow, from `16 remediate`.

## Input and output

Input: `incident_id`, `requested_by`, `approval_id`. Output: the envelope with the action result.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Load target | Postgres | Loads the incident's namespace and workload. | `workflows/sql/incident-target.sql` |
| Read deployment | HTTP Request | Reads the Deployment (`k8s-diagnose`). |  |
| Read replicasets | HTTP Request | Reads the ReplicaSets of the namespace (`k8s-diagnose`). |  |
| Plan rollback | Code | Finds the current and the previous revision, removes the pod-template-hash label from the older template, and builds the JSON patch that replaces `/spec/template`. Records the revisions, the age of the current one and the target images. Empty parameters when something cannot be read. | `workflows/code/24-remediate-rollback-plan.js` |
| Request action | Postgres | Runs the guards and records the action: kill switch, state, enabled, allowlist, cooldown, attempts, approval, `bad_params`, `no_previous_revision` and `rollout_too_old`. | `workflows/sql/action-request.sql` |
| Build rollback request | Code | Builds the patch request, or `skip` when the guards said no. | `workflows/code/25-remediate-rollback-request.js` |
| Skipped? | IF | True when the guards refused: Return skipped. False continues to Dry run?. |  |
| Return skipped | Code | Returns the envelope for a refused action. |  |
| Dry run? | IF | True records a dry run; false sends the patch. |  |
| Finish dry run | Postgres | Records the dry run and returns the incident to `analyzed`. | `workflows/sql/action-finish.sql` |
| Rollback | HTTP Request | Sends the JSON patch with the `k8s-remediate` credential. |  |
| Return dry run | Code | Returns the envelope for a dry run. |  |
| Evaluate patch | Code | Checks that the Deployment now carries the target images; produces `succeeded` or `failed`. | `workflows/code/26-remediate-rollback-result.js` |
| Finish action | Postgres | Stores the outcome and moves the incident to `verifying`, or escalates on failure. | `workflows/sql/action-finish.sql` |
| Succeeded? | IF | True starts verification; false goes to Return failed. |  |
| Verify | Execute Workflow | Calls `09 verify` and waits for it. |  |
| Return failed | Code | Returns the envelope for a failed action. |  |
| Return | Code | Returns the envelope with the verification result. |  |

## Connections

- Execute Workflow Trigger -> Settings
- Settings -> Load target
- Load target -> Read deployment
- Read deployment -> Read replicasets
- Read replicasets -> Plan rollback
- Plan rollback -> Request action
- Request action -> Build rollback request
- Build rollback request -> Skipped?
- Skipped? (true) -> Return skipped
- Skipped? (false) -> Dry run?
- Dry run? (true) -> Finish dry run
- Dry run? (false) -> Rollback
- Finish dry run -> Return dry run
- Rollback -> Evaluate patch
- Evaluate patch -> Finish action
- Finish action -> Succeeded?
- Succeeded? (true) -> Verify
- Succeeded? (false) -> Return failed
- Verify -> Return

## Calls and called by

Calls: `09 verify`, `17 settings`.

Called by: `16 remediate`.

## Reads and writes

Reads the Deployment and ReplicaSets; patches the Deployment. Writes `actions`, `incidents`, `incident_events`. Uses `actions.rollback.max_change_age_minutes` from the policy.

## Failure behaviour

Same as the restart workflow. The rollback PATCH has no retry. The workflow's Error Workflow is `10 error-handler`.
