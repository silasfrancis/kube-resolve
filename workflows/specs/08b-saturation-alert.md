# Phase 8b: `HighCPU` alert type (saturation), end to end

This makes `scale` reachable from a real alert: a pod using 80% or more of its CPU limit for 3 minutes becomes an incident of type `HighCPU`,
is diagnosed with CPU evidence, policy sends `scale` for approval, and `09 verify` checks the alert clears.
No new workflow: `03 diagnose` already handles every alert type in its two Code snippets.

## 1. The alert rule
`k8s/manifests/monitoring/alert-rules.yaml` is replaced by the zip's copy (the only change: a new group `kube-resolve.saturation` with the rule `KRHighCPU` at the end).
If you edited that file yourself, paste only that group at the end instead.
```
kubectl --context kind-kube-resolve apply -f k8s/manifests/monitoring/alert-rules.yaml
```
Check Prometheus loaded it (from the VM):
```
curl -s "http://$(docker inspect -f '{{.NetworkSettings.Networks.kind.IPAddress}}' kube-resolve-control-plane):30090/api/v1/rules" | grep -o KRHighCPU | head -1
```
Expected: `KRHighCPU`. Pods without a CPU limit never match (no ratio), and the system namespaces are excluded like the other rules.

## 2. Policy
- Copy `policies/kube-resolve/schema.json` over yours (adds `HighCPU` to the alert types).
- In `policies/kube-resolve/policy.yaml`, under `alert_actions:` add the line `  HighCPU: scale`. **Remove** the temporary `DeploymentUnavailable: scale` line from the 8a test (it goes back to `none`).
- `python3 scripts/policy.py validate && bash scripts/policy-seed.sh`
Do not run this while a `tests/integration/phase*.sh` script is running.

## 3. Re-paste three snippets (no new nodes)
| Workflow | Node | Paste |
|---|---|---|
| `03 diagnose` | `Plan requests` | `workflows/code/6-diagnose-plan.js` (adds the `HighCPU` branch) |
| `03 diagnose` | `Build evidence` | `workflows/code/7-diagnose-evidence.js` (adds the `cpu_near_limit` hint) |
| `15 slack-investigate` | `Parse command` | `workflows/code/16-investigate-parse.js` (adds `HighCPU` to the types `/investigate` accepts) |
The new evidence: the Deployment and its replica count, ReplicaSets, events, the pods, CPU use per pod, CPU limit per pod, the share of throttled periods, restarts and app logs.
The hint `cpu_near_limit` (category `resource`) appears when a pod is at 80% or more of its limit. If a strong **recent rollout** hint is also present, the diagnosis category can become `deployment`, and then policy refuses `scale` (more replicas do not fix a bad release). That is intended.

## 4. Run the demo
```
bash scripts/chaos-cpu.sh start 900      # one worker, about 2 requests a second to chaos-app /work for 15 minutes
```
Make sure `chaos-app` has 1 replica first (`kubectl --context kind-kube-resolve -n workloads scale deploy/chaos-app --replicas=1`).
Timeline to expect: about 3 to 4 minutes until the alert fires and the incident appears (the rule waits 3 minutes), then the Slack message with Approve and Reject (`scale` is in `approval` mode).
Approve: the action runs (a dry run while `dry_run` is on: look for `would_patch` in `actions`; set `dry_run` to false in the policy and seed to really scale 1 to 2).
After a real scale to 2 pods the same requests are shared, each pod is busy about half the time, CPU use per pod falls to about half and the alert clears 2 to 3 minutes later (the rule averages over 2 minutes). `09 verify` allows 5 minutes. The incident should end `resolved`.
Stop early with `bash scripts/chaos-cpu.sh stop`. Put the replicas back with `kubectl ... scale deploy/chaos-app --replicas=1` afterwards.
Note for the NetworkPolicy step later: the load pod carries the label `app.kubernetes.io/name=chaos-load`; the policy for the `workloads` namespace will have to allow it to reach `chaos-app` on 8080.

## First-run checks (report the first that behaves differently)
- The alert fires after the load starts (Prometheus graph or `curl .../api/v1/alerts | grep KRHighCPU`). If it never fires: `container_cpu_usage_seconds_total` or `kube_pod_container_resource_limits` is missing for the pod; tell me what `curl` returns for each.
- An incident of type `HighCPU` for `deployment/chaos-app` (one incident, even with two pods).
- The evidence contains `prom:cpu-used`, `prom:cpu-limit`, `prom:cpu-throttled` rows without `collection_error`, and a `cpu_near_limit` hint.
- The policy decision is `needs_approval` for `scale`. If `notify_only`, send me the reason shown.
- After the real scale, `scale_applied: true` and `alert_cleared: true` in the verify checks, and the incident `resolved` inside the 5 minutes. If it hits the deadline, the usual cause is the 2-minute CPU average still being above 80%: report the CPU ratio per pod.
