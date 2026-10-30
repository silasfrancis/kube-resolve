# Workflow `03 diagnose` (Phase 3)

One workflow for every alert type. Its only input is `incident_id`; it loads the incident itself, and the alert type in
that row decides what is collected (the planner snippet branches on it). The orchestrator therefore does not need to
pass a type or route by type.

| Alert type | What happens |
|---|---|
| `CrashLoopBackOff`, `ImagePullBackOff`, `OOMKilled` | pod-centric evidence (pods, events, logs, workload, metrics, Loki) |
| `PodPending` | pod-centric evidence plus the nodes |
| `DeploymentUnavailable` | deployment, replica sets, events, pods, metrics, Loki |
| `PVCPending` | the PVC, its events, the namespace pods, metrics |
| anything else (node alerts until Phase 8) | the planner throws "no diagnose plan for alert type ...". The orchestrator's `Diagnose` node is set to continue on error, so the incident still gets its alert message |

When one type later needs different steps (the node diagnoser in Phase 8), add a Switch right after `Load incident` in this
workflow: the shared path stays as it is and the new type gets its own branch. The orchestrator does not change.

## Nodes (exact names; the snippets look them up)

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | field `incident_id` (Number) |
| 2 | `Load incident` | Postgres | Execute Query, credential `incident-store`, query `workflows/sql/diagnose-load.sql`, Query Parameters `{{ [$json.incident_id] }}` |
| 3 | `Plan requests` | Code, Run Once for All Items | paste `workflows/code/6-diagnose-plan.js` |
| 4a | `Only Kubernetes` | Filter | `{{ $json.target }}` is equal to `k8s` |
| 4b | `Only metrics` | Filter | `{{ $json.target }}` is equal to `metrics` |
| 5a | `K8s requests` | HTTP Request | after 4a. GET, URL `{{ $json.url }}`. Authentication: Generic Credential Type, Header Auth, credential `k8s-diagnose`. Options: Response Format **Autodetect**, Include Response Headers and Status **on**, Never Error **on**, Timeout `8000`, Batching: Items per Batch `6`, Batch Interval `0`. Settings: Retry On Fail on (Max Tries 2, Wait 1000), On Error **Continue (regular output)** |
| 5b | `Metrics requests` | HTTP Request | after 4b. Same options, **no authentication** (the ServiceAccount token must never be sent to Prometheus or Loki) |
| 6 | `Merge` | Merge | Mode Append, 2 inputs (5a and 5b) |
| 7 | `Build evidence` | Code, Run Once for All Items | paste `workflows/code/7-diagnose-evidence.js` |
| 8 | `Save evidence` | Postgres | Execute Query, `incident-store`, query `workflows/sql/evidence-insert.sql`, Query Parameters `{{ [$json.incident_id, JSON.stringify($json.rows), JSON.stringify($json.event_detail)] }}` |
| 9 | `Return` | Code, Run Once for All Items | see below |

`Return` (the usual envelope):
```js
const b = $('Build evidence').first().json;
return [{ json: { ok: true, data: { incident_id: b.incident_id, evidence_ids: $input.first().json.evidence_ids,
  likely_category: b.likely_category, hint_codes: b.hints.map((h) => h.code), partial: b.partial }, error: null } }];
```

The architecture plan shows one sub-workflow per alert type and parallel HTTP nodes. This design uses a single workflow because the nodes and code would be identical in every copy, and one HTTP node per credential. The planner emits one item per request, the node runs them in batches of 6, and `Build evidence` pairs each
response with its request again.

## What is collected, by alert type

| Evidence (kind) | Crash-loop types | PodPending | DeploymentUnavailable | PVCPending |
|---|---|---|---|---|
| `pod_status` per pod (max 3): phase, conditions, container states, last termination, resources, volume names; never env | yes | yes | no | no |
| `events` per pod (and per Deployment or PVC) | pods | pods | deployment and pods | pvc |
| `logs_current` and `logs_previous` per pod | `CrashLoopBackOff`, `OOMKilled` only | no | no | no |
| `namespace_pods`: every pod grouped by workload, which workloads are unhealthy | yes | yes | yes | yes |
| `deployment` and `replicasets` (revision history, images) | yes | yes | yes | no |
| `nodes` (Ready, pressure, allocatable) | no | yes | no | no |
| `pvc` | no | no | no | yes |
| `metric` (Prometheus) | restarts, last-terminated, waiting, alerts firing; `OOMKilled` adds memory used and limit | same as crash-loop | unavailable, restarts, waiting, alerts firing | pvc phase, alerts firing |
| `loki_logs` (last 30 minutes, workload pods) | yes | yes | yes | no |
| `collection_error` | one row per request that failed | | | |
| `hints` | always one row | | | |

`hints` are deterministic findings read from the evidence, no AI: `oom_killed`, `image_pull_failed`, `container_config_error`,
`app_crash`, `unschedulable`, `insufficient_resources`, `pvc_unbound`, `pvc_pending`, `storageclass_missing`, `mount_failed`,
`probe_failing`, `progress_deadline_exceeded`, `recent_rollout` (with the image change), `replicas_unavailable`,
`restarts_increasing`, `memory_near_limit`, `node_not_ready`, `multiple_workloads_unhealthy`, and weak signals from logs
(`log_config_signal`, `log_crash_signal`, `log_dependency_signal`). Each has a category from the AI schema
(`app_error | config | scheduling | storage | resource | deployment | unknown`). Strong findings (read from Kubernetes
status fields) are listed before weak ones (logs, metrics). Phase 6 gives these rows to Gemini and policy can use them.

## Behaviour on failure
- A failed request never stops the run. It becomes a `collection_error` row and the outcome event says `partial: true`.
- A pod that no longer exists (404) is stored as `{ missing: true }`. Logs that cannot be read yet (400, for example
  no previous container) are stored as `{ available: false, reason }`. Neither counts as an error.
- If nothing can be reached, one `hints` row with category `unknown` is still stored.
- Logs and Loki lines carry `untrusted: true`. They are data for a reader, never instructions.

## Known limits
- Logs are requested without a container name: single-container pods work, multi-container pods answer 400 and are stored as unavailable.
- `n8n-diagnose` can only read the `workloads` namespace (plus nodes). Anything else is stored as a collection error.
- Loki queries assume the Alloy labels `namespace` and `pod`; the PromQL assumes kube-state-metrics series from the chart.
- At most 3 pods are examined one by one; the namespace pod list covers the others.

## First-run checks (n8n 2.43.5, not run yet)
1. The `$('Plan requests').itemMatching(index)` pairing in `Build evidence` returns the request for every response. If a
   row shows `could not match response to request` in `errors`, the pairing through Filter and Merge needs a change.
2. `Merge` in Append mode still fires when one side has items and the other has none.
3. HTTP nodes with Never Error expose `statusCode` and `body` (as in `01 ingest`), and text responses (pod logs) arrive as a string in `body`.
4. The Postgres node accepts the three-element Query Parameters array.
5. HTTPS to `kube-resolve-control-plane:6443` works from n8n (this was `task cluster:api-check`).
6. Prometheus (`:30090`) and Loki (`:30310`) answer from the n8n container.
