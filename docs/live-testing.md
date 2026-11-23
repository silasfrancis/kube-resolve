# Live testing guide

The order to test KubeResolve on the VM, from the first command to the numbers for the README.
Run each stage in order and stop at the first failure: later stages depend on the earlier ones.
Commands are run from the repo root on the VM. Compose always goes through `task dc -- ...`.

Two helpers used throughout:

```bash
# the newest incidents
task dc -- exec postgres psql -U postgres -d incidents -c "select id,status,alert_type,workload,started_at,resolved_at from incidents order by id desc limit 5;"
# the timeline of one incident
task dc -- exec postgres psql -U postgres -d incidents -c "select occurred_at,event_type,actor,from_status,to_status from incident_events where incident_id=<ID> order by id;"
```

Facts the stages rely on:
- The alert type only starts the investigation. The cause the diagnosis finds (`app_error`, `deployment`, `cpu`, `memory`, ...) picks the action (`category_actions` in `policy.yaml`), so `DeploymentUnavailable` and `CrashLoopBackOff` for the same crash both end at a restart.
- Alertmanager groups by `alertname` and `namespace`, and repeats every 4 hours.
- With `dry_run` on, an action is recorded as `succeeded` with `dry_run = true`, nothing is sent to Kubernetes, the incident goes back to `analyzed`, and an approval is used up by the dry run.
- An inhibit rule mutes `DeploymentUnavailable` while a pod alert fires in the same namespace, so keep one scenario running at a time.

## Stage 0: before you start
- [ ] The image names in `k8s/manifests/workloads/*.yaml` are set to the images CI pushed.
- [ ] `policies/kube-resolve/policy.yaml` has `dry_run: enabled: true`. Keep it on until Stage 6.
- [ ] Every workflow in n8n is published (not only saved) and has `10 error-handler` as its Error Workflow (except `10` itself).
- [ ] The thread migration is applied (`task db:migrate`) and `18-thread-sync` is built and published (`workflows/specs/10-thread-sync.md`).
- [ ] The `incident-store-fail` credential is not attached to any node. Today `08-remediate-rollback` still uses it.
- [ ] The Slack channel and the n8n editor are open where you can see them.

## Stage 1: plumbing, no scenario yet

| # | Command | You should see |
|---|---|---|
| 1 | `task stack:smoke` | all checks pass |
| 2 | `task cluster:rbac-test` | `8 passed, 0 failed` |
| 3 | `task cluster:api-check` | `HTTP 200` |
| 4 | `task dc -- exec n8n nslookup kube-resolve-control-plane` | an IP address. If this fails, stop: no real diagnosis can run (`EAI_AGAIN`) |
| 5 | `task dc -- exec n8n wget -qO- http://kube-resolve-control-plane:30090/-/healthy` | a healthy answer (Prometheus from n8n) |
| 6 | `task dc -- exec n8n wget -qO- http://kube-resolve-control-plane:30310/ready` | `ready` (Loki from n8n) |
| 7 | `docs/verify-alerting.md` | Watchdog reaches Slack; a critical alert reaches Slack without n8n |

If steps 4 to 6 report that `nslookup` or `wget` does not exist in the n8n image, test from the editor instead: run `03 diagnose` on an incident and look for `collection_error` evidence rows (that is what a DNS or network failure looks like).

## Stage 2: policy and the demo (no cluster scenario)
1. `task policy:seed` ends without a validation error.
2. `task demo` runs the whole flow with Alertmanager fixtures and a signed `/investigate`. Slack messages arrive and the checks pass.
3. The demo incident's Slack thread shows its steps. `task demo -- clean` removes the demo data.

## Stage 3: the baseline workload and k6
1. `task workload:up`, then `task status`. Wait until `chaos-app` is Running and Ready.
2. `task k6:run SCENARIO=smoke`, then `task k6:logs SCENARIO=smoke`. All checks pass. If the pod cannot pull `grafana/k6`, the kind nodes cannot reach Docker Hub: fix that first.
3. `task k6:run SCENARIO=steady`, then `task k6:logs SCENARIO=steady`. **Write down p95 and the error rate.** They are the "before" numbers.
4. `task alerts` shows no pending or firing alerts (Watchdog is hidden).
5. `task k6:stop SCENARIO=smoke` and `task k6:stop SCENARIO=steady`.

## Stage 4: incident scenarios, one at a time, dry run on

For every scenario: `task workload:up NAME=<manifest>` (and `task k6:run SCENARIO=<scenario>` where listed), watch `task alerts`, check the Slack message, the incident row and timeline, and the executions in n8n. Clean up with `task k6:stop`, `task workload:down NAME=<manifest>`, then `task workload:up` to restore the baseline.

| Scenario | Manifest / k6 | Alert (`for`) | Policy decision to expect |
|---|---|---|---|
| Bad image, no earlier revision | `chaos-app-bad-image` | `KRImagePullBackOff` (2 min) | notify only, reason `no_previous_revision` (nothing to roll back to, so nobody is asked to approve): this is the refusal test |
| Bad image on a Deployment with history | `chaos-app` running, then `kubectl -n workloads set image deployment/chaos-app chaos-app=silasfrancis/chaos-app:1.0.2-does-not-exist` | `KRImagePullBackOff` (2 min) | `rollback`, needs approval. The rollback goes through, and the Deployment returns to the earlier image |
| Crash loop | `chaos-app-crash` + k6 `crash` | `KRPodCrashLooping` (2 min; the kubelet back-off can make a run take 20+ minutes) | `restart`, automatic (findings `app_error`; recorded as a dry run) |
| OOM | `chaos-app-oom` + k6 `oom` | `KRContainerOOMKilled` (immediate) | notify only |
| PVC pending | `chaos-app-pvc` | `KRPVCPending` (5 min), probably `KRPodPending` too (two incidents expected, unverified) | notify only |
| Bad rollout | `chaos-app` running, k6 `rollout`, then `workload:up NAME=chaos-app-bad-rollout` | `KRDeploymentUnavailable` (3 min) | `rollback`, needs approval. This is the successful rollback path. Applying the manifest resets replicas to 2 |
| CPU | `chaos-app-cpu` + k6 `cpu` (4 requests a second, 15 min) | `KRHighCPU` (3 min above 80%, so about 5 minutes after the load starts) | `scale`, needs approval. Keep the load running until the incident is resolved, or the alert clears on its own |

What to check in each:
- The incident moves through the expected states.
- Slack shows the observed evidence and the AI hypothesis in separate sections.
- The AI category fits the scenario. The action follows the cause the findings name (`category_actions`), whatever the alert type. The AI only adds a block when it is highly confident and agrees with the findings; when they differ, Slack shows both views.
- The action row exists with `dry_run = true`.
- The Slack thread under the alert tells the same story, in order: investigation, evidence, AI, decision, approval, action, verification, final status.

Notes:
- The k6 scenarios `errors`, `latency` and `fulldisk` have **no matching alert rule**: expect load and numbers, no incident.
- `alert-rules.yaml` says its expressions are untested: a missing alert may be a rule problem, not a pipeline problem.
- Between runs of the same scenario the incident can be reopened and the 15-minute restart cooldown applies. Wait, or delete the old rows.

## Stage 5: the approval flow
Where to approve: the **Approve** and **Reject** buttons are on the incident's main Slack message in the alerts channel (the one that
says *Approval needed*), not in the thread under it. They show only while the approval is pending (30 minutes), and only a member ID
listed in `approvals.approvers` in `policy.yaml` can press them. The buttons post to the Slack app's Interactivity Request URL,
`https://n8n.lefrancis.org/webhook/slack-approval` (`slack/manifest.yaml`); if a click shows an error in Slack, check that URL and that
`07 approval-callback` is active. If the message has no buttons, the incident did not reach `awaiting_approval`: look at the *Decision* line.

Use an incident that needs approval (bad rollout or CPU):
1. Approve as an approver. The incident should reach `remediating`, then `verifying`, then `resolved` or `escalated` (in dry run it returns to `analyzed`).
2. Click Approve from a Slack account that is not on the approver list: it must be refused, and the thread says who tried and why it was refused.
3. Let one approval expire (30 minutes): `11 escalation-timer` escalates it.
4. Click Reject on another: the approval is `rejected` and the incident returns to `analyzed`.

## Stage 6: real remediation
1. In `policy.yaml` set `dry_run: enabled: false`, then `task policy:seed`.
2. Crash scenario: the restart runs without approval. `09 verify` confirms recovery or escalates. Both outcomes are worth recording.
3. Bad rollout: approve the rollback. The Deployment should go back to the previous template and the alert clear.
4. CPU scenario: approve the scale. Replicas go up by one, never past 4. Run `steady` or `cpu` again and **write down the "after" numbers**.
5. Cooldown: trigger the same scenario again within 15 minutes. The second action must be skipped with a reason.
6. Put `dry_run` back on and `task policy:seed` again.

The kill switch is the `kill_switch` key in `policy_config`. The helper script older notes mention (`scripts/kill-switch.sh`) is not in the repo, so there is no task to flip it yet.

## Stage 7: failure behaviour
- Set `ai.enabled: false`, re-seed: the Slack message says the AI is unavailable and the flow continues. Set it back.
- `task stack:down` then `task stack:up` while an incident is `verifying`: `11` picks it up within the stale window (20 minutes).
- Never stop the Postgres container to test a database failure (n8n keeps its own data there). Use a wrong credential on one node.

## Stage 8: close
- `task ai:eval`, then `task ai:eval:live`.
- `task db:backup`, then `task db:restore-test`. Copy the dump and `compose/secrets/n8n_encryption_key` off the VM.

## Numbers to keep for the README
| Number | Where it comes from |
|---|---|
| k6 `steady` p95 and error rate | Stage 3 |
| CPU scenario before and after p95 | Stage 3 and Stage 6 |
| Time to alert per scenario | `incident_events` and the alert `for` |
| MTTA and MTTR per incident | `metrics_*` views, or `started_at` to `resolved_at` |
| Chaos pass/fail per scenario | Stages 4 to 6 |
| AI eval table | `ai/eval/results/` after `task ai:eval:live` |
