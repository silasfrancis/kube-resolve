# 07 approval-callback

## Purpose

Handles a click on Approve or Reject. It verifies the Slack signature, answers Slack within its three seconds, checks the click, and decides it in one SQL statement. An approval starts the action; a rejection changes nothing; a refused click gets a private explanation.

## Trigger

Webhook `POST /webhook/slack-approval` (Slack interactivity URL, raw body kept for the signature).

## Input and output

Input: a Slack interactivity request. Output: HTTP 200 (or 401 for a bad signature), then work continues after the answer.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Webhook | Webhook | Receives the Slack request with the raw body. |  |
| Raw body to text | Extract From File | Converts the raw body to text so the signature can be checked byte for byte. |  |
| Verify signature | Execute Workflow | Calls `14 slack-verify` with the body, timestamp and signature headers. |  |
| Signature ok? | IF | True continues; false goes to Respond 401. |  |
| Respond 200 | Respond to Webhook | Answers Slack immediately with 200, then the workflow keeps running. |  |
| Respond 401 | Respond to Webhook | Answers 401 `bad signature`. |  |
| Parse click | Code | Parses the form payload into decision (approve or reject), approval id, incident id and user. Refuses anything that is not one of the two buttons. | `workflows/code/15-slack-approval-parse.js` |
| Our button? | IF | True for a valid click on one of our buttons; anything else ends quietly. |  |
| Decide | Postgres | Records the decision in one statement on a locked approval row: unknown approval, not an approver, already decided, expired and incident not waiting are refused; otherwise approved or rejected. | `workflows/sql/approval-decide.sql` |
| Outcome? | Switch | Routes on the outcome: approved, rejected, or anything else (refused). |  |
| Notify approved | Execute Workflow | Calls `06 notify` so the message shows who approved. |  |
| Notify rejected | Execute Workflow | Calls `06 notify` so the message shows the rejection. |  |
| Refusal text | Code | Builds the private explanation for a refused click. |  |
| Remediate | Execute Workflow | Calls `16 remediate` with the approved action, the approval id and the Slack user. Continues on error. |  |
| Has reply URL? | IF | True when Slack gave a `response_url`. |  |
| Notify result | Execute Workflow | Calls `06 notify` with the result of the action. |  |
| Tell the person | HTTP Request | Posts the private (ephemeral) explanation to Slack's `response_url`. Continues on error. |  |
| Expired? | IF | True when the refusal reason is `expired`. |  |
| Notify expired click | Execute Workflow | Calls `06 notify` so the message shows the approval expired. |  |

## Connections

- Webhook -> Raw body to text
- Raw body to text -> Verify signature
- Verify signature -> Signature ok?
- Signature ok? (true) -> Respond 200
- Signature ok? (false) -> Respond 401
- Respond 200 -> Parse click
- Parse click -> Our button?
- Our button? (true) -> Decide
- Our button? (false) -> ends
- Decide -> Outcome?
- Outcome? (approved) -> Notify approved
- Outcome? (rejected) -> Notify rejected
- Outcome? (fallback: refused) -> Refusal text
- Notify approved -> Remediate
- Refusal text -> Has reply URL?
- Remediate -> Notify result
- Has reply URL? (true) -> Tell the person
- Has reply URL? (false) -> ends
- Tell the person -> Expired?
- Expired? (true) -> Notify expired click
- Expired? (false) -> ends

## Calls and called by

Calls: `06 notify`, `14 slack-verify`, `16 remediate`.

Called by: none (it is started by its trigger).

## Reads and writes

Writes `approvals`, `incidents` and `incident_events`, and (through `16`) `actions`. Posts to Slack.

## Failure behaviour

A bad signature answers 401 and does nothing. Parallel clicks produce exactly one decision. This workflow stays open while the action and verification run, which can take minutes. The workflow's Error Workflow is `10 error-handler`.
