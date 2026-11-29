# 01 ingest

## Purpose

Receives alerts from Alertmanager and turns them into incidents. It checks the sender, validates the payload, finds the Deployment that owns each failing pod, groups alerts into one record per problem, fingerprints it, and creates, updates, reopens or resolves the incident. A new or reopened incident starts the orchestrator.

## Trigger

Webhook `POST /webhook/alertmanager`, authenticated with the `alertmanager_webhook_token` credential. The response is sent by a `Respond to Webhook` node after the incident is stored.

## Input and output

Input: an Alertmanager v4 webhook body. Output: HTTP 200 to Alertmanager once the incident is stored.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Alertmanager webhook | Webhook | Receives the POST from Alertmanager and checks the bearer token. Answers later, through a Respond to Webhook node. |  |
| Settings | Execute Workflow | Calls `17 settings` and keeps the shared values (addresses, Slack channel, tuning) for the nodes after it. |  |
| Validate and split | Code | Checks that the body is an Alertmanager v4 payload and that names are valid Kubernetes names, then outputs one item per alert (namespace, pod, alert type, status, severity, times, summary). Throws on a malformed payload. | `workflows/code/1-validate-split.js` |
| Has pod? | IF | True when the alert names a pod whose owner must be looked up; false skips the lookups. |  |
| GET pod | HTTP Request | Reads the pod from the Kubernetes API (`k8s-diagnose`) to find its owner. Continues on error, because the pod may already be gone. |  |
| Merge alerts | Merge | Joins the lookup branches back into one stream. |  |
| Owner step 1 | Code | Reads the pod's owner reference. A ReplicaSet owner is passed on for a second lookup. If the pod cannot be read, the workload is guessed from the pod name and the guess is recorded. | `workflows/code/2-owner-step-1.js` |
| Build record | Code | Groups the alerts into one record per cluster, namespace, workload and alert type. Several pods of one workload become one record with a list of pods. The record is `firing` while any pod still fires, so one recovered pod never resolves an incident that another pod still keeps open. | `workflows/code/4-build-record.js` |
| Needs ReplicaSet? | IF | True when the owner is a ReplicaSet and the Deployment name has not been resolved yet. |  |
| Fingerprint | Crypto | Hashes the fingerprint input (cluster, namespace, workload, alert type) with SHA-256. |  |
| GET ReplicaSet | HTTP Request | Reads the ReplicaSet from the Kubernetes API to find its owning Deployment. Continues on error. |  |
| Firing? | IF | True: store or update the incident. False: resolve it. |  |
| Owner step 2 | Code | Sets the workload to `deployment/<name>` from the ReplicaSet's owner. If the ReplicaSet is gone, the trailing hash is stripped from its name instead. | `workflows/code/3-owner-step-2.js` |
| Upsert incident | Postgres | Creates the incident, updates the open one with the same fingerprint, or reopens a recently resolved one (inside the reopen window, keeping the attempt count). Returns the outcome. | `workflows/sql/ingest-firing.sql` |
| Resolve incident | Postgres | Marks the incident resolved when every alert for the fingerprint has cleared. Applies to incidents that are new, investigating, analyzed, awaiting approval or escalated, and closes a pending approval. Incidents that are remediating or verifying are only logged, because `09 verify` decides those. | `workflows/sql/ingest-resolved.sql` |
| Respond OK | Respond to Webhook | Answers Alertmanager with 200 after the incident is stored. A failed store returns an error instead, so Alertmanager retries. |  |
| Respond OK (resolved) | Respond to Webhook | Answers Alertmanager with 200 for the resolved path. |  |
| Needs orchestration? | IF | True when the outcome is `created` or `reopened`. |  |
| Start orchestrator | Execute Workflow | Calls `02 orchestrator` with the incident id. |  |

## Connections

- Alertmanager webhook -> Settings
- Settings -> Validate and split
- Validate and split -> Has pod?
- Has pod? (true) -> GET pod
- Has pod? (false) -> Merge alerts
- GET pod -> Owner step 1
- Merge alerts -> Build record
- Owner step 1 -> Needs ReplicaSet?
- Build record -> Fingerprint
- Needs ReplicaSet? (true) -> GET ReplicaSet
- Needs ReplicaSet? (false) -> Merge alerts
- Fingerprint -> Firing?
- GET ReplicaSet -> Owner step 2
- Firing? (true) -> Upsert incident
- Firing? (false) -> Resolve incident
- Owner step 2 -> Merge alerts
- Upsert incident -> Respond OK
- Resolve incident -> Respond OK (resolved)
- Respond OK -> Needs orchestration?
- Needs orchestration? (true) -> Start orchestrator
- Needs orchestration? (false) -> ends

## Calls and called by

Calls: `02 orchestrator`, `17 settings`.

Called by: none (it is started by its trigger).

## Reads and writes

Reads the pod and ReplicaSet from the Kubernetes API. Writes `incidents` and `incident_events`, and closes a pending row in `approvals`. Uses `cluster.name`, `cluster.api_url` and `incident.reopen_window_minutes` from `17 settings`.

## Failure behaviour

The answer to Alertmanager is sent only after the store succeeds, so a database failure makes Alertmanager retry; the upsert is idempotent on the fingerprint. A malformed payload throws and is reported by `10 error-handler`. The workflow's Error Workflow is `10 error-handler`.
