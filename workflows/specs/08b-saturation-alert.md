# `HighCPU` alert type (saturation), end to end

This makes `scale` reachable from a real alert: a pod using 80% or more of its CPU limit for 3 minutes (the threshold of the `KRHighCPU` alert in `alert-rules.yaml`) becomes an incident of type `HighCPU`,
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
- `policies/kube-resolve/policy.yaml` already maps the cause `cpu` to `scale` (`category_actions`). If you set a temporary `unknown: scale` for the scale test in `08-remediate-scale.md`, put it back to `none`.
- `python3 scripts/policy.py validate && bash scripts/policy-seed.sh`

## 3. Re-paste three snippets (no new nodes)
| Workflow | Node | Paste |
|---|---|---|
| `03 diagnose` | `Plan requests` | `workflows/code/6-diagnose-plan.js` (adds the `HighCPU` branch) |
| `03 diagnose` | `Build evidence` | `workflows/code/7-diagnose-evidence.js` (adds the `cpu_near_limit` hint) |
| `15 slack-investigate` | `Parse command` | `workflows/code/16-investigate-parse.js` (adds `HighCPU` to the types `/investigate` accepts) |
The new evidence: the Deployment and its replica count, ReplicaSets, events, the pods, CPU use per pod, CPU limit per pod, the share of throttled periods, restarts and app logs.
The hint `cpu_near_limit` (category `cpu`) appears when a pod is at or above `diagnosis.cpu_near_limit_ratio` (default 0.8, in `17 settings`) of its limit; keep it at or below the alert threshold. If a strong **recent rollout** hint is also present, the diagnosis category can become `deployment`, and then policy refuses `scale` (more replicas do not fix a bad release). That is intended.

## 4. Run the demo
Deploy `k8s/manifests/workloads/chaos-app-cpu.yaml` (one replica, CPU limit 250m, its own Service) and send steady traffic to its `/work` endpoint with k6 from the `k6` namespace (see `09c-k6.md`). There is no shell script for this any more.
Timeline to expect: about 3 to 4 minutes until the alert fires and the incident appears (the rule waits 3 minutes), then the Slack message with Approve and Reject (`scale` is in `approval` mode).
Approve: the action runs (a dry run while `dry_run` is on: look for `would_patch` in `actions`; set `dry_run` to false in the policy and seed to really scale 1 to 2).
After a real scale to 2 pods the Service shares the same requests, each pod is busy about half the time, CPU use per pod falls to about half and the alert clears 2 to 3 minutes later (the rule averages over 2 minutes). `09 verify` allows 5 minutes. The incident should end `resolved`.
The NetworkPolicy for `workloads` already lets the `k6` namespace reach every `part-of: kube-resolve` pod on 8080.

## First-run checks (report the first that behaves differently)
- The alert fires after the load starts (Prometheus graph or `curl .../api/v1/alerts | grep KRHighCPU`). If it never fires: `container_cpu_usage_seconds_total` or `kube_pod_container_resource_limits` is missing for the pod; tell me what `curl` returns for each.
- An incident of type `HighCPU` for `deployment/chaos-app` (one incident, even with two pods).
- The evidence contains `prom:cpu-used`, `prom:cpu-limit`, `prom:cpu-throttled` rows without `collection_error`, and a `cpu_near_limit` hint.
- The policy decision is `needs_approval` for `scale`. If `notify_only`, send me the reason shown.
- After the real scale, `scale_applied: true` and `alert_cleared: true` in the verify checks, and the incident `resolved` inside the 5 minutes. If it hits the deadline, the usual cause is the 2-minute CPU average still being above 80%: report the CPU ratio per pod.
