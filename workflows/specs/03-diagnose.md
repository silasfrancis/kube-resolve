# 03 diagnose

## Purpose

Collects read-only evidence about an incident from the Kubernetes API, Prometheus and Loki, redacts it, derives deterministic findings, and stores everything. It never changes the cluster. One workflow serves every alert type; the alert type decides which requests are planned.

## Trigger

Execute Workflow, from `02 orchestrator`.

## Input and output

Input: `incident_id`. Output: the envelope with the stored evidence summary.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Load incident | Postgres | Loads the incident: alert type, namespace, workload and pods. | `workflows/sql/diagnose-load.sql` |
| Plan requests | Code | Builds the list of read-only requests for this alert type: pods, events, Deployment and ReplicaSets, PVCs, nodes from the Kubernetes API; restarts, CPU, replicas and active alerts from Prometheus; application logs from Loki. Every name is validated before it goes into a URL or query. Tuning comes from the `diagnosis` group of `17 settings`. | `workflows/code/6-diagnose-plan.js` |
| Only Kubernetes | Filter | Filter that keeps the requests aimed at the Kubernetes API. |  |
| Only metrics | Filter | Filter that keeps the requests aimed at Prometheus and Loki. |  |
| K8s requests | HTTP Request | Sends the Kubernetes requests with the `k8s-diagnose` credential, in batches. Never errors, so a failed request becomes evidence of the failure. |  |
| Metrics requests | HTTP Request | Sends the Prometheus and Loki requests with no credential, so the ServiceAccount token never reaches them. |  |
| Merge | Merge | Appends both response streams. |  |
| Build evidence | Code | Pairs each response with its request, summarises it, redacts secrets, derives hints (findings with a likely cause category, rollback availability, recent rollout), and caps sizes. A failed collection becomes a `collection_error` row. | `workflows/code/7-diagnose-evidence.js` |
| Save evidence | Postgres | Stores the evidence rows and the hints row, and writes a timeline event. | `workflows/sql/evidence-insert.sql` |
| Return | Code | Returns the envelope. |  |

## Connections

- Execute Workflow Trigger -> Settings
- Settings -> Load incident
- Load incident -> Plan requests
- Plan requests -> Only Kubernetes
- Plan requests -> Only metrics
- Only Kubernetes -> K8s requests
- Only metrics -> Metrics requests
- K8s requests -> Merge
- Metrics requests -> Merge
- Merge -> Build evidence
- Build evidence -> Save evidence
- Save evidence -> Return

## Calls and called by

Calls: `17 settings`.

Called by: `02 orchestrator`.

## Reads and writes

Reads the Kubernetes API, Prometheus and Loki. Writes `evidence` and `incident_events`. Uses `cluster.api_url`, `prometheus.url`, `loki.url` and the `diagnosis` group of `17 settings`.

## Failure behaviour

Unreachable systems do not fail the workflow: they produce `collection_error` evidence and the rest is stored. If the workflow itself fails, `02` records an error event and carries on. The workflow's Error Workflow is `10 error-handler`.
