# Testing in a sandbox

This guide builds a throwaway local Kubernetes cluster with [kind](https://kind.sigs.k8s.io), connects KubeResolve to it, and then breaks a purpose-built workload in every way the platform handles. Use it to see the platform work before you point it at a real cluster, and to re-check it after changes.

The platform treats the sandbox like any other cluster: it is reached through an API URL, a CA certificate and two ServiceAccount tokens. Only the way the cluster is created differs from [runbook.md](runbook.md).

**Linux only.** Run everything from the repository root on the platform host.

**Contents**

- [What you are testing with](#what-you-are-testing-with)
- [1. Build the sandbox](#1-build-the-sandbox)
- [2. Test in order](#2-test-in-order)
- [Numbers worth keeping](#numbers-worth-keeping)
- [Tear down](#tear-down)
- [Known sandbox limits](#known-sandbox-limits)

## What you are testing with

**chaos-app** (`apps/chaos-app`) is a small Go service that misbehaves on request. It serves healthy traffic, and it can burn CPU (`/work`), leak memory (`/leak`), return errors (`/error`), answer slowly (`/slow`), crash (`/crash`), fill a disk (`/fill`), and be rebuilt as a faulty version whose health check always fails. Settings such as the error rate can be changed at run time (`POST /config`). It exposes Prometheus metrics. It is used for **positive tests** (healthy traffic must raise no incident) and **negative tests** (each failure must raise the right alert, get the right decision and, where allowed, the right fix).

**k6** scenarios in `k6/` generate the traffic, run as Jobs in the `k6` namespace. **Manifests** in `k8s/manifests/workloads/` run chaos-app in the shape each scenario needs, one Deployment per fault so that one scenario never leaves the others unusable.

| k6 scenario | Workload manifest (`NAME=`) | Purpose |
|---|---|---|
| `smoke` | `chaos-app` (default) | positive checks |
| `steady` | `chaos-app` | healthy baseline; read p95 and the error rate |
| `rollout` | `chaos-app`, then `chaos-app-bad-rollout` | traffic while a bad version rolls out |
| `cpu` | `chaos-app-cpu` | CPU saturation, scale up |
| `oom` | `chaos-app-oom` | out-of-memory kills |
| `crash` | `chaos-app-crash` | crash loop |
| `errors`, `latency`, `fulldisk` | `chaos-app`, `chaos-app-fulldisk` | application-side behaviour. These have **no alert rule**, so expect load and numbers, not an incident |
| none | `chaos-app-bad-image` | image pull failure with no earlier revision |
| none | `chaos-app-pvc` | a claim that can never bind |

**The images.** The manifests pull `silasfrancis/chaos-app:<tag>` from Docker Hub. To use your own, fork the repository, add the repository variable `DOCKERHUB_USERNAME` and the secret `DOCKERHUB_TOKEN` (a Docker Hub access token with Read and Write), and run the workflow `.github/workflows/chaos-app.yaml` (it also runs on a push to `main` that touches `apps/chaos-app/`). It pushes, for `linux/amd64` and `linux/arm64`, `<user>/chaos-app:<version>` and `<user>/chaos-app:<version>-fault`. Then set the `image:` lines in `k8s/manifests/workloads/` to your tags (`-fault` for `chaos-app-bad-rollout`). Nothing in the repository builds or loads images into the cluster.

## 1. Build the sandbox

1. Prepare the host as in [runbook.md](runbook.md) Part 1 (tools, `.env`, `task secrets`). `.env` needs `KIND_NODE_IMAGE`, which `.env.example` sets.
2. Create the cluster, the monitoring stack, the alert rules, namespaces and RBAC, and check the RBAC:
   ```bash
   task cluster:up
   ```
   This creates a three-node kind cluster named `kube-resolve`, installs Prometheus, Alertmanager, Grafana, Loki and Alloy (it needs Docker Hub and the Helm repositories reachable), writes the ServiceAccount tokens to `compose/secrets/n8n_diagnose_token` and `n8n_remediate_token`, and exports the API CA to `compose/certs/kind-ca.crt`. Its last line prints the addresses below.
3. Start the platform **after** the cluster, so n8n joins the cluster's Docker network and trusts its CA:
   ```bash
   task stack:up
   task cluster:api-check          # expect HTTP 200
   ```
   If the stack was already running before the cluster existed, run `task stack:up` again.
4. Continue with [runbook.md](runbook.md) Part 3 (tunnel, if you want Slack buttons to work), Part 4 (Slack app), Part 5 (credentials from [n8n-credentials.md](n8n-credentials.md), import, publish) and Part 6 (policy). Skip Parts 2.1 to 2.6: the sandbox did them. Use these values in `17 settings`:

   | Setting | Sandbox value |
   |---|---|
   | `cluster.name` | `kube-resolve` |
   | `cluster.api_url` | `https://kube-resolve-control-plane:6443` |
   | `prometheus.url` | `http://kube-resolve-control-plane:30090` |
   | `loki.url` | `http://kube-resolve-control-plane:30310` |

   The policy's `allowed_workloads` already lists namespace `workloads` and `deployment/chaos-app` and `deployment/chaos-app-*` for cluster `kube-resolve`. Set your own approver ID, and keep `dry_run.enabled: true` until step 6.
5. Optional, to test the NetworkPolicies: `task cluster:netpol`. They only protect when the cluster's network plugin enforces them, which kind's default may not.

Useful at any time: `task status` (containers, workloads, k6 Jobs), `task alerts` (pending and firing alerts, Watchdog hidden), `task` (every task).

Two helpers used below:

```bash
# the newest incidents
task dc -- exec postgres psql -U postgres -d incidents -c "select id,status,alert_type,workload,started_at,resolved_at from incidents order by id desc limit 5;"
# one incident's timeline
task dc -- exec postgres psql -U postgres -d incidents -c "select occurred_at,event_type,actor,from_status,to_status from incident_events where incident_id=<ID> order by id;"
```

The `kubectl` commands below assume your current context is the sandbox; otherwise add `--context kind-kube-resolve`.

Always run Compose through `task dc -- ...`: it adds the overlays that join n8n to the cluster network.

## 2. Test in order

Run the stages in order and stop at the first failure.

### Stage 1: plumbing

| # | Command | Expect |
|---|---|---|
| 1 | `task stack:smoke` | all checks pass |
| 2 | `task cluster:rbac-test` | `8 passed, 0 failed` |
| 3 | `task cluster:api-check` | `HTTP 200` |
| 4 | `task dc -- exec n8n wget -qO- http://kube-resolve-control-plane:30090/-/healthy` | a healthy answer |
| 5 | `task dc -- exec n8n wget -qO- http://kube-resolve-control-plane:30310/ready` | `ready` |

If steps 4 and 5 fail, nothing downstream can read evidence. Check firewalls and the network the containers share first.

### Stage 2: policy and the demo

1. `task policy:seed` ends without a validation error.
2. Put your real Slack signing secret in `compose/secrets/slack_signing_secret`, then `task demo`. It posts Alertmanager fixtures and a signed `/investigate` through n8n and checks the database. Messages arrive in Slack and every check passes. `task demo -- clean` removes the demo data.

### Stage 3: baseline

1. `task workload:up`, then `task status` until `chaos-app` is Ready.
2. `task k6:run SCENARIO=smoke` and `task k6:logs SCENARIO=smoke`: all checks pass. If the pod cannot pull `grafana/k6`, the cluster nodes cannot reach Docker Hub.
3. `task k6:run SCENARIO=steady` and `task k6:logs SCENARIO=steady`. Note p95 and the error rate: they are your "before" numbers.
4. `task alerts` shows nothing pending or firing. This is the positive test: healthy traffic raises no incident.
5. `task k6:stop SCENARIO=smoke`, `task k6:stop SCENARIO=steady`.

### Stage 4: incident scenarios in dry run

One scenario at a time. A pod alert mutes the Deployment alert in the same namespace, so overlapping scenarios give unreadable results. For each: apply the manifest (and start k6 where listed), watch `task alerts`, read the Slack message and thread, check the incident and its timeline, and look at the executions in n8n. Clean up with `task k6:stop SCENARIO=<s>`, `task workload:down NAME=<manifest>`, then `task workload:up` to restore the baseline.

| Scenario | Start | Alert | Expected decision |
|---|---|---|---|
| Bad image, no earlier revision | `task workload:up NAME=chaos-app-bad-image` | `KRImagePullBackOff` after 2 min | report only, reason `no_previous_revision`: nothing to roll back to, so nobody is asked. This is the refusal test |
| Bad image on a Deployment with history | `chaos-app` running, then `kubectl -n workloads set image deployment/chaos-app chaos-app=<repo>/chaos-app:does-not-exist` | `KRImagePullBackOff` | rollback, needs approval |
| Crash loop | `task workload:up NAME=chaos-app-crash`, `task k6:run SCENARIO=crash` | `KRPodCrashLooping` after 2 min (the kubelet back-off can make a run take 20 minutes or more) | restart, automatic. A second alert for the same fault reaches the same decision and the cooldown stops a second restart |
| OOM | `chaos-app-oom`, k6 `oom` | `KRContainerOOMKilled`, immediately | report only (cause `memory`) |
| PVC pending | `chaos-app-pvc` | `KRPVCPending` after 5 min, and probably `KRPodPending` too | report only; two incidents are expected |
| Bad rollout | `chaos-app` running, k6 `rollout`, then `task workload:up NAME=chaos-app-bad-rollout` | `KRDeploymentUnavailable` after about 3 to 5 min | rollback, needs approval. Applying that manifest resets replicas to 2; go back with `task workload:up` |
| CPU | `chaos-app-cpu`, k6 `cpu` (4 requests a second for 15 minutes) | `KRHighCPU`, a pod above 80% of its limit for 3 minutes, so about 5 minutes after the load starts | scale up, needs approval. Keep k6 running until the incident resolves, or the alert clears by itself |

In each, check that:
- the incident moves through the expected states;
- Slack shows the observed evidence and the AI hypothesis separately, and the AI's category fits;
- the action follows the cause the findings name, whatever the alert type;
- the action row exists with `dry_run = true`;
- the thread tells the same story in order: investigation, evidence, AI, decision, approval, action, verification, final status.

Between runs of one scenario the incident can reopen and cooldowns apply (restart 15, scale 10, rollback 30 minutes). Wait, or delete the old rows. If you restart a scenario from scratch:
```bash
kubectl -n k6 delete job,pod,configmap --all --ignore-not-found
kubectl -n workloads delete deployment --all
kubectl -n workloads wait --for=delete pod --all --timeout=120s || true
kubectl -n workloads delete pvc --all
```

### Stage 5: approvals

Use an incident that needs approval (bad rollout or CPU). The **Approve** and **Reject** buttons are on the incident's main Slack message, not in the thread, and only while the approval is pending. If a click shows an error, check the Slack app's interactivity URL and that `07 approval-callback` is published. If there are no buttons, the incident did not reach `awaiting_approval`; read the Decision line.

1. Approve as an approver: the incident goes to `remediating`, `verifying`, then `resolved` or `escalated` (in dry run it returns to `analyzed`).
2. Press Approve from a Slack account that is not on the list: it is refused and the thread says who tried.
3. Let an approval expire (30 minutes): `11 escalation-timer` escalates the incident.
4. Press Reject on another: the approval is `rejected` and the incident returns to `analyzed`.

### Stage 6: real remediation

1. In `policy.yaml` set `dry_run.enabled: false` and run `task policy:seed`.
2. Crash: the restart runs without approval; `09 verify` confirms recovery or escalates.
3. Bad rollout: approve the rollback. The Deployment returns to its earlier template and the alert clears.
4. CPU: approve the scale. Replicas go up by one, never past 4. Rerun `steady` or `cpu` and compare p95 with Stage 3. The k6 CPU scenario opens a new connection per request so the Service actually spreads the load.
5. Cooldown: trigger the same scenario again within 15 minutes. The second action is skipped with a reason.
6. Put `dry_run` back to `true` and re-seed.

### Stage 7: failure behaviour

- Set `ai.enabled: false` and re-seed: Slack says the AI is unavailable and the flow continues. Set it back.
- `task stack:down`, then `task stack:up`, while an incident is `verifying`: `11` picks it up within `escalation.stale_minutes`.
- Test a database failure with a wrong credential on one node. Never stop the PostgreSQL container: n8n keeps its own data there.

### Stage 8: the Alertmanager direct routes

Only if you configured the optional Slack routes (a critical route and the Watchdog heartbeat). Alertmanager is not exposed on the host, so port-forward it:

```bash
kubectl --context kind-kube-resolve -n monitoring port-forward svc/kps-alertmanager 9093:9093 > /dev/null 2>&1 &
sleep 2; curl -s localhost:9093/-/ready      # OK
```

1. **A critical alert reaches Slack while n8n is down.**
   ```bash
   task dc -- stop n8n
   curl -s -XPOST localhost:9093/api/v2/alerts -H 'Content-Type: application/json' -d '[{
     "labels": {"alertname":"FallbackTest","kube_resolve":"true","severity":"critical","namespace":"kr-test"},
     "annotations": {"summary":"Fallback test: n8n is stopped on purpose"}}]'
   ```
   Within about a minute a **FIRING: FallbackTest** message appears in the critical channel. Then `task dc -- start n8n`. If nothing arrives, the Slack webhook Secret still holds the placeholder `task cluster:observability` warned about: create `compose/secrets/slack_heartbeat_webhook_url` and `slack_critical_webhook_url`, rerun that task and delete the Alertmanager pod.
2. **A warning is not sent to Slack directly.** Repeat with `"severity":"warning"` and a different name: nothing appears in the critical channel.
3. **The Watchdog heartbeat** posts once an hour. To prove silence means breakage, scale the Prometheus StatefulSet to 0 (`kubectl -n monitoring get statefulset` for its name), wait for the next hour, expect no post, scale back to 1.

Stop the port-forward with `kill %1`.

### Stage 9: close

- `task db:backup`, then `task db:restore-test`, and copy the dumps and `compose/secrets/n8n_encryption_key` off the host ([recovery.md](recovery.md)).

## Numbers worth keeping

| Number | Where it comes from |
|---|---|
| p95 and error rate on a healthy workload | Stage 3, `task k6:logs SCENARIO=steady` |
| p95 before and after a scale-up | Stage 3 and Stage 6 |
| Time to alert per scenario | the alert's `for:` and the incident's first timeline entry |
| Time to acknowledge and to resolve | `select * from metrics_incident_times;`, `metrics_summary_7d` |
| Pass or fail per scenario | Stages 4 to 6 |

## Tear down

```bash
task k6:stop SCENARIO=<each scenario you ran>
task workload:down NAME=<each manifest you applied>
task stack:down            # keeps the data volumes
task cluster:delete        # removes the sandbox cluster and everything in it
```

If you recreate the cluster, its tokens and CA change: run `task cluster:up` again, update the two Kubernetes credentials in n8n ([n8n-credentials.md](n8n-credentials.md)), and run `task stack:up` so n8n reloads the new CA.

## Known sandbox limits

- NetworkPolicies are only enforced if the cluster's network plugin enforces them; kind's default may not. To make them real, create the cluster with the default CNI disabled and install Calico or Cilium.
- A crash-loop run can take 20 minutes or more because the kubelet back-off grows to five minutes.
- The alert expressions were written without being tuned against real load; a missing alert may be a rule problem, not a pipeline problem.
- After a host reboot the kind node containers may not start by themselves: `docker ps -a`, `docker start <node>`, then `task cluster:api-check`.
