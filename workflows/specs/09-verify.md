# 09 verify

## Purpose

Checks that an action really fixed the problem. After the action it polls the Deployment, Prometheus alerts and restart counts until every check passes (the incident is resolved) or the deadline passes or a check fails (the incident is escalated). A successful API response is never treated as recovery.

## Trigger

Execute Workflow, from the three `08` workflows.

## Input and output

Input: `incident_id`, `action_id`. Output: the envelope with the outcome and the check results.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Config | Execute Workflow | Calls `13 config` and keeps the policy for the nodes after it. |  |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Load verify context | Postgres | Loads the incident, the action that ran and its recorded result (target replicas, target images). | `workflows/sql/verify-load.sql` |
| Init loop | Code | Builds the Deployment, alert and restart query URLs, the deadline (counted from when the action finished) and the before-state, using `verify` from the policy. | `workflows/code/11-verify-init.js` |
| Wait | Wait | Waits `poll_seconds` before each check. |  |
| Get deployment | HTTP Request | Reads the Deployment (`k8s-diagnose`). |  |
| Get alerts | HTTP Request | Queries Prometheus for the firing alert of this workload. |  |
| Get restarts | HTTP Request | Queries Prometheus for container restarts in the stability window. |  |
| Evaluate | Code | Evaluates the checks: the action was applied (`restart_applied`, `scale_applied` or `rollback_applied`), `rollout_complete`, `pods_ready`, `restarts_stable` and `alert_cleared`. Outcome is `recovered`, `failed` or `pending`. An action type without a check stays pending and ends `deadline_exceeded`. | `workflows/code/12-verify-evaluate.js` |
| Outcome? | Switch | Routes on the outcome: recovered, failed, or pending (back to Wait). |  |
| Resolve incident | Postgres | Marks the incident `resolved` and records the outcome. | `workflows/sql/verify-finish.sql` |
| Escalate incident | Postgres | Marks the incident `escalated` with the failed checks. | `workflows/sql/verify-finish.sql` |
| Return | Code | Returns the envelope with the outcome. |  |

## Connections

- Execute Workflow Trigger -> Config
- Config -> Settings
- Settings -> Load verify context
- Load verify context -> Init loop
- Init loop -> Wait
- Wait -> Get deployment
- Get deployment -> Get alerts
- Get alerts -> Get restarts
- Get restarts -> Evaluate
- Evaluate -> Outcome?
- Outcome? (recovered) -> Resolve incident
- Outcome? (failed) -> Escalate incident
- Outcome? (pending) -> Wait
- Resolve incident -> Return
- Escalate incident -> Return

## Calls and called by

Calls: `13 config`, `17 settings`.

Called by: `08 remediate-restart`, `08 remediate-rollback`, `08 remediate-scale`.

## Reads and writes

Reads the Deployment and Prometheus. Writes `incidents` and `incident_events`. Uses `verify.deadline_minutes`, `poll_seconds` and `stable_minutes` from the policy and `cluster.api_url` and `prometheus.url` from `17 settings`.

## Failure behaviour

A check that cannot be evaluated counts as not recovered. The workflow ends in `resolved` or `escalated`; if it dies midway, `11 escalation-timer` escalates the stalled incident. The workflow's Error Workflow is `10 error-handler`.
