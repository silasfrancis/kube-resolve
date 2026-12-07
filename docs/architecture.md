# Architecture

KubeResolve is a responder that sits next to your cluster. It listens for alerts, investigates through the Kubernetes API, decides with a policy, and acts through the same API with narrowly scoped tokens. This document covers what the pieces are, how they connect, how the platform runs, and where its limits are.

How decisions, approvals and verification behave is in [system.md](system.md). How to install it is in [runbook.md](runbook.md).

**Contents**

- [Design principles](#design-principles)
- [System context](#system-context)
- [The platform stack](#the-platform-stack)
- [Workflows](#workflows)
- [Incident lifecycle](#incident-lifecycle)
- [Data](#data)
- [Access boundaries](#access-boundaries)
- [Behaviour under load](#behaviour-under-load)
- [The test workload](#the-test-workload)
- [Optional sandbox](#optional-sandbox)
- [Limitations](#limitations)

## Design principles

1. **The AI recommends, a policy decides.** The model analyses evidence and presents it to a person. A policy file written by people decides what may run. Anything the policy does not allow is never done.
2. **State lives in PostgreSQL.** Incidents, approvals, cooldowns and attempt counts are rows. A Slack click starts a fresh execution that reads the row, so nothing waits open for a human and a restart of n8n loses nothing.
3. **Guards sit in the database.** Kill switch, allowlist, cooldown, attempt limit, approval validity and scale bounds are checked in one SQL statement, so a mistake in a workflow cannot skip them.
4. **Alerting does not depend on the responder.** Prometheus and Alertmanager stay in the cluster. Critical alerts and a heartbeat can also go straight to Slack when n8n is down.
5. **Least privilege toward the cluster.** One read-only identity for diagnosis and one narrow write identity used only by the remediation workflows. No kubeconfig, no `kubectl`, no shell access from n8n.

## System context

![KubeResolve system context](images/kube-resolve-system-context.png)

There are two sides.

| Side | Runs | Role |
|---|---|---|
| **Platform** (one Linux host, Docker Compose) | n8n, PostgreSQL 16, cloudflared | The responder: workflows, incident store, Slack callbacks |
| **Your cluster** | Prometheus, Alertmanager, Loki and a log shipper, kube-state-metrics, the workloads, two ServiceAccounts | The workloads being watched and repaired |

The two sides only need to see each other over the network. The platform host does not have to be in the cluster's network zone, but it does have to reach the cluster's API server, Prometheus and Loki, and Alertmanager has to reach n8n.

### What n8n needs from a cluster

| Need | Used for |
|---|---|
| The API server URL and its CA certificate | Every Kubernetes call. TLS is verified against the CA (loaded into n8n through the `NODE_EXTRA_CA_CERTS` environment variable) |
| Two ServiceAccount tokens (`n8n-diagnose`, `n8n-remediate`) | Read-only diagnosis; patching Deployments |
| A Prometheus URL | Alert state, restarts, CPU and replica metrics |
| A Loki URL | Application logs |
| A path from Alertmanager to n8n | Alert delivery |

The first four are entered once, in the `17 settings` workflow and in n8n credentials. Nothing else about the cluster is hard-coded, so pointing the platform at another cluster means changing those values, not workflows.

### Connections

| From | To | How |
|---|---|---|
| Alertmanager | n8n `01 ingest` | HTTP webhook `/webhook/alertmanager` on the address where n8n is published, bearer token |
| n8n | Kubernetes API | HTTPS with a ServiceAccount bearer token; TLS verified |
| n8n | Prometheus, Loki | HTTP queries; no credential is sent |
| n8n | Gemini | HTTPS, redacted evidence only |
| n8n | Slack | Slack Web API to post and edit messages |
| Slack | n8n | Approval button clicks and `/investigate`, through the tunnel, signature verified on every request |
| Alertmanager | Slack | Optional direct route for critical alerts and the Watchdog heartbeat, independent of n8n |
| n8n | PostgreSQL | Internal Compose network only |

## The platform stack

Everything the platform needs is in `compose/`, started with `task stack:up`.

| Service | Purpose |
|---|---|
| `postgres` | PostgreSQL 16 with two databases: `n8n` (n8n's own data) and `incidents` (the incident store) |
| `migrate` | One-shot job that applies `db/migrations` to the incident store before n8n starts, so a new migration is applied by `task db:migrate` or the next `task stack:up` |
| `n8n` | n8n Community Edition 2.x with the workflows; version pinned in `.env` |
| `cloudflared` | Outbound tunnel to Cloudflare so Slack can reach two webhook paths without any inbound port on the host |

The repository packages the platform as Docker Compose, because n8n and PostgreSQL are all it needs to run. Nothing in the workflows depends on where n8n runs, so the same workflows can also run in an n8n instance deployed inside your cluster; only the Compose packaging is provided here.

**Networks.** `backend` is an internal network with no route out; only PostgreSQL lives there. n8n is on `backend` and on `edge`, which gives it outbound access to Slack, Gemini and your cluster. cloudflared is on `edge` only, so it has no path to PostgreSQL.

**Database roles.** `migrator` owns the schema and is used only by migrations. `n8n_app` is what workflows use at run time: SELECT, INSERT and UPDATE, no DELETE and no schema changes. n8n's own database has a separate role.

**Secrets.** Generated by `task secrets` into `compose/secrets/` (git-ignored) and passed to the containers as Docker secrets. The n8n encryption key in that folder protects every credential stored in n8n (the generated encryption key should be copied and stored securely as it is will be needed for recovery, should the need arise).

**n8n hardening.** The Execute Command node is disabled, environment variables are not readable from Code nodes, file access is restricted, telemetry is off, and execution history is pruned after 14 days. The n8n port is bound to the host's loopback interface by default; publish it on a private address if Alertmanager runs elsewhere (see the runbook).

### Exposure

Cloudflare Tunnel publishes two hostnames:

| Hostname | Exposes | Protection |
|---|---|---|
| Webhook host (for example `n8n.example.com`) | Only `/webhook/slack-approval` and `/webhook/slack-investigate`. Everything else returns 404 at cloudflared | Slack request signature, checked by `14 slack-verify` on every call |
| Editor host (for example `n8n-admin.example.com`) | The n8n editor | Cloudflare Access, so only your identity gets through |

No inbound port is open on the host. Any HTTPS reverse proxy that forwards only those two paths to `n8n:5678` can replace the tunnel.

See cloudflared config in `compose/cloudflared/config.yaml`

## Workflows

There are 20 workflows. They are built in the n8n editor and exported to `workflows/exports/` and bundled as one n8n package in `workflows/package/`. Code-node logic is JavaScript in `workflows/code/`, queries are in `workflows/sql/`.

![KubeResolve workflows](images/kube-resolve-workflows.png)

| # | Workflow | Trigger | Responsibility |
|---|---|---|---|
| 01 | ingest | webhook (Alertmanager) | authenticate, validate, find the owning Deployment, fingerprint, deduplicate, store |
| 02 | orchestrator | called | drive an incident through its states by calling the workflows below |
| 03 | diagnose | called | read-only evidence from Kubernetes, Prometheus and Loki; redaction; deterministic hints |
| 04 | ai-analyze | called | prompt with redacted evidence, Gemini call, schema validation, local rate limit |
| 05 | policy | called | the decision, with reasons |
| 06 | notify | called | Slack alert, updates, approval buttons, results |
| 07 | approval-callback | webhook (Slack) | verify the click, check approver, expiry and state, start the action |
| 08a | remediate-restart | called | restart a Deployment, guards in one SQL statement |
| 08b | remediate-scale | called | scale a Deployment up one step, guards in one SQL statement |
| 08c | remediate-rollback | called | roll a Deployment back one revision, guards in one SQL statement |
| 09 | verify | called | wait, re-check the workload and the alert, resolve or escalate |
| 10 | error-handler | error trigger | record failures of the automation, post to Slack |
| 11 | escalation-timer | schedule, every minute | expire approvals, escalate stale incidents |
| 12 | reporting | schedule, daily and weekly | summaries from the database |
| 13 | config | called | return the policy |
| 14 | slack-verify | called | the single Slack signature check |
| 15 | slack-investigate | webhook (Slack) | the `/investigate` command |
| 16 | remediate | called | router: restart, scale or rollback |
| 17 | settings | called | shared values: cluster, Prometheus and Loki addresses, Slack channel, public URLs, diagnosis tuning |
| 18 | thread-sync | schedule, every 15 seconds | post each new timeline entry as a sentence in the incident's Slack thread |

Only `01`, `07` and `15` expose webhooks. Every called workflow returns one envelope: `ok`, `data`, `error`.

**Who calls whom.** `02` is the conductor and calls `06`, `03`, `04`, `05` and `16`; the sub-workflows do not call each other in a chain.

| Workflow | Calls |
|---|---|
| 01 ingest | 02, 17 |
| 15 slack-investigate | 14, 02, 17 |
| 07 approval-callback | 14, 06, 16 |
| 02 orchestrator | 06, 03, 04, 05, 16 |
| 03 diagnose | 17 |
| 04 ai-analyze | 13 |
| 05 policy | 13 |
| 06 notify | 17 |
| 16 remediate | 08 restart, 08 scale, 08 rollback |
| 08 (each) | 09, 17; scale also 13 |
| 09 verify | 13, 17 |
| 11 escalation-timer | 13, 06 |
| 18 thread-sync | 17, 06 |
| 12 reporting, 10 error-handler | 17 |
| 13 config, 14 slack-verify, 17 settings | nothing |

## Incident lifecycle

`new → investigating → analyzed → (awaiting_approval | remediating) → verifying → resolved | escalated`

- An alert that clears before remediation resolves the incident.
- A recurrence within 30 minutes reopens the incident instead of creating a new one.
- A dry run, a rejected approval, or a report-only decision leaves the incident at `analyzed`.
- Reaching the attempt limit, an expired approval, or a stalled incident moves it to `escalated`.
- Every transition is written to the timeline with a time and an actor: the system, the AI, or a named person.

## Data

| Table | Purpose |
|---|---|
| `incidents` | one row per problem: fingerprint, status, severity, workload, alert type, attempts, Slack message reference |
| `incident_events` | the timeline, and the source of the Slack thread |
| `evidence` | diagnostic snapshots, redacted |
| `ai_analyses` | prompt version, evidence references, model output, validation result |
| `approvals` | requests, expiry, who decided |
| `actions` | requested and executed actions, parameters, result, whether it was a dry run |
| `policy_config` | the policy, loaded from `policy.yaml`, one row per heading |
| `system_errors` | failures of the automation itself |

Five read-only views (`metrics_incident_times`, `metrics_incidents_daily`, `metrics_remediation`, `metrics_ai_daily`, `metrics_summary_7d`) report incidents handled, remediation success rate, time to acknowledge, time to resolve and AI failure rate.

The **fingerprint** of an incident is a SHA-256 of cluster name, namespace, owning workload and alert type. Pod names, timestamps and values are left out, so every restart of one problem stays one incident.

## Access boundaries

| Credential | Can | Cannot |
|---|---|---|
| `n8n-diagnose` ServiceAccount | read pods, logs, events, PVCs, Deployments, ReplicaSets and Jobs in the namespaces you grant, and read nodes | read Secrets, change anything |
| `n8n-remediate` ServiceAccount | patch Deployments and their scale subresource, create Jobs, in the namespaces you grant | read Secrets, delete anything, touch other namespaces |

Only the remediation workflows use the write credential. The policy allowlist (`allowed_workloads`) is a second boundary on top of RBAC: even inside a granted namespace, only the workloads listed there can be acted on.

## Behaviour under load

The design assumes alerts arrive in bursts and that the same fault fires from several alerts and several pods.

- **One incident per problem.** The fingerprint collapses repeated alerts, additional pods of one Deployment and Alertmanager's periodic re-sends into one incident. Alertmanager groups alerts by name and namespace.
- **Bounded work per incident.** Diagnosis reads a capped number of pods, events and log lines, and the stored size of each evidence item is capped. The values are tunable in `17 settings` (`diagnosis`).
- **Bounded actions.** Cooldowns, attempt limits, replica bounds and a one-action-per-approval rule keep a flapping workload from being restarted or scaled in a loop. Cooldown and attempt counters live in the database, so they hold across n8n restarts.
- **Bounded AI use.** Calls to Gemini are counted in the database and limited per minute and per day. When the limit is reached, or the model is unavailable or answers badly, the incident carries on with the deterministic evidence and policy.
- **Fast Slack responses.** Slack waits three seconds for an answer. `07` and `15` answer first and do the work afterwards.
- **Self-healing.** `11 escalation-timer` runs every minute and escalates incidents that stop moving, which is also how an n8n restart in the middle of an incident is recovered.
- **Housekeeping.** n8n execution history is pruned automatically (14 days or 10,000 executions). `18 thread-sync` runs every 15 seconds, so it should be set not to save successful executions (see the runbook).

n8n runs as a single instance in regular mode. Queue mode with workers is not used; see the limitations below.

## The test workload

`apps/chaos-app` is a small Go service built to break on request. It exposes endpoints that burn CPU, leak memory, return errors, answer slowly, crash, or fill a disk, and it has a faulty build whose health check always fails. Deployment manifests in `k8s/manifests/workloads/` run it in the shape each scenario needs, and k6 scenarios in `k6/` drive it. It is used both for positive tests (healthy traffic, no incident) and negative tests (each failure mode, expecting the right alert, decision and fix). It is how the platform is verified end to end. See [testing.md](testing.md).

## Optional sandbox

To try KubeResolve without touching a real cluster, `task cluster:up` creates a local [kind](https://kind.sigs.k8s.io) cluster with the monitoring stack, RBAC and namespaces, and a Compose overlay joins n8n to its Docker network. The platform treats it like any other cluster: it is reached through an API URL, a CA certificate and two tokens. Nothing in the workflows is specific to it. [testing.md](testing.md) explains the sandbox.

## Limitations

- **n8n Community Edition has no RBAC, projects or workflow sharing.** One instance cannot isolate teams internally. Isolation comes from per-team ServiceAccounts, namespace grants, the policy allowlist and the approver list.
- **One cluster per instance.** `17 settings` holds a single cluster block and the fingerprint includes its name. Serving several clusters means one platform per cluster.
- **Prometheus and Loki are queried without a credential.** They must be reachable from the platform host without authentication, for example over a private network. Using an authenticated endpoint means editing the HTTP nodes of `03 diagnose`.
- **Tokens are long-lived ServiceAccount token Secrets.** Short-lived tokens with rotation are not implemented.
- **Actions are limited to restart, scale up and rollback of Deployments.** Scaling down, node actions, deleting anything, and changing resource limits are never automated.
- **Rollback compares container images.** A rollout that only changes environment variables or other configuration is not rolled back.
- **Detection is limited to the shipped alert rules:** crash loops, image pull failures, OOM kills, pending pods and PVCs, unavailable Deployments, high CPU and node conditions. There are no alerts for error rate, latency, full filesystems, failed Jobs, missed CronJobs or quota exhaustion. Node alerts are reported but never acted on.
- **One fault can raise two alerts and two incidents,** for example a crashing pod can raise a pod alert and a Deployment alert. An inhibit rule suppresses the second in most cases, and both reach the same decision with the cooldown preventing a second action, but you may still see two Slack messages.
- **The alert rules were written without being tuned against production load.** Check their thresholds and durations against your own workloads.
- **Slack thread gaps.** Events before an incident exists (an unauthorized `/investigate`, a bad signature) are in no thread. A thread line can appear up to 15 seconds after the event. The approval message does not show the target replica count or revision.
- **AI limits.** Gemini free-tier data may be used by Google to improve its products, so evidence is redacted and minimised before it leaves. Latency is about 20 seconds per analysis. Text in logs is untrusted and can try to steer the model; the policy, not the model, is what stops that from mattering (see [system.md](system.md)).
- **No scheduled backups.** The backup and restore tasks exist; nothing runs them for you. See [recovery.md](recovery.md).
- **The Watchdog heartbeat is passive.** If its hourly Slack posts stop, nobody is paged. An external dead man's switch is not included.
- **Network isolation is yours to provide.** The NetworkPolicies in the repository are for the sandbox. Egress from n8n and the host firewall are not configured by this repository.
- **No queue mode.** A single n8n instance handles all executions.
