# 17 settings

## Purpose

The one place for shared values: the cluster, Prometheus and Loki addresses, the Slack channel, public URLs and diagnosis tuning. Workflows read it through an Execute Workflow node named `Settings`. It holds no secrets; tokens stay in credentials and approvers stay in the policy.

## Trigger

Execute Workflow, from `01`, `03`, `06`, `08`, `09`, `10`, `12`, `15` and `18`.

## Input and output

Input: none (passes through). Output: `{ ok, data, error }` with the values below.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Takes no inputs and passes through. |  |
| Values | Edit Fields | Edit Fields node holding the values as JSON: `cluster` (`name`, `api_url`), `prometheus.url`, `loki.url`, `incident.reopen_window_minutes`, `diagnosis` (optional tuning), `slack` (`alerts_channel_id`, `thread_hours`), `urls` (`grafana_public`, `prometheus_public`). |  |
| Check and return | Code | Validates the values (URLs without a trailing slash, a lowercase cluster name, a valid channel ID, numeric ranges) and throws with a clear message when one is missing or malformed. Extra keys pass through. | `workflows/code/27-settings-check.js` |

## Connections

- Execute Workflow Trigger -> Values
- Values -> Check and return

## Calls and called by

Calls: nothing.

Called by: `01 ingest`, `03 diagnose`, `06 notify`, `08 remediate-restart`, `08 remediate-rollback`, `08 remediate-scale`, `09 verify`, `10 error-handler`, `12 reporting`, `15 slack-investigate`, `18 thread-sync`.

## Reads and writes

Nothing outside the workflow.

## Failure behaviour

A bad value throws, so the calling workflow fails visibly instead of running with wrong addresses. The workflow's Error Workflow is `10 error-handler`.
