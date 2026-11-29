# 11 escalation-timer

## Purpose

Runs every minute. It expires approvals that were not decided in time and escalates their incidents, and escalates incidents that stopped moving. This is also how an n8n restart in the middle of an incident is recovered.

## Trigger

Schedule Trigger, every minute.

## Input and output

Input: none. Output: none.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Every minute | Schedule Trigger | Schedule trigger. |  |
| Config | Execute Workflow | Calls `13 config` and keeps the policy for the nodes after it. |  |
| Expire approvals | Postgres | Marks pending approvals past their expiry as `expired` and escalates their incidents. Returns one row per approval. | `workflows/sql/approval-sweep.sql` |
| Escalate stale incidents | Postgres | Escalates incidents in `new`, `investigating`, `remediating` or `verifying` with no state change for `escalation.stale_minutes`. Incidents in `analyzed` or `awaiting_approval` are resting states and are never swept. | `workflows/sql/stale-escalate.sql` |
| Notify expired | Execute Workflow | Calls `06 notify` for each expired approval. |  |
| Notify stale | Execute Workflow | Calls `06 notify` for each escalated incident. |  |

## Connections

- Every minute -> Config
- Config -> Expire approvals
- Config -> Escalate stale incidents
- Expire approvals -> Notify expired
- Escalate stale incidents -> Notify stale
- Notify expired -> Escalate stale incidents

## Calls and called by

Calls: `06 notify`, `13 config`.

Called by: none (it is started by its trigger).

## Reads and writes

Writes `approvals`, `incidents`, `incident_events`. Uses `approvals.expiry_minutes` and `escalation.stale_minutes` from the policy.

## Failure behaviour

Safe to run repeatedly: each sweep is a single statement that only touches rows that qualify. The workflow's Error Workflow is `10 error-handler`.
