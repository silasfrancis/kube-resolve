# Reliability (error handler, failure behaviour, metrics)

What n8n's Error Trigger gives us (checked in n8n's docs, not yet on your instance): the workflow id and name, the execution id and url,
the error message and stack, `lastNodeExecuted` and the mode. It does **not** give the input data, so it never knows the incident id.
That is why there are two paths:
- **Handled where the incident id is known** (`02` error outputs, step 3) writes an `error` event on that incident's timeline.
- **Unhandled failures** go to `10 error-handler`, which writes a `system_errors` row and posts to Slack. They are not tied to an incident.
Also from the docs: the Error Trigger only runs on automatic (production) executions, **never when you press Test**.

## Order of work (each step is small; test after each)

### 1. Apply the migration
Copy the files into the repo, then run `task stack:up` on the VM: the one-shot `migrate` service applies new files from `db/migrations` and exits
(check with `task dc -- logs migrate`). Check in DBeaver: `select count(*) from system_errors;` (0 or more) and `select * from metrics_summary_7d;` (one row).

### 2. Build `10 error-handler` (new workflow)
| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Error Trigger` | Error Trigger | nothing to set |
| 2 | `Format error` | Code, Run Once for All Items | paste `workflows/code/20-error-format.js` |
| 3 | `Record error` | Postgres | Execute Query, credential `incident-store`, query `workflows/sql/error-record.sql` (paste from the first line of real SQL). Query Parameters: `{{ [$json.workflow_id, $json.workflow_name, $json.execution_id, $json.execution_url, $json.last_node, $json.message, $json.mode, $json.incident_id] }}`. **Always Output Data must be OFF**: no row means "already recorded", and the flow stops there on purpose |
| 4 | `Post to Slack` | Slack | credential `slack-bot`, Send Message, channel = your alerts channel (by ID), Text `{{ $('Format error').first().json.text }}`. Settings: On Error = Continue |

Leave the **Error workflow** setting of `10` itself empty.

### 3. Point every workflow at it
In each of `01 02 03 04 05 06 07 08 09 11 13 14 15`: workflow menu (three dots), Settings, **Error workflow** = `10 error-handler`, Save, and publish again where n8n shows the badge.

### 4. `02 orchestrator`: record handled failures where the incident id is known
For `Diagnose` and `AI analyze` (both are now On Error = Continue, regular output):
1. Settings of the node: On Error = **Continue (using error output)**.
2. From the **error** output add a Postgres node (`Record diagnose error` / `Record AI error`): query `workflows/sql/error-event.sql`, Query Parameters
   `{{ [Number($('Execute Workflow Trigger').first().json.incident_id), 'diagnose', String($json.error?.message ?? $json.error ?? 'failed')] }}` (use `'ai-analyze'` for the other one).
3. Connect each of these new nodes to the same next node the success output goes to (`AI analyze` / `Notify update`). Always Output Data **on** so the flow carries on.
The rule stays: a failing AI, Slack or Loki must never stop the deterministic path.
Do the same for any other Execute Workflow node in `02` or `07` that is On Error = Continue and whose failure you want on the timeline.
*Unverified:* the shape of `$json.error` on an Execute Workflow error output. If the expression gives `undefined`, open the node's error output and tell me what the field is called.

### 5. `01 ingest`: do not lose an alert when Postgres is down
Today the `Alertmanager webhook` node answers **Immediately** (spec 01, node 1), so Alertmanager sees 200 even if the write to Postgres fails later, and the alert is not retried
(only the 4-hour repeat would bring it back). Change it so the answer is sent after the incident is stored:
1. `Alertmanager webhook`: Respond = **Using 'Respond to Webhook' Node**.
2. Add a `Respond OK` node (Respond to Webhook, respond with `No Data`, response code 200) right after `Upsert incident` (and after `Resolve incident` on the resolved branch), before `Needs orchestration?` / the end.
3. Anything that fails before `Respond OK` now returns an error to Alertmanager, which retries (the upsert uses the fingerprint, so a retry is harmless). The orchestrator still starts after the answer.
4. On the `Upsert incident` and `Resolve incident` Postgres nodes, open Options and set **Connection Timeout** to 5 seconds, so a database that is up but stuck fails fast instead of waiting (check that the option is there in your n8n version). A database that refuses the connection already fails within a second or two.
Watch the time: Alertmanager's webhook timeout is 10 seconds by default; the two pod lookups have 5 s timeouts. If you see timeouts in Alertmanager, shorten those two timeouts to 3000.
*Unverified:* that n8n answers an error (it should be 500) when the run fails before the Respond node (it should). Test it in step 7.

### 6. Audit the HTTP Request nodes (rule from the plan)
Every HTTP node needs a **Timeout** and a **bounded Retry On Fail**. Check: `01` GET pod, GET ReplicaSet; `03` K8s requests, Metrics requests; `08` Baseline, Restart; `09` Get deployment, Get alerts, Get restarts; `07`/`15` Tell the person.
- GET requests: Timeout 5000 to 10000, Retry On Fail on, Max Tries 2, Wait 1000.
- `Restart` (the PATCH): Timeout 10000, **Retry On Fail off** (one attempt; the action row and cooldown decide what happens next).
- Slack nodes: Retry On Fail on, Max Tries 2.

### 7. Break things on purpose (this is the test for the error handling)
| Break | Expect |
|---|---|
| New temporary workflow: Webhook (production URL) then Stop and Error; set its Error workflow to `10`; call it with curl | A Slack message from `10`, one row in `system_errors`. Call it twice: two executions, two rows |
| Break only the incident store: edit the `incident-store` credential and change the host to `postgres-x` (save), send the crashloop fixture to `01`, then put the host back. Do **not** stop the Postgres container: n8n keeps its own data in the same server, so n8n itself would fail and the test would prove nothing | `01` answers with an error (not 200) within a few seconds, so Alertmanager would retry; `10` records it in Slack but cannot write `system_errors` (it needs the same store): the known limit. Critical alerts still reach Slack through the fallback receiver |
| Stop Loki (or break the Loki URL) and run an incident | Evidence still saved, with `collection_error` rows for Loki; incident carries on |
| Wrong Gemini key in the credential | AI step `unavailable` (`auth_error`); Slack says so; decision continues |
| Restart n8n during an incident in `verifying` | After `escalation.stale_minutes` the sweeper `11` escalates it |

### 8. Metrics (read-only views, already in the migration)
`metrics_summary_7d` is one row for the last 7 days; `metrics_incident_times`, `metrics_incidents_daily`, `metrics_remediation` and `metrics_ai_daily` give the detail. Definitions are in the migration comments:
MTTA = alert created to first Slack alert message; MTTR = started to resolved; remediation success = succeeded / (succeeded + failed) for real (non dry-run) actions; AI failure rate = (invalid + unavailable) / attempts.
Their use in a Slack summary belongs to `12 reporting` (see `09b-reporting.md`). You can also query them in DBeaver.

## First-run checks (report the first one that behaves differently)
- Does `Error Trigger` fire for an unhandled failure (needs a production execution, not Test)?
- When a **sub-workflow** fails, do both the sub-workflow's and the parent's executions reach `10`? Expect up to two Slack messages for one fault (different execution ids, so two `system_errors` rows); that is acceptable. Tell me what you see.
- What does `$json.error` look like on the error output of an Execute Workflow node?
