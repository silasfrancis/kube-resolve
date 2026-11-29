# 15 slack-investigate

## Purpose

The `/investigate <namespace>/<deployment> [alert type]` command. It verifies the signature, parses the command, checks the caller is an approver, creates the incident the same way `01 ingest` does (same record shape, same fingerprint, same SQL) and starts the orchestrator. The alert type defaults to `DeploymentUnavailable`.

## Trigger

Webhook `POST /webhook/slack-investigate` (Slack slash command, raw body kept for the signature).

## Input and output

Input: a Slack slash command request. Output: a private (ephemeral) reply to Slack, then the investigation runs.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Webhook | Webhook | Receives the slash command with the raw body. |  |
| Raw body to text | Extract From File | Converts the raw body to text for the signature check. |  |
| Verify signature | Execute Workflow | Calls `14 slack-verify`. |  |
| Signature ok? | IF | True continues; false ends the run. |  |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Parse command | Code | Parses `<namespace>/<deployment> [alert type]`, validates the names and alert type, and builds the same record `01` builds with source `slack` and severity `info`. | `workflows/code/16-investigate-parse.js` |
| Parse ok? | IF | True continues; false ends the run. |  |
| Respond to request | Respond to Webhook | Answers Slack within its time limit with a private message that the request was sent. |  |
| Wait | Wait | Waits one second. |  |
| Fingerprint | Crypto | SHA-256 of the fingerprint input. |  |
| Allowed? | Postgres | Checks the caller's Slack member ID against `approvals.approvers`. | `workflows/sql/slack-user-allowed.sql` |
| Is allowed? | IF | True continues; false sends the not-allowed reply. |  |
| Respond ack | HTTP Request | Posts a private acknowledgement to Slack's `response_url`. |  |
| Respond not allowed | HTTP Request | Posts a private refusal to Slack's `response_url`. |  |
| Upsert incident | Postgres | Creates, updates or reopens the incident, with the same query as `01 ingest`. | `workflows/sql/ingest-firing.sql` |
| Start investigation? | IF | True when the outcome is `created` or `reopened`. |  |
| Orchestrate | Execute Workflow | Calls `02 orchestrator` with the incident id. |  |

## Connections

- Webhook -> Raw body to text
- Raw body to text -> Verify signature
- Verify signature -> Signature ok?
- Signature ok? (true) -> Settings
- Signature ok? (false) -> ends
- Settings -> Parse command
- Parse command -> Parse ok?
- Parse ok? (true) -> Respond to request
- Parse ok? (false) -> ends
- Respond to request -> Wait
- Wait -> Fingerprint
- Fingerprint -> Allowed?
- Allowed? -> Is allowed?
- Is allowed? (true) -> Respond ack
- Is allowed? (false) -> Respond not allowed
- Respond ack -> Upsert incident
- Upsert incident -> Start investigation?
- Start investigation? (true) -> Orchestrate
- Start investigation? (false) -> ends

## Calls and called by

Calls: `02 orchestrator`, `14 slack-verify`, `17 settings`.

Called by: none (it is started by its trigger).

## Reads and writes

Writes `incidents` and `incident_events`. Reads `approvals.approvers` from the policy table. Replies to Slack through `response_url`.

## Failure behaviour

A request with a bad signature, or a command that does not parse, ends without a reply from this workflow. The workflow's Error Workflow is `10 error-handler`.
