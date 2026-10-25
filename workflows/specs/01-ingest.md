# Workflow `01 ingest` (build in the n8n UI)

Purpose: turn an Alertmanager webhook into one incident per workload and alert type: create, deduplicate,
reopen or resolve, and start the orchestrator for new and reopened ones. Alertmanager gets its 200 straight
away, so it never retries.

Cluster API base used below: `https://kube-resolve-control-plane:6443`. Credentials are in `docs/n8n-credentials.md`.
Node names matter: the Code snippets look up `Validate and split` and `Owner step 1` by name.

## Nodes, in order

| # | Node (exact name) | Type | Settings |
|---|---|---|---|
| 1 | `Alertmanager webhook` | Webhook | POST, path `alertmanager`, Authentication = Header Auth `ingest-webhook`, Respond = **Immediately** |
| 2 | `Validate and split` | Code, Run Once for All Items | paste `workflows/code/1-validate-split.js` |
| 3 | `Has pod?` | IF | `{{ $json.needs_owner }}` is true (boolean). true goes to 4, false goes to Merge input 3 |
| 4 | `GET pod` | HTTP Request | GET `https://kube-resolve-control-plane:6443/api/v1/namespaces/{{ $json.namespace }}/pods/{{ $json.pod }}`; Auth = Header Auth `k8s-diagnose`; Options: Timeout 5000, **Never Error** on, **Include Response Headers and Status** on; Settings: On Error = **Continue (regular output)** |
| 5 | `Owner step 1` | Code, Run Once for Each Item | paste `workflows/code/2-owner-step-1.js` |
| 6 | `Needs ReplicaSet?` | IF | `{{ $json.needs_rs }}` is true. true goes to 7, false goes to Merge input 2 |
| 7 | `GET ReplicaSet` | HTTP Request | same options as 4, URL `https://kube-resolve-control-plane:6443/apis/apps/v1/namespaces/{{ $json.namespace }}/replicasets/{{ $json.rs_name }}` |
| 8 | `Owner step 2` | Code, Run Once for Each Item | paste `workflows/code/3-owner-step-2.js`, output to Merge input 1 |
| 9 | `Merge alerts` | Merge | Mode Append, Number of Inputs 3 (1 = Owner step 2, 2 = Needs ReplicaSet false, 3 = Has pod false) |
| 10 | `Build record` | Code, Run Once for All Items | paste `workflows/code/4-build-record.js` |
| 11 | `Fingerprint` | Crypto | Action Hash, Type SHA256, Value `{{ $json.fingerprint_input }}`, Property Name `fingerprint`, Encoding HEX |
| 12 | `Firing?` | IF | `{{ $json.status }}` equals `firing` |
| 13 | `Upsert incident` (true) | Postgres | Execute Query, credential `incident-store`, query = `workflows/sql/ingest-firing.sql`, Query Parameters = `{{ [JSON.stringify($json)] }}` |
| 14 | `Needs orchestration?` | IF | `{{ ['created','reopened'].includes($json.outcome) && !!$json.incident_id }}` is true |
| 15 | `Start orchestrator` (true) | Execute Workflow | workflow `02 orchestrator`, Wait for Sub-Workflow Completion **off**, input `incident_id` = `{{ $json.incident_id }}` |
| 16 | `Resolve incident` (false of 12) | Postgres | same credential, query = `workflows/sql/ingest-resolved.sql`, same Query Parameters |

Add a Sticky Note stating: input (Alertmanager v4 payload), output (incident rows and timeline events),
failure behaviour (bad payload throws; API failure falls back to a name guess, recorded as `workload_resolved=false`).

## Decisions baked into the nodes

- **Fingerprint** = SHA-256 of `cluster|namespace|workload|alert_type`, for example
  `kube-resolve|workloads|deployment/chaos-app|CrashLoopBackOff`, which hashes to
  `9602e83348e6d6c7a62350e6e0a135cc6550e4524693fcd6d7a3c78e09ad59bc`. Use it to check the Crypto node.
  The Crypto node is used because Code nodes cannot `require('crypto')` unless you allow built-ins in the container.
- **Several pods of one workload** become one record with a `pods` list. If any pod still fires, the record
  is firing, so one pod clearing never resolves the incident.
- **Workload resolution:** Pod to ReplicaSet to Deployment through the API. If the pod or ReplicaSet is already
  gone (typical for a resolved alert after a restart), the name is parsed instead and recorded as a guess.
  The guess covers Deployment and StatefulSet naming only.
- **Node alerts** use namespace `_cluster`, workload `node/<name>`, and `group_key` = node name.
- **PVC alerts** use workload `pvc/<name>`; **DeploymentUnavailable** uses `deployment/<name>`. They are separate
  incidents from pod alerts of the same fault (different alert type); linking them is a later improvement.
- **Resolved handling:** open incidents in new, investigating, analyzed, awaiting_approval or escalated become
  resolved (a pending approval is closed as expired). Remediating or verifying incidents are only logged;
  `09 verify` decides those.
- **Reopen window** is 30 minutes, a constant in `Build record` until `13 config` exists in Phase 4.
  `attempt_count` is kept across a reopen, so the attempt limit still protects against loops.
- **Race:** the SQL was tried with 20 simultaneous identical alerts: one incident, 19 duplicates, no errors.

## First-run checks (unverified until you run it)

1. Crypto node keeps the other fields on the item (if it replaces them, add a Set node or use a Code node to merge).
2. `Merge alerts` runs once with all items. If it fires several times, replace it with a Code node that reads
   the three branches.
3. HTTP nodes with **Never Error** still give `statusCode` and `body` (the snippets rely on both).
4. Postgres node accepts the array form of Query Parameters on your n8n version (2.43.5).
