# 08 remediate-restart

## Purpose

Restarts a Deployment. It requests the action through the database guards, and when allowed patches the pod template with a restart timestamp annotation (the rolling restart `kubectl rollout restart` does), records the result, and starts verification. In dry run it records the action and sends nothing to the cluster.

## Trigger

Execute Workflow, from `16 remediate`.

## Input and output

Input: `incident_id`, `requested_by`, `approval_id` (empty when the policy allowed the action without approval). Output: the envelope with the action result.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Request action | Postgres | Runs the guards and records the action in one statement: kill switch, incident state, action enabled, allowlist, cooldown, attempt limit and approval validity. Returns `executing` or `skipped` with a reason. | `workflows/sql/action-request.sql` |
| Build restart request | Code | Builds the Deployment URL and the strategic-merge patch with the `restartedAt` annotation. When the guards said no it outputs `skip`. Refuses names that are not valid Deployment names. | `workflows/code/9-remediate-restart-request.js` |
| Skipped? | IF | True when the guards refused: goes to Return skipped. |  |
| Dry run? | IF | True when `dry_run` is on: records the action as a dry run. False continues to Baseline. |  |
| Return skipped | Code | Returns the envelope for a refused action. |  |
| Finish dry run | Postgres | Records the dry run as succeeded with `dry_run = true` and returns the incident to `analyzed`. | `workflows/sql/action-finish.sql` |
| Baseline | HTTP Request | Reads the Deployment before the change (`k8s-diagnose`), as the before-state for verification. |  |
| Return dry run | Code | Returns the envelope for a dry run. |  |
| Restart | HTTP Request | Sends the PATCH with the `k8s-remediate` credential. |  |
| Evaluate patch | Code | Turns the API response into `succeeded` or `failed` with a result. A 200 only means the API accepted the change. | `workflows/code/10-remediate-restart-result.js` |
| Finish action | Postgres | Stores the outcome on the action and moves the incident to `verifying` (or escalates on failure). | `workflows/sql/action-finish.sql` |
| Succeeded? | IF | True starts verification; false goes to Return failed. |  |
| Verify | Execute Workflow | Calls `09 verify` and waits for it. |  |
| Return failed | Code | Returns the envelope for a failed action. |  |
| Return | Code | Returns the envelope with the verification result. |  |

## Connections

- Execute Workflow Trigger -> Settings
- Settings -> Request action
- Request action -> Build restart request
- Build restart request -> Skipped?
- Build restart request -> Dry run?
- Skipped? (true) -> Return skipped
- Skipped? (false) -> ends
- Dry run? (true) -> Finish dry run
- Dry run? (false) -> Baseline
- Finish dry run -> Return dry run
- Baseline -> Restart
- Restart -> Evaluate patch
- Evaluate patch -> Finish action
- Finish action -> Succeeded?
- Succeeded? (true) -> Verify
- Succeeded? (false) -> Return failed
- Verify -> Return

## Calls and called by

Calls: `09 verify`, `17 settings`.

Called by: `16 remediate`.

## Reads and writes

Reads the Deployment (`k8s-diagnose`); patches it (`k8s-remediate`). Writes `actions`, `incidents`, `incident_events`.

## Failure behaviour

A refused action is recorded with its reason and nothing is changed. A failed patch is recorded as `failed` and the incident escalates. The PATCH node has no retry. The workflow's Error Workflow is `10 error-handler`.
