# 13 config

## Purpose

Returns the policy. Other workflows call it instead of reading the database themselves.

## Trigger

Execute Workflow, from `04`, `05`, `08 scale`, `09` and `11`.

## Input and output

Input: none (passes through). Output: `{ ok, data: { policy }, error }`, where `policy` holds one entry per policy heading.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Takes no inputs and passes through. |  |
| Load policy | Postgres | Reads the rows of `policy_config` for the application `kube-resolve`. | `workflows/sql/config-load.sql` |
| Return | Code | Returns the policy in the envelope. |  |

## Connections

- Execute Workflow Trigger -> Load policy
- Load policy -> Return

## Calls and called by

Calls: nothing.

Called by: `04 ai-analyze`, `05 policy`, `08 remediate-scale`, `09 verify`, `11 escalation-timer`.

## Reads and writes

Reads `policy_config`.

## Failure behaviour

With no rows the policy is empty and the callers fail closed (report only). The workflow's Error Workflow is `10 error-handler`.
