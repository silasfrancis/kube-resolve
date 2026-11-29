# 18 thread-sync

## Purpose

Mirrors the incident timeline into Slack. Every 15 seconds it posts each new timeline row as a plain sentence in a thread under the incident's alert message, and starts a fresh thread for an incident whose first message is older than `slack.thread_hours`.

## Trigger

Schedule Trigger, every 15 seconds. Set it not to save successful executions.

## Input and output

Input: none. Output: Slack thread replies and `slack_posted_at` marks on `incident_events`.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Every 15 seconds | Schedule Trigger | Schedule trigger. |  |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Due rotations | Postgres | Finds incidents with something new to post whose first message is older than `slack.thread_hours`. | `workflows/sql/thread-rotate-due.sql` |
| Claim events | Postgres | Claims unposted timeline rows with a two-minute lease (`FOR UPDATE SKIP LOCKED`), at most five attempts each, skipping incidents due for rotation. | `workflows/sql/thread-claim.sql` |
| Any rotation? | IF | True when there is a rotation due. |  |
| Format thread replies | Code | Turns the claimed rows into one reply per incident: investigation, evidence, AI diagnosis with its reasoning, decision, approval, action, verification, escalation, errors. Flags replies that need a person to act with `broadcast`. | `workflows/code/29-thread-format.js` |
| New thread message | Execute Workflow | Calls `06 notify` with `new_thread` so a new top-level message replaces the stored one. |  |
| Skip? | IF | True when there is nothing to post: goes to Mark posted. False posts. |  |
| Close old thread | Slack | Posts a closing line in the old thread. |  |
| Mark posted | Postgres | Marks the posted timeline rows as posted. | `workflows/sql/thread-mark.sql` |
| Post thread reply | Slack | Posts the reply in the thread under the incident's message. The Slack node's "Also send to channel" option can use the `broadcast` value; it is not set in the shipped export. On error the error output is used. |  |
| Stop and Error | Stop and Error | Raises the Slack error so the failure is visible in `10 error-handler`. |  |

## Connections

- Every 15 seconds -> Settings
- Settings -> Due rotations
- Settings -> Claim events
- Due rotations -> Any rotation?
- Claim events -> Format thread replies
- Any rotation? (true) -> New thread message
- Any rotation? (false) -> ends
- Format thread replies -> Skip?
- New thread message -> Close old thread
- Skip? (true) -> Mark posted
- Skip? (false) -> Post thread reply
- Post thread reply -> Mark posted
- Post thread reply (error output) -> Stop and Error

## Calls and called by

Calls: `06 notify`, `17 settings`.

Called by: none (it is started by its trigger).

## Reads and writes

Reads and updates `incident_events`; reads `incidents`. Posts to Slack. Uses `slack.alerts_channel_id` and `slack.thread_hours`.

## Failure behaviour

A reply that fails is retried on later runs up to five times; a stuck claim expires after two minutes. The workflow's Error Workflow is `10 error-handler`.
