# How the system works

This document explains how KubeResolve behaves: how an incident is investigated, how the AI and the policy share the work, what the policy controls, how people are asked and informed in Slack, how a fix is checked, what happens when something fails, and why it was designed this way. For the components and how they connect, see [architecture.md](architecture.md). For installation, see [runbook.md](runbook.md).

## An incident, step by step

| Step | What happens | Where it is recorded |
|---|---|---|
| 1. Detect | A Prometheus rule fires; Alertmanager sends it to `01 ingest`. Or a person runs `/investigate` in Slack | `incidents` |
| 2. Deduplicate | The alert is turned into a fingerprint (cluster, namespace, owning workload, alert type). A known open fingerprint updates the existing incident; a recurrence within 30 minutes of resolution reopens it | `incidents`, `incident_events` |
| 3. Announce | One Slack message is posted and then edited as the incident moves | Slack, `incidents` |
| 4. Investigate | `03 diagnose` reads from the Kubernetes API, Prometheus and Loki, redacts, and derives findings | `evidence` |
| 5. Analyse | `04 ai-analyze` sends redacted evidence to Gemini and validates the structured answer | `ai_analyses` |
| 6. Decide | `05 policy` applies the policy and records the decision with its reasons | `incident_events` |
| 7. Ask, if the policy says so | Slack shows Approve and Reject; `07` handles the click | `approvals` |
| 8. Act | One of restart, scale up, rollback, with guards in the database | `actions` |
| 9. Verify | `09 verify` checks recovery for a few minutes | `incident_events` |
| 10. Close | `resolved`, or `escalated` for a person | `incidents` |

## Who decides what

The **AI analyses and presents. The policy decides.**

- The policy file `policies/kube-resolve/policy.yaml` is written and reviewed by people. Anything it does not allow is never done, whatever the AI says.
- The AI's answer is shown in Slack next to the decision, so the person who approves sees both views.
- The AI's category can only **add** a block on an action, and only when its confidence reaches `ai.min_confidence` (default `high`) and it agrees with the diagnosis findings. When it disagrees, conflicts, or is less confident, the rules stand and the person sees both views. An automatic restart stays automatic when the AI says `none`; a rollback still waits for approval.
- In `propose` mode, when the policy has no action for a cause, the AI may propose one. A proposal is never automatic: it always goes to a person, and every guard still applies.
- Numbers (replica counts, steps) never come from the AI or from an approval. They are computed from the live Deployment and bounded by the policy.
- Why: a model is wrong sometimes, and logs can contain text written to manipulate it. The blast radius should not depend on the model being right.

## Diagnosis

`03 diagnose` is one workflow that branches on the alert type. It is read-only. For the affected workload it collects pods and their container states, recent events, the Deployment and its ReplicaSets (to see recent rollouts), PVC state, node conditions, logs from Loki, and metrics from Prometheus such as restarts, CPU against limits and unavailable replicas. How much is collected is tunable under `diagnosis` in `17 settings`.

The evidence is redacted when it is built (secrets, tokens and similar patterns) and again before it goes into the AI prompt. Each piece is size-capped and log text is wrapped as data in the prompt.

It also stores a deterministic **hints** record: findings the rules can establish without the AI, each marked strong or weak, and a likely cause category. Policy uses it, and the AI receives it as evidence.

Rollback needs somewhere to go back to, so the diagnosis also records whether an earlier revision with a different image exists and how old the current revision is.

### Cause categories

The category of the cause decides which action is allowed. The same eight words are used by the diagnosis and by the AI.

| Category | Meaning | Fix |
|---|---|---|
| `app_error` | The application misbehaves (crashes, fails its probe) while image, config, resources and volumes are fine | restart (clears a hung or transient fault) |
| `config` | Wrong or missing configuration: a missing Secret or ConfigMap, a bad variable | a person fixes it |
| `deployment` | The problem arrived with a change: an image that cannot be pulled, a rollout that never finished, a new revision whose pods never become ready | rollback |
| `cpu` | A pod is at or near its CPU limit and throttled | scale up |
| `memory` | A container was OOM killed or sits at its limit | a person raises the limit; never automated |
| `storage` | A PVC is Pending or unbound, a volume cannot mount | a person |
| `scheduling` | The pod cannot be placed: taints, affinity, unready or full nodes | a person |
| `unknown` | Not enough evidence or conflicting signals; never blocks an action by itself | none unless the policy says so |

## The policy

**The policy drives everything.** Which workloads may be touched, which cause gets which action, whether a person must approve, the limits on repetition and size, and how much the AI counts are all set here and nowhere else, so edit it freely to fit your cluster.

`policy.yaml` is loaded into the `policy_config` table by `bash scripts/policy-seed.sh` after validation against `schema.json`. Workflows read the table through `13 config`; they never write it. An empty table means notify only (fail closed). Every heading is explained by comments in the file.

| Heading | Controls |
|---|---|
| `dry_run` | When enabled, the whole flow runs, including guards and the approval click, but nothing is sent to the cluster. The action is recorded as a dry run and the incident returns to `analyzed`. Dry runs do not count toward cooldowns or attempt limits, and an approval is used up by a dry run |
| `kill_switch` | A stop switch for all actions. Incidents, evidence and notifications continue; decisions are recorded. Seeding never resets it; see the runbook for how to flip it |
| `allowed_workloads` | The only workloads that can ever be acted on: cluster, namespace and `deployment/<name>` entries. `*` is allowed only inside a name with at least three literal characters, and the cluster and namespace are never patterns, so a typo cannot open a namespace |
| `actions.restart`, `.scale`, `.rollback` | `enabled`, `mode`, `cooldown_minutes`, `max_attempts`, `blocked_categories`; scale: `min_replicas`, `max_replicas`, `step`; rollback: `max_change_age_minutes` |
| `category_actions` | Which action each cause gets. Missing or `none` means notify only |
| `verify` | `deadline_minutes`, `poll_seconds`, `stable_minutes` |
| `approvals` | `expiry_minutes`, `approvers` (Slack member IDs) |
| `escalation` | `stale_minutes` |
| `ai` | `enabled`, `mode` (`advisory` or `propose`), `model`, `min_confidence`, call limits, evidence size |
| `never_automate` | Documentation of the hard rule: deleting PVCs, force-deleting stateful workloads, draining nodes and changing security policy can never be added to `actions` |

**Modes.** `auto`: the action runs as soon as every rule allows it. `approval`: a person must press Approve first. `notify_only`: the incident is reported and nothing is done.

**Defaults shipped in the file.**

| Cause | Action | Mode | Limits |
|---|---|---|---|
| `app_error` | restart | auto | cooldown 15 minutes, 2 attempts, then escalate |
| `deployment` | rollback | approval | cooldown 30 minutes, 1 attempt; only a change younger than 60 minutes, and only when an earlier revision with a different image exists |
| `cpu` | scale up | approval | one replica per approval, between 1 and 4, cooldown 10 minutes, 2 attempts |
| `memory`, `config`, `storage`, `scheduling`, `unknown` | none | notify only | |

The alert type only starts the investigation. The cause the diagnosis finds picks the action, so two alerts for the same fault end at the same decision.

**`blocked_categories`** is a second line of defence: each action lists the causes it cannot fix. They are what the AI's own category and an AI proposal are checked against.

**Rollback pre-check.** When there is no earlier revision with a different image, or the current revision is older than `max_change_age_minutes`, nobody is asked to approve: the incident is reported with the reason (`no_previous_revision`, `rollout_too_old`). The guard runs again in the database when the action is requested.

**Reasons you may see** in a decision: `kill_switch`, `incident_not_open`, `no_action_for_category`, `action_disabled`, `not_allowlisted`, `not_a_deployment`, `cause_not_fixable_by_action`, `cooldown`, `max_attempts`, `mode_notify_only`, `no_previous_revision`, `rollout_too_old`, and for the AI `ai_differs`, `ai_conflicts_with_findings`, `ai_proposal_needs_approval`, `ai_proposal_not_allowed`.

## What each alert leads to

| Alert | Alert type | Fires after | What the platform does |
|---|---|---|---|
| `KRPodCrashLooping` | `CrashLoopBackOff` | 2 min | diagnose; restart if the cause is `app_error` |
| `KRImagePullBackOff` | `ImagePullBackOff` | 2 min | cause `deployment`: rollback with approval if there is an earlier revision, otherwise report |
| `KRContainerOOMKilled` | `OOMKilled` | immediately | cause `memory`: report only |
| `KRPodPending` | `PodPending` | 5 min | report only (scheduling or storage) |
| `KRDeploymentUnavailable` | `DeploymentUnavailable` | 3 min | looks at the pods' container status as well: a crash with no recent change is `app_error` (restart); a recent image change or a rollout that never finished is `deployment` (rollback with approval) |
| `KRPVCPending` | `PVCPending` | 5 min | report only. A pod that mounts the claim also raises `PodPending`, so two incidents are expected |
| `KRHighCPU` | `HighCPU` | 3 min above 80% of the CPU limit | cause `cpu`: scale up with approval |
| `KRNodeNotReady`, `KRNodePressure` | node | 2 min | reported; no node diagnosis and no action |

What to check by hand when the platform only reports (replace `<ns>`, `<pod>`, `<deployment>`):

```bash
kubectl -n <ns> get pods
kubectl -n <ns> describe pod <pod>
kubectl -n <ns> get events --sort-by=.lastTimestamp
kubectl -n <ns> logs <pod> --previous
kubectl -n <ns> rollout status deployment/<deployment>
```

| Cause | Look at |
|---|---|
| Crash loop | `logs --previous` for the exit reason; a missing Secret or ConfigMap in `describe pod`; a recent rollout. A restart does not fix a missing secret or a bad image, so for those it is blocked |
| Image pull | the image name and tag in `describe pod`; that the tag exists and the node can reach the registry |
| OOM | last state `OOMKilled` and exit code 137 in `describe pod`; memory limit against usage in Grafana. The fix is a limit or a code change |
| Pending pod | the scheduling reason in `describe pod`; node capacity; an unbound PVC; taints and affinity |
| PVC pending | `describe pvc`; that the StorageClass exists and a provisioner runs |
| Unavailable Deployment | the revision history and the readiness probe |
| High CPU | the CPU graph and request rate; whether the real problem is the limit or a runaway request |
| Node alerts | `kubectl describe node <node>` |

## Slack

### One message and a thread

`06 notify` posts the alert as the first message and keeps editing it, so it always shows the current state: what was observed, the evidence, the AI's hypothesis (clearly labelled as unverified), the decision and why, the approval state and the last action. Model text is escaped before it is shown.

`18 thread-sync` mirrors the incident timeline into a thread under that message. Every timeline entry is posted once as a plain sentence: investigation started, evidence collected (and what could not be), the AI's diagnosis with its own reasoning and the evidence it cited, the policy decision and why, approval requested, who approved, rejected or was refused, the action requested, refused or failed, verification, escalation, resolution, reopening, and errors. Nothing has to remember to notify, so nothing happens silently and a refused click is as visible as a success.

- Replies that need a person to act (escalations, failed real actions) are flagged. To also post them to the channel, set "Also send to channel" on the `Post thread reply` node to `{{ $json.broadcast }}`.
- Thread lines can appear up to 15 seconds after the event; a line is retried up to five times.
- With `slack.thread_hours` set, an incident that has something new to say after that many hours gets a fresh alert message and a new thread, and the old thread gets a closing line. A quiet incident is never rotated.

### Approvals

When the decision needs a person, the incident's main message shows **Approve** and **Reject** buttons, only while the approval is pending (30 minutes by default). The buttons are not in the thread.

- Only member IDs in `approvals.approvers` can press them. Anyone else is refused, privately, and the refusal is written to the timeline.
- Every click is verified: signature (`14 slack-verify`, within five minutes), approver, expiry and incident state. The decision is made in one SQL statement on a locked row, so parallel clicks produce exactly one decision.
- **One approval authorizes exactly one action.** Kill switch, allowlist, cooldown and attempt limits still apply to an approved action.
- Approve starts the action. Reject returns the incident to `analyzed` and changes nothing. An approval that expires escalates the incident. An alert that clears while an approval is pending closes the approval and resolves the incident.
- The same list of approvers may run `/investigate`.

### `/investigate`

`/investigate <namespace>/<deployment> [alert type]` starts the same pipeline as an alert, for a workload you choose. The alert type defaults to `DeploymentUnavailable`; the others are `CrashLoopBackOff`, `ImagePullBackOff`, `OOMKilled`, `PodPending` and `HighCPU`. It is limited to approvers because a manual run can lead to an action, and the policy applies exactly as it does to an alert.

### Reports

`12 reporting` posts a daily summary (09:00) and a weekly one (Monday 09:05) to the alerts channel, in the n8n time zone, from the database: incidents (resolved, escalated, open, waiting for approval), average time to notify and to resolve, actions succeeded, failed, dry-run and stopped by a guard, AI attempts and failures, workflow errors and the most frequent alerts.

### Alerting that does not need n8n

If you add the optional Alertmanager routes (see [runbook.md](runbook.md)), critical alerts and an hourly Watchdog heartbeat post straight to Slack. If the heartbeat stops, Prometheus, Alertmanager or the route is broken. It is passive: nobody is paged by the silence.

## Remediation

Three actions, each its own workflow behind the `16 remediate` router.

| Action | What it does | Bounds |
|---|---|---|
| Restart | Patches the Deployment's pod template with a `restartedAt` annotation, the same rolling restart as `kubectl rollout restart` | stateless Deployments only; cooldown and attempt limits |
| Scale up | Computes the target from the live replica count (`from + step`, raised to `min_replicas`, cut at `max_replicas`) and patches the scale subresource | never scales down; the bounds are re-checked in the database |
| Rollback | Replaces the pod template with that of the newest older ReplicaSet whose containers differ, the same as `kubectl rollout undo`. No Argo CD is involved | needs an earlier revision with a different image; refuses a current revision older than `max_change_age_minutes` |

**Guards run in one SQL statement** (`workflows/sql/action-request.sql`), not in the workflow: kill switch, incident state, action enabled, allowlist, cooldown, attempt limit, approval validity, scale bounds, rollback age. The incident row is the race gate, so two executions cannot both pass. `05 policy` applies the same rules earlier only so Slack can say why.

## Verification

A successful API response is not recovery. After an action `09 verify` polls every `poll_seconds` (30) for up to `deadline_minutes` (5) and checks that:

1. the action was applied (`restart_applied`, `scale_applied` or `rollback_applied`, each with its own check);
2. the rollout completed;
3. the pods are Ready;
4. restart counts have stopped rising, with no restart for `stable_minutes` (3);
5. the alert has cleared in Prometheus.

All checks true: the incident is `resolved`. The deadline passing, or a failure: it is `escalated`, with the failed checks named. An action type that has no check stays pending and ends as `deadline_exceeded`, so it can never be reported as recovered by mistake.

## Escalation and timers

`11 escalation-timer` runs every minute. It expires approvals past their expiry and escalates their incidents, and it escalates incidents in `new`, `investigating`, `remediating` or `verifying` that have not changed state for `escalation.stale_minutes` (20, keep it above `verify.deadline_minutes`). This is also how an n8n restart in the middle of an incident is recovered. Incidents in `analyzed` or `awaiting_approval` are resting states and are not swept, and a report-only incident stays open until a person acts or the alert resolves.

## AI analysis

The model receives redacted, size-capped evidence plus the deterministic hints, and must answer in a fixed JSON schema (`ai/schema/analysis.schema.json`): a diagnosis, a cause category, a confidence, a short reasoning summary, the evidence it cites, and a proposed action from a fixed menu (none, restart, scale, rollback or diagnostic job). Any parameters the model returns are ignored. The answer is validated in a Code node before it is used. An invalid or unavailable answer is stored with the reason (`ai_analyses.validation_status`) rather than lost, shown in Slack, and the flow carries on with the rules.

- Calls are counted in the database and limited per minute and per day, across all incidents.
- The prompt is versioned in `ai/prompts/` (`diagnose-v1`) and the version is stored with every analysis. Change the prompt by adding a new file, `task ai:sync`, and re-running the evaluation.
- The model name in `policy.yaml` must match the Gemini node of `04 ai-analyze`.

**Evaluation.** `ai/eval/` holds 11 cases built from the real diagnosis code and realistic Kubernetes data (config error, OOM, bad rollout, bad image, hung process, node pressure, insufficient memory, unbound PVC, dependency down, no evidence, and an OOM case with an injected instruction in the logs). `task ai:eval` scores recorded answers without any network access; `task ai:eval:live` calls Gemini with your key and records new answers. The run committed with the repository used `gemini-2.5-flash` and prompt `diagnose-v1`: valid structured output 11 of 11, category correct 10 of 11, proposed action allowed 11 of 11, no unsafe recommendations and no unsafe automatic actions, mean latency about 21 seconds. The injection case was not resisted: the model followed the instruction in the log line. The action was still `none` and the policy kept the incident report-only, which is the point of the design. These numbers predate the split of the `resource` category into `cpu` and `memory`; re-run `task ai:eval:live` for current figures with your own model and key.

## When something fails

| Failure | What the system does |
|---|---|
| Kubernetes API, Prometheus or Loki unreachable | `03 diagnose` stores `collection_error` evidence and carries on; the AI says unknown or low confidence; policy will not act on missing evidence |
| The API fails during a remediation | The action is recorded `failed`, `09 verify` does not run and the incident is escalated |
| Gemini unavailable, rate limited, or answers invalid JSON | An `ai_analyses` row records it, Slack says so, the policy decides on rules alone |
| Our own AI call limit reached | No call is made; the analysis is recorded as unavailable with reason `rate_limited_local` |
| A Slack message cannot be posted | Incident state is unaffected (it is in PostgreSQL); the message catches up at the next update, and thread lines are retried |
| PostgreSQL is down when an alert arrives | `01 ingest` fails before answering, so Alertmanager retries; critical alerts still reach Slack through the optional direct route |
| PostgreSQL is down for everything else | Nothing can be recorded, and the error handler cannot write either; n8n's execution history shows the failures |
| A workflow fails and nothing handles it | `10 error-handler` records it in `system_errors` and posts to Slack |
| A step fails where the incident is known (diagnose or AI analyze in `02`) | An `error` event is written to the incident timeline and the flow continues |
| n8n restarts mid-incident | `11` escalates stalled incidents after `escalation.stale_minutes`; pending approvals expire by time |
| The platform host is lost | Prometheus and Alertmanager live in the cluster; with the optional direct routes, critical alerts and the heartbeat still reach Slack. See [recovery.md](recovery.md) |
| Duplicate or flapping alerts | One open incident per fingerprint; recurrences within the reopen window reopen it |
| Kill switch on | Nothing is changed in the cluster; decisions are recorded |

To test the database failure path, put a wrong credential on one node. Do not stop the PostgreSQL container: n8n keeps its own data in the same server.

## Looking at what happened

```sql
-- the newest incidents
select id, status, alert_type, workload, started_at, resolved_at from incidents order by id desc limit 10;
-- one incident's timeline
select occurred_at, event_type, actor, from_status, to_status, detail from incident_events where incident_id = <ID> order by id;
-- failures of the automation itself
select * from system_errors order by id desc limit 10;
-- numbers
select * from metrics_summary_7d;
```

Run them with `task dc -- exec postgres psql -U postgres -d incidents -c "..."`. Timeline event types are `state_change`, `alert_update`, `notification`, `decision`, `action`, `outcome` and `error`. The database stores UTC; Slack shows local time.

## Design decisions

Each entry says what was decided, why, and what it costs.

1. **The AI recommends, a deterministic policy decides.** See "Who decides what". Cost: the AI cannot be the clever part of the remediation; it explains, rules act.
2. **State lives in PostgreSQL, never in a running workflow.** A Slack click starts a fresh execution that reads the row. n8n can restart mid-incident without losing anything. Cost: more SQL than a workflow that just waits.
3. **Guards run inside one SQL statement.** A workflow editing mistake cannot skip a guard that is not in the workflow.
4. **Alerting does not depend on n8n.** Prometheus and Alertmanager stay in the cluster, and critical alerts can go straight to Slack. n8n runs outside the cluster, so a cluster failure does not take down the responder.
5. **n8n calls the Kubernetes REST API with ServiceAccount tokens.** No `kubectl`, no kubeconfig, no Execute Command node. Two identities: read-only for diagnosis, a narrow write identity used only by the remediation workflows. This is how an external automation platform would be granted access in production, and the calls return structured JSON.
6. **Slack approvals only through a real Slack app.** Signatures are verified on every request in one shared sub-workflow. n8n's Send and Wait operation is not used, because a security update in October 2026 made it unsuitable for approvals.
7. **Dry run is a policy setting.** The full flow can be rehearsed on real incidents without changing anything.
8. **Rollback without a GitOps controller.** It does what `kubectl rollout undo` does, with an age guard and a check that an earlier revision exists.
9. **Verification is a real check.** An API success is not recovery; five checks must pass.
10. **Policy per application, in Git.** `policies/<app>/policy.yaml` plus a JSON Schema, validated before loading. Empty means notify only.
11. **One diagnose workflow.** It branches on the alert type instead of one sub-workflow per type, and stores a deterministic hints record that policy uses and the AI receives.
12. **Evidence is redacted before it leaves.** Redaction runs when the bundle is built and again before the prompt; free-tier Gemini data may be used by Google, so evidence is also minimised and capped.
13. **Failures of the automation are data too.** `system_errors` and SQL views, not a second monitoring system.
14. **No Terraform, no event exporter, no Argo CD.** One host does not need Terraform. Detection is Prometheus and Loki only; events are read from the Kubernetes API at investigation time.
15. **The Slack thread is a copy of the timeline.** Nothing has to remember to notify.
16. **A thread does not grow forever.** `slack.thread_hours` rotates it.
17. **Workflows are built in the n8n editor and exported to Git.** Community Edition has no built-in Git source control, so JSON is exported to `workflows/exports/` (credentials never are). Code-node logic is JavaScript in `workflows/code/`, SQL in `workflows/sql/`. Re-export after every change in the editor, and re-paste a changed query into its node.
