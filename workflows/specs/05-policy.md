# 05 policy

## Purpose

Makes the decision. It applies the policy to the incident, its findings and the AI analysis, with pure rules and no network or AI: the same input always gives the same decision. The decision is `auto_remediate`, `needs_approval`, `notify_only` or `escalate`, with the reasons for every rule that said no.

## Trigger

Execute Workflow, from `02 orchestrator`.

## Input and output

Input: `incident_id`. Output: the envelope with `decision`, `action`, `params`, `dry_run`, `reasons`, `notes`, and the AI comparison.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Config | Execute Workflow | Calls `13 config` and keeps the policy for the nodes after it. |  |
| Load context | Postgres | Loads the incident, the newest hints, the workload's actions of the last 24 hours (for cooldown and attempts) and the newest AI analysis. | `workflows/sql/policy-context.sql` |
| Decide | Code | Applies the policy: kill switch, open incident, the action for the cause (`category_actions`), enabled action, allowlist, blocked causes, rollback pre-check, cooldown, attempts, and mode. The AI category can add a block only when it is confident and does not conflict with the findings. | `workflows/code/8-policy-decide.js` |
| Record decision | Postgres | Stores the decision and its reasons as a timeline event. | `workflows/sql/decision-record.sql` |
| Return | Code | Returns the envelope. |  |

## Connections

- Execute Workflow Trigger -> Config
- Config -> Load context
- Load context -> Decide
- Decide -> Record decision
- Record decision -> Return

## Calls and called by

Calls: `13 config`.

Called by: `02 orchestrator`.

## Reads and writes

Reads `incidents`, `evidence`, `ai_analyses`, `actions`, `approvals` and the policy. Writes `incident_events`.

## Failure behaviour

With no policy loaded the decision is report only (fail closed). The workflow's Error Workflow is `10 error-handler`.
