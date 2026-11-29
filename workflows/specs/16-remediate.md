# 16 remediate

## Purpose

A router. It receives an action name and starts the matching remediation workflow, so a new action needs only one new branch here.

## Trigger

Execute Workflow, from `02 orchestrator` (automatic actions) and `07 approval-callback` (approved actions).

## Input and output

Input: `incident_id`, `requested_by`, `approval_id`, `action` (`restart`, `scale` or `rollback`). Output: the envelope of the workflow it ran.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Which action? | Switch | Routes on `action`: restart, scale, rollback, or anything else (fallback). |  |
| Run restart | Execute Workflow | Calls `08 remediate-restart` and waits. |  |
| Run scale | Execute Workflow | Calls `08 remediate-scale` and waits. |  |
| Run rollback | Execute Workflow | Calls `08 remediate-rollback` and waits. |  |
| Unknown action | Code | Returns an envelope with `ok: false` and an unknown-action error. |  |

## Connections

- Execute Workflow Trigger -> Which action?
- Which action? (restart) -> Run restart
- Which action? (scale) -> Run scale
- Which action? (rollback) -> Run rollback
- Which action? (fallback: unknown action) -> Unknown action

## Calls and called by

Calls: `08 remediate-restart`, `08 remediate-rollback`, `08 remediate-scale`.

Called by: `02 orchestrator`, `07 approval-callback`.

## Reads and writes

Nothing directly.

## Failure behaviour

An unknown action returns `ok: false`. Failures inside a remediation are handled by that workflow. The workflow's Error Workflow is `10 error-handler`.
