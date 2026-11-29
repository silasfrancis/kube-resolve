# 06 notify

## Purpose

Posts and updates the Slack message for an incident. The first call posts the alert message; later calls edit that same message so it always shows the current state, evidence, AI view, decision, approval buttons and action. A forced new thread replaces the stored message.

## Trigger

Execute Workflow, from `02`, `07`, `11` and `18`.

## Input and output

Input: `incident_id`, `message_type` (alert, update, result and the approval messages), optional `new_thread` (boolean). Output: the envelope with the Slack message reference.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Load incident | Postgres | Loads the incident with the newest hints, evidence count, latest decision, last action, latest approval and the AI analysis. | `workflows/sql/notify-load.sql` |
| Build Slack message | Code | Builds the message: Observed, Evidence, AI (labelled unverified, text escaped), Decision, Approval (Approve and Reject buttons only while pending) and Action. Chooses the channel from `17 settings` and decides whether to update or post. | `workflows/code/5-notify-blocks.js` |
| Update existing? | IF | True when the incident already has a Slack message and a new thread was not requested. |  |
| Update message | Slack | Edits the existing message. |  |
| Post message | Slack | Posts a new message with blocks to the alerts channel. |  |
| Store Slack ref | Postgres | Stores the channel and timestamp of a new message on the incident. | `workflows/sql/notify-store-ref.sql` |
| Return | Code | Returns the envelope. |  |

## Connections

- Execute Workflow Trigger -> Settings
- Settings -> Load incident
- Load incident -> Build Slack message
- Build Slack message -> Update existing?
- Update existing? (true) -> Update message
- Update existing? (false) -> Post message
- Post message -> Store Slack ref
- Store Slack ref -> Return

## Calls and called by

Calls: `17 settings`.

Called by: `02 orchestrator`, `07 approval-callback`, `11 escalation-timer`, `18 thread-sync`.

## Reads and writes

Reads `incidents` and related tables. Writes the Slack reference on `incidents`. Posts to Slack with the Slack credential. Uses `slack.alerts_channel_id` and `urls.grafana_public` from `17 settings`.

## Failure behaviour

The incident state is in PostgreSQL, so a failed Slack call loses nothing; the message catches up at the next update. The workflow's Error Workflow is `10 error-handler`.
