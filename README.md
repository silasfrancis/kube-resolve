# KubeResolve

Incident response for Kubernetes that investigates, decides and acts within limits you set.

KubeResolve takes an alert from Prometheus and Alertmanager, turns it into one deduplicated incident, collects read-only evidence from your cluster, asks an AI model for a diagnosis, lets a policy you wrote decide what may happen, asks a person in Slack where the policy says to, carries out a bounded fix, checks that the fix worked, and keeps a full record of every step.

> The AI recommends. A deterministic policy decides. Every action is allowlisted, bounded, verified and audited.

It runs as a set of [n8n](https://n8n.io) workflows with PostgreSQL as the incident store. It reaches your cluster through the Kubernetes API with two narrowly scoped ServiceAccount tokens, so it needs no agent inside the cluster and works with any Kubernetes distribution.

**Contents**

- [How it works](#how-it-works)
- [What you get](#what-you-get)
- [What you need](#what-you-need)
- [See it in action](#see-it-in-action)
- [Get started](#get-started)
- [Documentation](#documentation)
- [Repository layout](#repository-layout)
- [License](#license)

## How it works

![KubeResolve workflows](docs/images/kube-resolve-workflows.png)

**An incident starts** when Alertmanager sends an alert to `01 ingest`, or when someone types `/investigate` in Slack (`15 investigate`). Ingest validates the alert, finds the Deployment that owns the failing pod, and stores one incident per problem. The same problem firing again does not create a second incident.

**`02 orchestrator` conducts the rest.** It posts the alert to Slack (`06 notify`), then calls the steps in order:

1. `03 diagnose` reads pods, events, logs, rollout history and metrics from the Kubernetes API, Prometheus and Loki. It only reads, and it removes secrets from what it collects.
2. `04 ai-analyze` sends that redacted evidence to Gemini and gets back a structured hypothesis: the likely cause, the evidence behind it and a suggested action. The answer is checked against a schema before it is used.
3. `05 policy` makes the decision from the rules in `policies/kube-resolve/policy.yaml`. The decision is one of: act automatically, ask for approval in Slack, report only, or escalate. The AI can make a decision safer. It can never make it riskier.
4. If a person has to approve, Slack shows **Approve** and **Reject** buttons. Clicks arrive at `07 approval`, which checks the Slack signature, the approver list and the expiry.
5. `16 remediate` picks one of three actions: restart a Deployment, scale it up by one step, or roll it back to its previous revision. Each action has its own workflow (`08`) whose guards (kill switch, allowlist, cooldown, attempt limit, replica bounds) run inside a single SQL statement.
6. `09 verify` waits and checks again: was the action applied, are the pods Ready, have restarts stopped, has the alert cleared. The incident ends as resolved, or it is escalated to a person.

**Everything is recorded.** Each step is written to the incident timeline in PostgreSQL and copied, as plain sentences, into a Slack thread under the alert message. Anyone can follow an incident from the alert to its resolution, or to the point where a person has to take over.

**Support workflows** run on schedules or are shared: `11 escalation` expires old approvals and escalates stuck incidents, `18 thread-sync` writes the Slack thread, `12 reporting` posts daily and weekly summaries, `10 error-handler` reports failures of the automation itself, and `13 config`, `14 slack-verify` and `17 settings` provide the policy, the Slack signature check and the shared addresses.

## What you get

- **Detection** for crash loops, image pull failures, OOM kills, pending pods and PVCs, unavailable Deployments, high CPU and node problems, as Prometheus alert rules.
- **Evidence-based diagnosis** with a cause category (`app_error`, `config`, `deployment`, `cpu`, `memory`, `storage`, `scheduling`, `unknown`) that decides which action is allowed.
- **Three bounded remediations:** restart (automatic by default), scale up and rollback (approval by default).
- **Slack as the control surface:** one message per incident, a thread with the full story, approval buttons, and a `/investigate` command.
- **Safety controls:** dry-run mode, a kill switch, cooldowns, attempt limits, an allowlist of workloads, approver list, redacted AI input, and alerting that keeps working when n8n is down.
- **An audit trail and metrics:** incident timeline, actions, approvals, AI analyses and SQL views for time to acknowledge and time to resolve.

## What you need

| Need | Notes |
|---|---|
| A Linux host for the platform | Ubuntu or Debian, Docker Engine with Compose v2. It runs n8n, PostgreSQL and the tunnel, and must be able to reach your cluster's API server, Prometheus and Loki |
| A Kubernetes cluster | Any distribution. Needs Prometheus with Alertmanager and kube-state-metrics, and logs in Loki labelled `namespace`, `pod` and `container` |
| A Slack workspace | Where you can create an app |
| A Gemini API key | Optional. Without it the platform still detects, investigates and notifies; the AI step is switched off in the policy |
| A public HTTPS address for Slack callbacks | The repository ships a Cloudflare Tunnel setup, which needs a domain managed by Cloudflare. Slack only needs to reach two paths |

## See it in action

Watch KubeResolve handle a crash loop, a CPU saturation, a bad rollout and a `/investigate` request: [demo videos](https://youtube.com/playlist?list=PLa5Sc-lRubMc&si=Q6yOFb5m89MSG8oY). Each video is described in [docs/demo.md](docs/demo.md).

## Get started

1. **Set it up on your cluster:** [docs/runbook.md](docs/runbook.md) takes you from an empty host to the first incident in Slack.
2. **Create the n8n credentials first:** [docs/n8n-credentials.md](docs/n8n-credentials.md) lists every credential the workflows need.
3. **Or try it in a sandbox first:** [docs/testing.md](docs/testing.md) builds a throwaway local cluster, runs a purpose-built test workload and load tests against it, and walks every scenario from a crash loop to a scale-up.

## Documentation

| Document | Read it to |
|---|---|
| [runbook.md](docs/runbook.md) | install and configure KubeResolve against your own cluster |
| [n8n-credentials.md](docs/n8n-credentials.md) | create the credentials the workflows use |
| [architecture.md](docs/architecture.md) | understand the components, how they connect, and the limits |
| [system.md](docs/system.md) | understand the policy, notifications, approvals, verification and design decisions |
| [demo.md](docs/demo.md) | watch the demo videos |
| [testing.md](docs/testing.md) | build the sandbox and test every scenario |
| [recovery.md](docs/recovery.md) | back up and restore |

## Repository layout

| Folder | Contents |
|---|---|
| `compose/` | Docker Compose platform: n8n, PostgreSQL, migrations, cloudflared |
| `db/migrations/` | versioned SQL for the incident store |
| `workflows/` | `exports/` (importable n8n workflows), `package/` (the n8n package: all workflows and credential placeholders in one file), `code/` (Code-node JavaScript), `sql/` (queries), `ai/prompts/` (reference copy of the AI prompt), `specs/` (workflow specifications) |
| `policies/` | the remediation policy and its JSON Schema |
| `k8s/` | cluster manifests: namespaces, RBAC, alert rules, Helm values, test workloads, load-test Jobs |
| `slack/` | Slack app manifest |
| `apps/chaos-app/` | the test workload used to prove the platform works |
| `k6/` | load-test scenarios |
| `scripts/`, `Taskfile.yaml` | installation, tunnel, policy and backup helpers; `task` lists every task |
| `tests/` | an end-to-end demo that needs no cluster |
| `docs/` | the documentation above |

## License

MIT, see [LICENSE](LICENSE). n8n Community Edition is source-available under the [Sustainable Use License](https://docs.n8n.io/sustainable-use-license/); read its terms before commercial use.
