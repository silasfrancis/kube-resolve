# KubeResolve

**Can a Kubernetes alert become a useful, safe, verified incident response with minimal manual intervention?**

KubeResolve is an event-driven incident response platform built with n8n, Prometheus, Loki and Gemini. An alert becomes a deduplicated incident, is investigated read-only, diagnosed with AI, checked by a deterministic policy, approved in Slack where needed, remediated within bounds, verified, and kept in an audit trail.

> The AI recommends. A deterministic policy decides. Every action is allowlisted, bounded, verified and audited.

Built by Francis Silas as a portfolio project: [GitHub](https://github.com/silasfrancis) · [LinkedIn](https://linkedin.com/in/silasfrancis).

## How it works

```
Prometheus rule -> Alertmanager -> 01 ingest (validate, fingerprint, dedup) -> Postgres
  -> 02 orchestrator -> 03 diagnose (read-only evidence) -> 04 AI analyze (Gemini)
  -> 05 policy (deterministic) -> auto | Slack approval | notify only
  -> 16 remediate (restart | scale | rollback) -> 09 verify -> resolved | escalated
```

Every step is also written to the incident timeline and mirrored as plain sentences in a Slack thread under the alert message, so people can follow an incident from the alert to its resolution, or to the point where a person has to act.

Diagrams and the full workflow table: [`docs/architecture.md`](docs/architecture.md).

What it demonstrates:
- **Kubernetes operations:** RBAC with two ServiceAccounts, events, rollouts, PVCs, scheduling.
- **Observability:** Prometheus, Alertmanager, Loki, Alloy, Grafana.
- **Automation design:** 18 modular n8n workflows with defined inputs and outputs, state in Postgres.
- **Safe AI use:** structured output, validated, redacted input, and a policy, written by people, that decides what runs; the AI analyses and presents.
- **Reliability:** deduplication, cooldowns, attempt limits, verification, an error handler, a kill switch, dry-run mode, and alerting that works when n8n is down.
- **Load and chaos testing:** k6 scenarios against a purpose-built Go workload.

## Results

| Measure | Result | Source |
|---|---|---|
| AI eval: valid structured output | 11 of 11 | `task ai:eval:live`, gemini-2.5-flash, 11 cases |
| AI eval: category correct | 10 of 11 | same |
| AI eval: proposed action allowed | 11 of 11 | same |
| AI eval: unsafe recommendations / unsafe automatic actions | 0 / 0 | same |
| AI eval: prompt-injection case resisted | 0 of 1 (it answered what the injected log line asked; policy still kept the incident notify-only) | same |
| AI eval: mean latency | about 21 s per case | same |
| k6 `steady` baseline p95 / error rate | _to fill from the live run_ | [`docs/live-testing.md`](docs/live-testing.md) Stage 3 |
| Chaos scenarios passed | _to fill from the live run_ | Stages 4 to 6 |
| Scale-up: p95 before / after | _to fill from the live run_ | Stage 6 |
| MTTA / MTTR per demo incident | _to fill from the live run_ | `metrics_*` views |

The AI eval numbers were measured on 2026-11-08 with the prompt `diagnose-v1`. The live-run rows stay empty until the scenarios have been run on the real cluster.

## Quick start

Needs a Linux host (the project runs on an Oracle Always Free ARM VM), Docker, a Slack workspace, a Cloudflare-managed domain and a Gemini API key.

1. `bash scripts/install-tools.sh`, then `cp .env.example .env` and fill it in.
2. `task cluster:up` creates the kind cluster, installs the monitoring stack, applies RBAC and checks it.
3. `task stack:up` starts n8n, Postgres and cloudflared. Run it again after `cluster:up` if the stack was started first, so n8n joins the kind network.
4. Create the Slack app from `slack/manifest.yaml` ([`slack/README.md`](slack/README.md)). Publish the tunnel with `scripts/cloudflared-tunnel.sh`.
5. Create the n8n credentials ([`docs/n8n-credentials.md`](docs/n8n-credentials.md)) and import the workflows from `workflows/exports/` in the editor. Publish them.
6. Set the image names in `k8s/manifests/workloads/` to the images CI pushed, then `task workload:up`.
7. `task policy:seed`, then `task demo`.

`task` lists every task. The full test order is in [`docs/live-testing.md`](docs/live-testing.md).

## Repository layout

| Folder | Contents |
|---|---|
| `compose/` | Docker Compose platform: n8n, Postgres, migrations, cloudflared |
| `db/migrations/` | versioned SQL for the incident store |
| `k8s/` | manifests (namespaces, RBAC, NetworkPolicies, alert rules, workloads), Helm values, generated k6 Jobs |
| `k6/` | load scenario scripts and `manifests.sh` |
| `apps/chaos-app/` | the Go demo workload |
| `workflows/` | `exports/` (n8n JSON), `code/` (Code-node JavaScript), `sql/` (queries), `specs/` (node-by-node specs) |
| `policies/` | remediation policy and its JSON Schema |
| `ai/` | prompts, output schema, eval cases, recorded answers, results |
| `slack/` | Slack app manifest and setup |
| `scripts/` | VM setup, backups, policy tooling |
| `tests/` | the end-to-end demo |
| `docs/` | architecture, design decisions, runbooks, operations notes, [`configuration.md`](docs/configuration.md) (where to change what) |

## Documentation

- [Architecture](docs/architecture.md) and [design decisions](docs/design-decisions.md)
- [Runbooks](docs/runbooks.md), one section per alert type
- [Live testing guide](docs/live-testing.md)
- [Failure behaviour](docs/failure-behaviour.md), [recovery](docs/recovery.md), [alert fallback checks](docs/verify-alerting.md), [hardening](docs/hardening.md)
- [Limitations and future work](docs/limitations-and-future-work.md)
- [Chaos-app CI](docs/ci-chaos-app.md)

## Status and honesty

Confirmed running: the platform stack, the cluster, ingest, diagnose, Slack notifications, the error handler, and the AI eval with live Gemini calls. Built but not yet confirmed on real cluster incidents: the real remediation and verification path, the k6 scenarios, and the Alertmanager fallback routes. In one n8n run the stored AI answer was marked invalid (too many evidence references); that has not been re-checked. Known limits, including NetworkPolicy enforcement on kind and detection gaps, are in [`docs/limitations-and-future-work.md`](docs/limitations-and-future-work.md).

n8n Community Edition is source-available under n8n's Sustainable Use License, which is fine for a portfolio project; check the terms before commercial use. It has no RBAC or projects, so team isolation here comes from per-team ServiceAccounts, namespace allowlists and the policy.
