# 08 remediate-scale

## Purpose

Scales a Deployment up by one step. The target is computed from the live replica count (current plus `step`, raised to `min_replicas`, cut at `max_replicas`); scaling down is never planned and no number comes from the AI or an approval. The database guard re-checks the bounds.

## Trigger

Execute Workflow, from `16 remediate`.

## Input and output

Input: `incident_id`, `requested_by`, `approval_id`. Output: the envelope with the action result.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Config | Execute Workflow | Calls `13 config` and keeps the policy for the nodes after it. |  |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Load target | Postgres | Loads the incident's namespace and workload. | `workflows/sql/incident-target.sql` |
| Read deployment | HTTP Request | Reads the Deployment (`k8s-diagnose`); also the before-state for verification. |  |
| Plan scale | Code | Computes the target replica count from the live Deployment and the policy bounds, and the scale URL. If the Deployment cannot be read the parameters are empty, so the guard records a refusal. | `workflows/code/21-remediate-scale-plan.js` |
| Request action | Postgres | Runs the guards and records the action: kill switch, state, enabled, allowlist, cooldown, attempts, approval, and the bounds (`bad_params`, `replicas_out_of_bounds`, `no_scale_change`, `step_too_large`). | `workflows/sql/action-request.sql` |
| Build scale request | Code | Builds the merge patch of `spec.replicas` for the scale subresource, or `skip` when the guards said no. | `workflows/code/22-remediate-scale-request.js` |
| Skipped? | IF | True when the guards refused: Return skipped. False continues to Dry run?. |  |
| Return skipped | Code | Returns the envelope for a refused action. |  |
| Dry run? | IF | True records a dry run; false sends the patch. |  |
| Finish dry run | Postgres | Records the dry run and returns the incident to `analyzed`. | `workflows/sql/action-finish.sql` |
| Scale | HTTP Request | Sends the merge patch to the `/scale` subresource with the `k8s-remediate` credential. |  |
| Return dry run | Code | Returns the envelope for a dry run. |  |
| Evaluate patch | Code | Turns the response into `succeeded` or `failed`. | `workflows/code/23-remediate-scale-result.js` |
| Finish action | Postgres | Stores the outcome and moves the incident to `verifying`, or escalates on failure. | `workflows/sql/action-finish.sql` |
| Succeeded? | IF | True starts verification; false goes to Return failed. |  |
| Verify | Execute Workflow | Calls `09 verify` and waits for it. |  |
| Return failed | Code | Returns the envelope for a failed action. |  |
| Return | Code | Returns the envelope with the verification result. |  |

## Connections

- Execute Workflow Trigger -> Config
- Config -> Settings
- Settings -> Load target
- Load target -> Read deployment
- Read deployment -> Plan scale
- Plan scale -> Request action
- Request action -> Build scale request
- Build scale request -> Skipped?
- Skipped? (true) -> Return skipped
- Skipped? (false) -> Dry run?
- Dry run? (true) -> Finish dry run
- Dry run? (false) -> Scale
- Finish dry run -> Return dry run
- Scale -> Evaluate patch
- Evaluate patch -> Finish action
- Finish action -> Succeeded?
- Succeeded? (true) -> Verify
- Succeeded? (false) -> Return failed
- Verify -> Return

## Calls and called by

Calls: `09 verify`, `13 config`, `17 settings`.

Called by: `16 remediate`.

## Reads and writes

Reads the Deployment; patches its scale subresource. Writes `actions`, `incidents`, `incident_events`. Uses `actions.scale` (`min_replicas`, `max_replicas`, `step`) from the policy.

## Failure behaviour

Same as the restart workflow. The scale PATCH has no retry. The workflow's Error Workflow is `10 error-handler`.
