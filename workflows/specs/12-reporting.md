# 12 reporting

## Purpose

Posts a daily and a weekly summary to the alerts channel, built from the database. It spends no AI quota.

## Trigger

Two Schedule Triggers: daily at 09:00 and Monday at 09:05, in the n8n time zone.

## Input and output

Input: none. Output: a Slack message.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Daily 09:00 | Schedule Trigger | Schedule trigger. |  |
| Weekly Monday 09:05 | Schedule Trigger | Schedule trigger. |  |
| Daily window | Edit Fields | Sets the window to 1 day. |  |
| Weekly window | Edit Fields | Sets the window to 7 days. |  |
| Load summary | Postgres | Runs the summary query for the window: incidents, resolved, escalated, open, waiting for approval, average time to notify and to resolve, actions succeeded, failed, dry-run and skipped, AI attempts and failures, workflow errors, most frequent alerts. | `workflows/sql/report-summary.sql` |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Build report | Code | Formats the row as a Slack message with a Grafana link. | `workflows/code/28-report-format.js` |
| Post to Slack | Slack | Posts the message to the alerts channel. |  |

## Connections

- Daily 09:00 -> Daily window
- Weekly Monday 09:05 -> Weekly window
- Daily window -> Load summary
- Weekly window -> Load summary
- Load summary -> Settings
- Settings -> Build report
- Build report -> Post to Slack

## Calls and called by

Calls: `17 settings`.

Called by: none (it is started by its trigger).

## Reads and writes

Reads the incident store and the metrics views. Posts to Slack. Uses `slack.alerts_channel_id` and `urls.grafana_public` from `17 settings`.

## Failure behaviour

A failed run is reported by `10 error-handler`; the next schedule runs normally. The workflow's Error Workflow is `10 error-handler`.
