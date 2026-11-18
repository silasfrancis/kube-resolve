# Architecture

KubeResolve turns a Kubernetes alert into an evidence-based, policy-controlled incident response: detect, investigate, diagnose with AI, ask for approval where needed, remediate within bounds, verify recovery, and keep an audit trail.

Where this document and the original plan PDF disagree, this document is right. The decisions that changed the plan are in `design-decisions.md`.

## The two environments

One VM runs two environments that share hardware, not a runtime. This mimics production, where one central n8n serves many team clusters.

| Side | Runs | Role |
|---|---|---|
| Platform (Docker Compose) | n8n 2.x (Community Edition), PostgreSQL 16, cloudflared | Responder: workflows, incident store, Slack callback |
| Team cluster (kind) | the workload (chaos-app), Prometheus, Alertmanager, Loki, Alloy, Grafana, the RBAC objects | Stands in for one team's cluster |

How they connect:
- **n8n to the Kubernetes API:** HTTP Request nodes over the Docker network `kind`, to `https://kube-resolve-control-plane:6443`, with a ServiceAccount bearer token. TLS is verified against the cluster CA (`NODE_EXTRA_CA_CERTS`). There is no kubeconfig and no `kubectl` in n8n.
- **n8n to Prometheus and Loki:** NodePorts (`30090`, `30310`) over the same network.
- **Alertmanager to n8n:** a webhook receiver with a bearer token.
- **Slack to n8n:** only the approval and `/investigate` paths, through Cloudflare Tunnel (outbound connection, no inbound ports). The editor is on a separate hostname behind Cloudflare Access.
- **Postgres:** reachable only on the internal Compose network.

## Flow

```mermaid
flowchart LR
  subgraph K[kind cluster]
    APP[chaos-app]
    PROM[Prometheus]
    AM[Alertmanager]
    LOKI[Loki + Alloy]
    API[Kubernetes API]
  end
  subgraph P[Compose platform]
    N8N[n8n: 18 workflows]
    PG[(PostgreSQL: n8n + incidents)]
    CF[cloudflared]
  end
  SLACK[Slack app]
  GEM[Gemini]

  PROM --> AM
  AM -- webhook --> N8N
  AM -. critical alerts, Watchdog .-> SLACK
  N8N <--> PG
  N8N -- read-only token --> API
  N8N -- remediate token --> API
  N8N --> PROM
  N8N --> LOKI
  N8N -- redacted evidence --> GEM
  N8N <--> SLACK
  SLACK -- approval, /investigate --> CF --> N8N
```

The pipeline inside n8n:

```mermaid
flowchart TD
  A[01 ingest: validate, fingerprint, dedup, store] --> B[02 orchestrator]
  B --> C[03 diagnose: read-only evidence]
  C --> D[04 ai-analyze: Gemini, validated]
  D --> E[05 policy: deterministic decision]
  E -->|notify only| F[06 notify]
  E -->|needs approval| G[06 notify: Approve / Reject]
  G --> H[07 approval-callback, 14 slack-verify]
  H --> R
  E -->|auto| R[16 remediate router]
  R --> R1[08 restart]
  R --> R2[08 scale]
  R --> R3[08 rollback]
  R1 --> V[09 verify]
  R2 --> V
  R3 --> V
  V -->|recovered| OK[resolved]
  V -->|deadline or worse| ESC[escalated]
```

## Incident state machine

`new -> investigating -> analyzed -> (awaiting_approval | remediating) -> verifying -> resolved | escalated`

- An alert that clears before remediation resolves the incident.
- A recurrence inside the reopen window (30 minutes) reopens it instead of creating a new one.
- A dry run, a rejection, or a `notify_only` decision leaves the incident at `analyzed`.
- Maximum attempts, an expired approval, and a stale incident go to `escalated`.
- Every transition is written to `incident_events` with a timestamp and an actor (system, ai, or a named human).

## Workflows

| # | Workflow | Trigger | Responsibility |
|---|---|---|---|
| 01 | ingest | webhook (Alertmanager) | authenticate, validate, resolve the owning workload, fingerprint, deduplicate, store |
| 02 | orchestrator | called | drive the incident through its states |
| 03 | diagnose | called | read-only evidence from Kubernetes, Prometheus, Loki; redaction; hints |
| 04 | ai-analyze | called | prompt with redacted evidence, Gemini, schema validation in a Code node, local rate limit |
| 05 | policy | called | the decision: notify only, needs approval, auto, escalate, with reasons |
| 06 | notify | called | Slack alert, update, approval request, result |
| 07 | approval-callback | webhook (Slack) | verify, check approver, expiry and state, trigger remediation |
| 08 | remediate-restart / scale / rollback | called | one action each, guards in one SQL statement |
| 09 | verify | called | wait, re-check workload and alert, resolve or escalate |
| 10 | error-handler | Error Trigger | record failures in `system_errors`, post to Slack |
| 11 | escalation-timer | schedule (1 min) | expire approvals, escalate stale incidents |
| 12 | reporting | schedule | daily and weekly summaries from the database |
| 13 | config | called | return the policy |
| 14 | slack-verify | called | the one shared Slack signature check |
| 15 | slack-investigate | webhook (Slack) | the `/investigate` slash command |
| 16 | remediate | called | router: restart, scale, rollback |
| 17 | settings | called | shared values: cluster, Prometheus and Loki URLs, Slack channel, public URLs |
| 18 | thread-sync | schedule (15 s) | post every new `incident_events` row as a sentence in the incident's Slack thread |

Only `01`, `07` and `15` expose webhooks. Every sub-workflow returns one envelope: `ok`, `data`, `error`.

## Slack: one message, one thread

`06 notify` posts the alert as the first message and keeps editing it, so it always shows the current status. `18 thread-sync` reads `incident_events` every 15 seconds and posts each new row, as a plain sentence, in a reply to that message: investigation started, evidence collected (and what could not be), the AI hypothesis, the policy decision and why, approval requested, who approved or was refused, the action started or refused, verification, resolved or escalated, and errors. Details in `workflows/specs/10-thread-sync.md`.

## Data

Two databases on one PostgreSQL server: `n8n` (n8n's own data) and `incidents` (the incident store, created by versioned migrations in `db/migrations`, not by n8n).

| Table | Purpose |
|---|---|
| `incidents` | one row per problem: fingerprint, status, severity, workload, alert type, attempt count, Slack message reference |
| `incident_events` | the timeline; also the source of the Slack thread (`slack_posted_at` marks what was posted) |
| `evidence` | diagnostic snapshots, redacted |
| `ai_analyses` | prompt version, evidence references, model output, validation result |
| `approvals` | requests, expiry, who decided |
| `actions` | requested and executed actions, parameters, result, `dry_run` |
| `policy_config` | the policy, loaded from Git, one row per heading |
| `system_errors` | failures of the automation itself |

Five read-only views (`metrics_*`) give incidents handled, remediation success rate, MTTA, MTTR and AI failure rate.

Roles: `migrator` owns the tables; `n8n_app` has SELECT, INSERT and UPDATE only.

The fingerprint is a SHA-256 of `cluster | namespace | owning workload | alert type`. Pod names, timestamps and values are left out, so restarts of one problem stay one incident.

## Access boundaries

| Credential | Can | Cannot |
|---|---|---|
| `n8n-diagnose` ServiceAccount | read pods, logs, events, deployments, replicasets, PVCs, jobs, nodes (`workloads` namespace, nodes cluster-wide) | read secrets, write anything |
| `n8n-remediate` ServiceAccount | patch deployments and their scale, create jobs (`workloads` only) | read secrets, delete anything, touch other namespaces |

Only the remediate workflows use the remediate credential. `task cluster:rbac-test` checks both.
