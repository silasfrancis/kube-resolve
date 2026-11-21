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

## New thread after N hours (rotation)
A resolved incident only reopens (same thread) when the problem comes back within `incident.reopen_window_minutes`; later it is a new incident with its own thread. But an incident that stays open (an escalated one that keeps firing) or keeps flapping inside that window would keep one thread for days. `slack.thread_hours` stops that:
- When an incident has something new to post and its first message is **older than `slack.thread_hours` hours**, `18` posts a **new top-level message** for it (the same alert message `06 notify` builds, with the current status, plus a line saying the earlier history is in the previous thread) and the new events go into that new thread.
- The old thread gets a closing line pointing to the new message.
- A quiet incident gets no empty thread: rotation only happens when there is something new to post.
- `0` turns rotation off.
- The age is taken from the Slack timestamp of the first message, so no column is needed.

### Setting (workflow 17)
Add to the `slack` group of the `Values` node: `"thread_hours": 6`. In `Check and return` add:
```js
need('slack.thread_hours', v => Number.isInteger(v) && v >= 0 && v <= 720, 'must be an integer between 0 and 720 (0 = never start a new thread)');
```

### Changes in 06 notify
- `Execute Workflow Trigger`: add an optional input `new_thread` (type boolean).
- `Build Slack message`: paste `code/5-notify-blocks.js`. With `new_thread` true it forces `update` to false, so the `Post message` path runs, and `Store Slack ref` then replaces the incident's message ts with the new one.

## Nodes, in order

**Wiring: two branches start from `Settings`, and both run on every 15-second run.**
```
Every 15 seconds -> Settings -+-> Due rotations -> Any rotation? --true--> New thread message -> Close old thread   (ends)
                              |                                 \-false--> (nothing: this branch ends)
                              +-> Claim events -> Format thread replies -> Skip? -+-true------------------> Mark posted
                                                                                  \-false-> Post thread reply -success-> Mark posted
```
The rotation branch only handles incidents whose thread is old. Everything else is posted by the `Claim events` branch on every run, whether or not a rotation exists. Do **not** connect `Close old thread` to `Claim events`: with that wiring, a run where nothing is due would stop at `Any rotation?` and nothing would ever be posted.

| Node | Type | Configuration |
|---|---|---|
| `Every 15 seconds` | Schedule Trigger | interval 15 seconds |
| `Settings` | Execute Workflow | `17-settings`, the node must be named `Settings` (the parameters below read `$('Settings')`) |
| `Due rotations` | Postgres, Execute Query, credential `incident-store` | `sql/thread-rotate-due.sql`, Query Parameters `{{ [$('Settings').first().json.data.slack.thread_hours] }}`. Settings: **Always Output Data** on |
| `Any rotation?` | IF | `{{ $json.incident_id }}` is not empty. False output: nothing (the run goes on through the second branch below) |
| `New thread message` | Execute Workflow | `06 notify`, inputs `incident_id` = `{{ $json.incident_id }}`, `message_type` = `alert`, `new_thread` = `true`. Settings: On Error `Stop workflow` |
| `Close old thread` | Slack, Message, Send | Channel By ID `{{ $('Settings').first().json.data.slack.alerts_channel_id }}`; text `:arrow_heading_down: This incident is still active. New activity continues in a new message in this channel (threads start fresh every {{ $('Settings').first().json.data.slack.thread_hours }} hours).`; Options: Reply to a Message, timestamp `{{ $('Due rotations').item.json.old_ts }}`; Include Link to Workflow off |
| `Claim events` | Postgres, Execute Query, credential `incident-store` | `sql/thread-claim.sql`, Query Parameters `{{ [$('Settings').first().json.data.slack.thread_hours] }}`. **Execute Once** on. Wire it from `Settings` too, not from the rotation chain: rows of an incident that is due for rotation are skipped by the query itself and posted on the next run, into the new thread. No rows: the run stops here, which is the normal case |
| `Format thread replies` | Code, Run Once for All Items | `code/29-thread-format.js` |
| `Skip?` | IF | `{{ $json.skip }}` is true. True output goes straight to `Mark posted`. False output goes to `Post thread reply` |
| `Post thread reply` | Slack, Message, Send | Send To: Channel, By ID `{{ $('Settings').first().json.data.slack.alerts_channel_id }}` (the channel is a central setting; if it is ever changed, replies for incidents posted in the old channel fail and are given up after 5 attempts). Message Type: simple text message. Message Text `{{ $json.text }}`. Options: Reply to a Message, Message Timestamp `{{ $json.thread_ts }}`. Turn off "Include link to workflow". Settings: On Error `Continue (using error output)`; leave the error output unconnected |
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
- Rotation needs two runs: the first starts the new thread, the next (15 seconds later) posts the waiting events into it.
- The sentences are built from the stored detail. If a workflow starts writing a new kind of event, it appears in the thread only after `29-thread-format.js` learns it (an unknown row is marked posted and skipped).

## Test
1. `task db:migrate`.
2. Build the workflow, publish it.
3. `task demo`. The demo incident's thread shows its steps.
4. Click Approve from an account that is not an approver: a line says so.
5. `task dc -- exec -T postgres psql -U postgres -d incidents < workflows/sql/thread-stuck.sql` lists anything that never reached Slack.
