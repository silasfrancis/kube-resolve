# Phase 9b: `12 reporting` (daily and weekly Slack summary)

Needs `17 settings` from Phase 9a (the `Settings` node below calls it). The numbers come from the same incident store as
the `metrics_*` views, with the look-back window as a parameter: 1 day for the daily report, 7 days for the weekly one.
No Gemini: the report is plain text built from SQL, so it spends no AI quota. It posts to the alerts channel
(`slack.alerts_channel_id` in `17`).

## Workflow `12 reporting` (new)

| # | Node (exact name) | Type | Settings |
|---|---|---|---|
| 1 | `Daily 09:00` | Schedule Trigger | Trigger Interval *Days*, Days Between Triggers 1, Trigger at Hour 9, Minute 0 |
| 2 | `Daily window` | Edit Fields (Set) | one field: `days`, type Number, value `1` (output only this field) |
| 3 | `Weekly Monday 09:05` | Schedule Trigger | Trigger Interval *Weeks*, Weeks Between Triggers 1, Trigger on Weekdays *Monday*, Hour 9, Minute 5 |
| 4 | `Weekly window` | Edit Fields (Set) | one field: `days`, type Number, value `7` |
| 5 | `Load summary` | Postgres | credential `incident-store`, Execute Query, query = `workflows/sql/report-summary.sql` (paste from `with p as`, not the comment header), Query Parameters `{{ [$json.days] }}`. Both `Daily window` and `Weekly window` connect to this node |
| 6 | `Settings` | Execute Workflow | workflow `17 settings`, Wait for Sub-Workflow Completion on |
| 7 | `Build report` | Code, Run Once for All Items | paste `workflows/code/28-report-format.js` |
| 8 | `Post to Slack` | Slack | credential `slack-bot`, Resource Message, Operation Send, Send To Channel By ID `{{ $('Settings').first().json.data.slack.alerts_channel_id }}`, Text `{{ $('Build report').first().json.text }}` (expression mode). Leave On Error at its default: a failed post should fail the run so `10` records it in `system_errors`, and the next report counts it |

Workflow settings: Error Workflow = `10 error-handler`. Times follow the n8n instance time zone (`GENERIC_TIMEZONE`, from `TZ` in
the Compose file, UTC if `TZ` is empty). On Monday you get two messages, five minutes apart. A quiet day still posts (all
zeros, times shown as `n/a`); that is on purpose, it also shows the reporting job is alive. Add a Sticky Note: input none;
output a Slack message; failure: a failed run reaches `10`.

## What the message contains

Incidents in the window (resolved, escalated), open now and waiting for approval now, average time to notify (MTTA) and to
resolve (MTTR), real actions succeeded and failed, dry runs and actions stopped by a guard (listed, never counted as
success), AI attempts and failures, workflow errors, the three most frequent alert types, and the Grafana link.

## Checks

I ran `report-summary.sql` against your three migrations in an in-process Postgres with sample rows, and the weekly numbers
were identical to `metrics_summary_7d` for every column that view has. I also ran the formatter on sample rows. I have not
run the n8n nodes themselves, so:

1. Do not publish yet. Run `12` by hand (Execute workflow, starting from `Daily 09:00`, then from `Weekly Monday 09:05`). A message
   must arrive in the alerts channel.
2. In DBeaver run `select * from metrics_summary_7d;` and compare with the weekly message: incidents, resolved, escalated,
   MTTA, MTTR, actions succeeded and failed, AI attempts and failures, and workflow errors should match. If one differs, tell me which.
3. If `Load summary` shows counts as text, that is fine (`Build report` converts them). If the expression `$json.days` is empty,
   the `Set` node did not output `days` as a number.
4. Publish `12` when 1 and 2 are right. It then runs by itself at 09:00 and 09:05 on Mondays.

## Not in this step

No separate reports channel (it would be one more key in `17`), and no AI narrative (the plan's optional extra): the numbers are the point.
