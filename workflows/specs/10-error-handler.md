# 10 error-handler

## Purpose

Reports failures of the automation itself. It is the Error Workflow of every other workflow. It records each failed production execution once in `system_errors` and posts a message to Slack.

## Trigger

Error Trigger. Set as the Error Workflow of every other workflow.

## Input and output

Input: the n8n error item (workflow, execution, message, last node). It carries no incident id. Output: none.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Error Trigger | Error Trigger | Receives the failure from n8n. It fires for production executions, not for test runs. |  |
| Format error | Code | Redacts and shortens the message and builds the values for the record and the Slack text, escaped so an error message cannot mention anyone or add a link. | `workflows/code/20-error-format.js` |
| Record error | Postgres | Inserts the failure into `system_errors`, unique per execution id. When the execution was already recorded no row comes back and the flow stops, so there is one Slack message per execution. | `workflows/sql/error-record.sql` |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Post to Slack | Slack | Posts the error message to the alerts channel. Continues on error. |  |

## Connections

- Error Trigger -> Format error
- Format error -> Record error
- Record error -> Settings
- Settings -> Post to Slack

## Calls and called by

Calls: `17 settings`.

Called by: none (it is started by its trigger).

## Reads and writes

Writes `system_errors`. Posts to Slack.

## Failure behaviour

This workflow has no Error Workflow of its own. The Slack post continues on error.
