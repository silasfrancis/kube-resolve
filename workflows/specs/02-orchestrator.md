# 02 orchestrator

## Purpose

The conductor. Given an incident id, it moves the incident from new to investigating, posts the alert, runs diagnosis and AI analysis, asks the policy for a decision, and then acts on the decision: remediate, escalate, ask for approval or only report. The other workflows do not call each other in a chain; this one calls them in order.

## Trigger

Execute Workflow, from `01 ingest` and `15 slack-investigate`.

## Input and output

Input: `incident_id`. Output: the standard envelope `ok`, `data`, `error`.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Start investigation | Postgres | Moves the incident from `new` to `investigating`, once. Returns whether this execution started it. | `workflows/sql/orchestrator-start.sql` |
| Started? | IF | True when this execution started the investigation. False means another execution already handles the incident. |  |
| Notify alert | Execute Workflow | Calls `06 notify` to post the first Slack message for the incident. |  |
| Skipped | Code | Returns an envelope saying nothing was done. |  |
| Diagnose | Execute Workflow | Calls `03 diagnose`. On error the error output is used. |  |
| AI analyze | Execute Workflow | Calls `04 ai-analyze`. On error the error output is used. |  |
| Record diagnose error | Postgres | Writes an `error` event to the incident timeline, then continues to AI analysis. | `workflows/sql/error-event.sql` |
| Notify update | Execute Workflow | Calls `06 notify` to update the Slack message with the evidence and the AI view. |  |
| Record AI error | Postgres | Writes an `error` event to the timeline, then continues. | `workflows/sql/error-event.sql` |
| Decide | Execute Workflow | Calls `05 policy` for the decision. |  |
| Which decision? | Switch | Routes on the decision: `auto_remediate` to Remediate, `escalate` to Escalate, `needs_approval` to Request approval, anything else (report only) straight to Notify result. |  |
| Remediate | Execute Workflow | Calls `16 remediate` with the action chosen by the policy. Continues on error. |  |
| Escalate | Postgres | Moves the incident to `escalated` with a reason. | `workflows/sql/escalate.sql` |
| Request approval | Postgres | Opens one approval for the proposed action and moves the incident to `awaiting_approval`. Refuses when the action is disabled, the kill switch is on, there are no approvers, or the incident is not analyzed. | `workflows/sql/approval-request.sql` |
| Notify result | Execute Workflow | Calls `06 notify` to update the Slack message with the outcome, including the approval buttons when an approval was requested. |  |
| Return | Code | Returns the envelope. |  |

## Connections

- Execute Workflow Trigger -> Start investigation
- Start investigation -> Started?
- Started? (true) -> Notify alert
- Started? (false) -> Skipped
- Notify alert -> Diagnose
- Diagnose -> AI analyze
- Diagnose (error output) -> Record diagnose error
- AI analyze -> Notify update
- AI analyze (error output) -> Record AI error
- Record diagnose error -> AI analyze
- Notify update -> Decide
- Record AI error -> Notify update
- Decide -> Which decision?
- Which decision? (auto_remediate) -> Remediate
- Which decision? (escalate) -> Escalate
- Which decision? (needs_approval) -> Request approval
- Which decision? (fallback: report only) -> Notify result
- Remediate -> Notify result
- Escalate -> Notify result
- Request approval -> Notify result
- Notify result -> Return

## Calls and called by

Calls: `03 diagnose`, `04 ai-analyze`, `05 policy`, `06 notify`, `16 remediate`.

Called by: `01 ingest`, `15 slack-investigate`.

## Reads and writes

Writes `incidents`, `incident_events` and `approvals`.

## Failure behaviour

Diagnose and AI analysis failures do not stop the incident: the error is recorded on the timeline and the flow continues with whatever evidence exists. Any other failure goes to `10 error-handler`. The workflow's Error Workflow is `10 error-handler`.
