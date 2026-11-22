# `17 settings` (one place for the shared, non-secret values)

Before: the Kubernetes API URL was typed into five Code snippets and four HTTP nodes, the Prometheus and Loki URLs into
two, the cluster name and reopen window into two, the Slack channel and Grafana URL into `06 notify` and `10 error-handler`.
After: all of them live in one workflow, `17 settings`, and every other workflow asks it once, right after its trigger.
Change a URL there and nothing else needs editing.

Not a secret manager. Tokens, signing secrets and API keys stay in n8n credentials: values in a Set node appear in
execution history and in the workflow exports that go to Git. Approver member IDs stay in `policy.approvals.approvers`
(one source of truth, not two). The rules for what may be done (cooldowns, the rollback age limit, replica bounds, approval expiry, the verify window) are in `policy.yaml`, because the database guards read them there; `docs/configuration.md` lists where every value lives. The diagnosis thresholds (CPU and memory share, the recent-rollout window, log and event limits) are in the `diagnosis` group below.

## 1. Build `17 settings` (new workflow)

| # | Node (exact name) | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | no input fields (if n8n asks for an input data mode, choose "Accept all data") |
| 2 | `Values` | Edit Fields (Set) | Mode **JSON**, JSON Output = the block below, "Include Other Input Fields" off |
| 3 | `Check and return` | Code, Run Once for All Items | paste `workflows/code/27-settings-check.js` (it checks the keys it knows and lets any extra key through, so adding a setting later needs no change to it) |

JSON for `Values` (replace the two marked values with the ones already in your `Build Slack message` node of `06 notify`):

```json
{
  "cluster":    { "name": "kube-resolve", "api_url": "https://kube-resolve-control-plane:6443" },
  "prometheus": { "url": "http://kube-resolve-control-plane:30090" },
  "loki":       { "url": "http://kube-resolve-control-plane:30310" },
  "incident":   { "reopen_window_minutes": 30 },
  "diagnosis":  { "lookback_minutes": 30, "recent_rollout_minutes": 30, "cpu_near_limit_ratio": 0.8, "memory_near_limit_ratio": 0.9, "max_pods": 3, "log_tail_lines": 200, "max_log_lines": 100, "max_log_bytes": 8000, "max_events": 15 },
  "slack":      { "alerts_channel_id": "REPLACE with your real channel ID" },
  "urls":       { "grafana_public": "REPLACE with your real Grafana URL", "prometheus_public": "" }
}
```

Workflow settings: Error Workflow = `10 error-handler`. Add a Sticky Note: input none; output `{ ok, data, error }` with the
groups above; failure: throws `settings invalid: <names>` and the caller fails with it. `cluster.name` and
`incident.reopen_window_minutes` are "change with care": the cluster name is part of every fingerprint, so changing it makes
the open incidents look like new ones. `urls.prometheus_public` is optional and unused until `12 reporting`.

## 2. Add the `Settings` node to each workflow

In each row add an **Execute Workflow** node named exactly `Settings` (workflow `17 settings`, Wait for Sub-Workflow
Completion **on**). An Execute Workflow node replaces `$json` for the next node, so the row also lists the one expression
that must change. Do them one at a time, in this order, and run each once before the next.

| Order | Workflow | Put `Settings` | Edit the next node | Paste / change |
|---|---|---|---|---|
| 1 | `06 notify` | after `Execute Workflow Trigger` | `Load incident` Query Parameters: `{{ [$('Execute Workflow Trigger').item.json.incident_id] }}` | paste `5-notify-blocks.js` into `Build Slack message` (no more `SLACK_CHANNEL_ID` / `GRAFANA_URL` at the top) |
| 2 | `03 diagnose` | after `Execute Workflow Trigger` | `Load incident` Query Parameters: `{{ [$('Execute Workflow Trigger').item.json.incident_id] }}` | paste `6-diagnose-plan.js` into `Plan requests` |
| 3 | `15 slack-investigate` | between `Signature ok?` (true) and `Parse command` | none (`Parse command` reads `Raw body to text` by name) | paste `16-investigate-parse.js` |
| 4 | `08 remediate-restart` | after `Execute Workflow Trigger` | `Request action` Query Parameters: `{{ [$('Execute Workflow Trigger').item.json.incident_id, 'restart', '{}', $('Execute Workflow Trigger').item.json.requested_by ?? 'policy', $('Execute Workflow Trigger').item.json.approval_id ?? ''] }}` | paste `9-remediate-restart-request.js` |
| 5 | `08 remediate-scale` | after `Config` | none (`Load target` already reads the trigger by name) | paste `21-remediate-scale-plan.js`; `Read deployment` URL: `{{ $('Settings').first().json.data.cluster.api_url + '/apis/apps/v1/namespaces/' + encodeURIComponent($json.namespace) + '/deployments/' + encodeURIComponent(String($json.workload).split('/')[1]) }}` |
| 6 | `08 remediate-rollback` | after `Execute Workflow Trigger` | none (`Load target` already reads the trigger by name) | paste `24-remediate-rollback-plan.js`; `Read deployment` URL as in row 5; `Read replicasets` URL: `{{ $('Settings').first().json.data.cluster.api_url + '/apis/apps/v1/namespaces/' + encodeURIComponent($('Load target').item.json.namespace) + '/replicasets' }}` |
| 7 | `09 verify` | after `Config` (so `Config` then `Settings` then `Load verify context`) | none (`Load verify context` already reads the trigger by name) | paste `11-verify-init.js` into `Init loop` |
| 8 | `10 error-handler` | after `Record error`, before `Post to Slack`; Settings: On Error = **Continue** | none (`Post to Slack` reads `Format error` by name) | `Post to Slack` channel (By ID): `{{ $('Settings').first().json.data.slack.alerts_channel_id }}` |
| 9 | `01 ingest` | between `Alertmanager webhook` and `Validate and split` | none, `1-validate-split.js` now reads the webhook by name | paste `1-validate-split.js` and `4-build-record.js`; `GET pod` URL: `{{ $('Settings').first().json.data.cluster.api_url }}/api/v1/namespaces/{{ $json.namespace }}/pods/{{ $json.pod }}`; `GET ReplicaSet` URL: `{{ $('Settings').first().json.data.cluster.api_url }}/apis/apps/v1/namespaces/{{ $json.namespace }}/replicasets/{{ $json.rs_name }}` |

`01` goes last because it is the front door. `15` answers Slack within 3 seconds and now makes one more sub-workflow call
before it answers (a few tens of milliseconds, but watch the first real `/investigate`).

## 2b. The `diagnosis` group
Optional. Every key may be left out: the snippet then uses the default in the table. `Check and return` rejects a value outside its range (`Settings invalid: diagnosis.<key>: ...`), and a snippet that still gets a bad value falls back to its default.

| Key | Default | Range | What it does | Read by |
|---|---|---|---|---|
| `lookback_minutes` | 30 | 5 to 240 | window for the restart count and the logs | `03 diagnose`, `Plan requests` |
| `recent_rollout_minutes` | 30 | 1 to 1440 | a revision this young counts as a recent rollout (hint `recent_rollout`) | `03 diagnose`, `Build evidence` |
| `cpu_near_limit_ratio` | 0.8 | 0.1 to 1 | a pod at or above this share of its CPU limit is saturated (hint `cpu_near_limit`, cause `cpu`) | `Build evidence` |
| `memory_near_limit_ratio` | 0.9 | 0.1 to 1 | a pod above this share of its memory limit is near it (hint `memory_near_limit`, cause `memory`) | `Build evidence` |
| `max_pods` | 3 | 1 to 10 | pods investigated one by one | `Plan requests` |
| `log_tail_lines` | 200 | 20 to 2000 | lines read from each pod's log | `Plan requests` |
| `max_log_lines` | 100 | 10 to 1000 | log lines asked from Loki and kept | `Plan requests`, `Build evidence` |
| `max_log_bytes` | 8000 | 1000 to 100000 | size cap of one stored log | `Build evidence` |
| `max_events` | 15 | 1 to 100 | Kubernetes events kept | `Build evidence` |

Two values depend on others, so change them together:
- `cpu_near_limit_ratio` should not be higher than the threshold of the `KRHighCPU` alert in `k8s/manifests/monitoring/alert-rules.yaml` (0.8). Otherwise the alert fires, the diagnosis does not see saturation, and the cause becomes `unknown`.
- `recent_rollout_minutes` (is this a rollout?) and `max_change_age_minutes` in `policy.yaml` (how old a rollout may be and still be rolled back, 60) are different questions. A rollout older than `recent_rollout_minutes` is no longer treated as the cause of a crash.

After editing `Values` in `17 settings`, nothing else needs pasting: the next diagnosis picks the new numbers up.

## 3. Failure behaviour

- `17` throws on a missing or malformed value, naming it. The caller fails, and its Error Workflow (`10`) records and posts it.
- `01`: a failing `Settings` call answers Alertmanager with an error only if spec step 5 of `07-reliability.md` is applied (the
  `Respond OK` node after `Upsert incident`). If `01` still answers Immediately, the alert is lost until Alertmanager notifies
  again (`repeat_interval` 4h). Check that before relying on the retry.
- `10` itself: if `17` is the thing that broke, `10` still records the error in `system_errors` but cannot post to Slack.
- Nothing falls back to a built-in default. A guessed URL that points at the wrong cluster is worse than a failed run.

## 4. First-run checks (these depend on n8n behaviour I have not seen run)

1. Execute `17 settings` by hand: `Check and return` shows `ok: true` and the data. Then blank `loki.url`, run again: it must
   fail with `settings invalid: loki.url: missing`. Restore it.
2. The Set node's JSON mode may label things slightly differently in your n8n version; the goal is one output item whose JSON is the block above.
3. `$('Settings')` must resolve inside the branches of `01` (`GET pod`, `GET ReplicaSet`) and in the loop of `09`. If an
   expression says the node "hasn't been executed", tell me which node.
4. Run each changed workflow the way you already test it. Evidence rows in `03` must not all be `collection_error`.

## 5. Tests

Existing unit tests keep working: `tests/unit/_settings.js` is a shared fake of what `17` returns, and the eight test files
that run the changed snippets wrap their fake `$` with it. No new tests. `ai/eval/build-cases.js` got the same wrapper; the
eval cases it builds are byte-identical to the committed ones.
