# 18 thread-sync: the incident thread in Slack

**What it does:** every row that lands in `incident_events` is posted once, as a plain sentence, in a reply to the incident's first Slack message. The thread is the readable history of the incident: from the alert to the resolution, and everything in between, including failures and refused clicks.

**Why a poller and not a call in every workflow:** all workflows already write their steps to `incident_events` (that is the audit trail). Reading that one table means nothing can happen without showing up, no workflow has to be edited, and a workflow that forgets to notify is impossible. The cost is a delay of up to the polling interval (15 seconds).

The first message (the alert, with evidence, decision and approval buttons) is unchanged: `06 notify` still posts it and edits it in place, so it always shows the current status. The thread below it is the history.

## Needs
- Migration `20261118000000_incident_event_slack_thread.sql` (`task db:migrate`). It adds `slack_posted_at`, `slack_claimed_at`, `slack_attempts` to `incident_events` and marks all existing rows as already posted.
- The Slack credential `06 notify` uses. The bot is already in the channel; replying in a thread needs no new scope.

## Settings
- Name `18-thread-sync`. Error Workflow: `10-error-handler`.
- **Save successful production executions: do not save** (a run every 15 seconds would fill the execution history). Failed runs are still saved.
- Active (published). Only the schedule triggers it; it exposes no webhook.

## Nodes, in order
| Node | Type | Configuration |
|---|---|---|
| `Every 15 seconds` | Schedule Trigger | interval 15 seconds |
| `Claim events` | Postgres, Execute Query, credential `incident-store` | `sql/thread-claim.sql`, no parameters. No rows: the run stops here, which is the normal case |
| `Format thread replies` | Code, Run Once for All Items | `code/29-thread-format.js` |
| `Skip?` | IF | `{{ $json.skip }}` is true. True output goes straight to `Mark posted`. False output goes to `Post thread reply` |
| `Post thread reply` | Slack, Message, Send | Send To: Channel, By ID `{{ $json.channel }}`. Message Type: simple text message. Message Text `{{ $json.text }}`. Options: Reply to a Message, Message Timestamp `{{ $json.thread_ts }}`. Turn off "Include link to workflow". Settings: On Error `Continue (using error output)`; leave the error output unconnected |
| `Mark posted` | Postgres, Execute Query, credential `incident-store` | `sql/thread-mark.sql`, Query Parameters `{{ [JSON.stringify($('Format thread replies').item.json.event_ids)] }}` |

If the Slack post fails, `Mark posted` does not run for that incident. Its rows stay claimed for 2 minutes and are then retried, at most 5 times. After 5 attempts a row is left alone; `sql/thread-stuck.sql` lists such rows.

`broadcast` in the formatter output is true for replies a person must act on (escalated, action failed). Leave it unused at first. If you want those to also appear in the channel, the Slack node needs its "also send to channel" option (check your node version), or an HTTP Request to `chat.postMessage` with `reply_broadcast: true`.

## What each timeline row becomes
| Timeline row | Thread line |
|---|---|
| `alert_update` | alert still firing / alert cleared |
| `state_change` to `investigating` | investigation started |
| `state_change` to `awaiting_approval` | approval requested, with the expiry time |
| `state_change` to `escalated` | escalated, with the reason (broadcast) |
| `state_change` to `resolved` | resolved, with the reason |
| `state_change` `resolved` to `new` | reopened |
| `outcome` diagnose | evidence collected, and what could not be collected |
| `outcome` ai-analyze | the AI hypothesis with its own words: what it thinks is wrong, why, and the evidence it cites (quoted, shortened); or that its answer could not be used, with the validator's reason |
| `decision` from `05 policy` | the decision with its reasons; for no action, the next step is a person |
| `decision` by a person | approved, rejected, or refused (not on the approver list, already decided, expired, ...) |
| `action` | requested, started, refused (with the reason in words), finished, failed |
| `outcome` verify | recovered after N min, or not recovered with the failed checks |
| `error` | the step or workflow that failed, with the execution id |
| `notification` | not posted (it only records that a Slack message was sent) |

## Known gaps
- Things that happen **before an incident exists** are not in any thread: an unauthorized `/investigate`, a bad Slack signature, a rejected webhook. They have no incident row and no timeline.
- Rows of an incident wait until its first message exists, then appear in order right after it.
- The sentences are built from the stored detail. If a workflow starts writing a new kind of event, it appears in the thread only after `29-thread-format.js` learns it (an unknown row is marked posted and skipped).

## Test
1. `task db:migrate`.
2. Build the workflow, publish it.
3. `task demo`. The demo incident's thread shows its steps.
4. Click Approve from an account that is not an approver: a line says so.
5. `task dc -- exec -T postgres psql -U postgres -d incidents < workflows/sql/thread-stuck.sql` lists anything that never reached Slack.
