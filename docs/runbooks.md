# Runbooks

One short section per alert type: what it means, what KubeResolve does by default (from `policies/kube-resolve/policy.yaml`), and what to check by hand.
All commands use the `workloads` namespace. Replace `<pod>` and `<deployment>`.

The incident's Slack thread (under the alert message) shows the same timeline as sentences. Every incident also has a timeline in the database: `select occurred_at,event_type,actor,from_status,to_status,detail from incident_events where incident_id=<ID> order by id;`

Useful first commands for any pod alert:
```bash
kubectl --context kind-kube-resolve -n workloads get pods
kubectl --context kind-kube-resolve -n workloads describe pod <pod>
kubectl --context kind-kube-resolve -n workloads get events --sort-by=.lastTimestamp
kubectl --context kind-kube-resolve -n workloads logs <pod> --previous
```

| Alert (rule) | Alert type | Fires after | Default action |
|---|---|---|---|
| `KRPodCrashLooping` | `CrashLoopBackOff` | 2 min | restart, automatic |
| `KRImagePullBackOff` | `ImagePullBackOff` | 2 min | rollback, approval |
| `KRContainerOOMKilled` | `OOMKilled` | immediate | none (notify only) |
| `KRPodPending` | `PodPending` | 5 min | none |
| `KRDeploymentUnavailable` | `DeploymentUnavailable` | 3 min | rollback, approval |
| `KRPVCPending` | `PVCPending` | 5 min | none |
| `KRHighCPU` | `HighCPU` | 3 min | scale, approval |
| `KRNodeNotReady`, `KRNodePressure` | node | 2 min | none (no node diagnoser) |

A restart is refused when the evidence says the cause is config, deployment, resource, storage or scheduling. Rollback is refused for app errors, config, resource, storage and scheduling. Scale is refused for app errors, config, deployment, storage and scheduling.

## CrashLoopBackOff
**Means:** a container keeps exiting and the kubelet backs off between restarts.
**KubeResolve:** restarts the Deployment automatically if the diagnosis does not point at config, deployment, cpu, memory, storage or scheduling (the action follows the cause the diagnosis finds, not the alert type). Cooldown 15 minutes, at most 2 attempts, then it escalates.
**Check:** `logs <pod> --previous` for the exit reason; missing Secret or ConfigMap in `describe pod`; a recent rollout. A restart does not fix a missing secret or a bad image: if the cause is one of those, the restart is blocked and the incident stays `analyzed`.
**Done when:** `09 verify` sees the action applied, pods Ready, restart counts stable, and the alert cleared.

## ImagePullBackOff
**Means:** the image cannot be pulled (wrong tag, missing image, registry access).
**KubeResolve:** the cause is `deployment`, so it proposes a rollback and asks for approval, but only when there is an older ReplicaSet with a different image to go back to. On a Deployment that never had a good revision nobody is asked: the incident is reported (`no_previous_revision`) and needs a human.
**Check:** the image name in `describe pod`; the tag exists in the registry; the kind node can reach the registry.

## OOMKilled
**Means:** a container exceeded its memory limit.
**KubeResolve:** the cause is `memory`: notify only. The diagnosis names the cause; it does not change limits, and a restart or more replicas would not give a container more memory.
**Check:** `describe pod` (last state `OOMKilled`, exit code 137), memory limit versus usage in Grafana, recent traffic. The fix is a limit or code change, done by a person.

## PodPending
**Means:** a pod is not scheduled.
**KubeResolve:** notify only. Evidence includes requests, node capacity and PVC binding.
**Check:** the scheduling reason in `describe pod`; node capacity; an unbound PVC; taints and affinity.

## DeploymentUnavailable
**Means:** a Deployment has unavailable replicas or a stalled rollout.
**KubeResolve:** looks at the pods' container status as well. A crash with no recent change is `app_error` and gets a restart. A recent change of image, or a rollout that never finished, is `deployment` and gets a rollback proposal with approval. The rollback is not offered when the current revision is older than `max_change_age_minutes` (60), because then it is probably not a bad rollout.
**Check:** `kubectl -n workloads rollout status deployment/<deployment>`; the revision history; the pod's readiness probe.

## PVCPending
**Means:** a PersistentVolumeClaim is not bound.
**KubeResolve:** notify only. A pod that mounts it will also raise `PodPending`, so two incidents are expected.
**Check:** `describe pvc`; the StorageClass exists; a provisioner is running.

## HighCPU
**Means:** a pod is above 80% of its CPU limit for 3 minutes (`KRHighCPU` in `alert-rules.yaml`; the diagnosis threshold is `diagnosis.cpu_near_limit_ratio` in `17 settings`).
**KubeResolve:** proposes a scale-up with approval: one step up (1 replica), never above `max_replicas` (4). Scale down is never automated.
**Check:** the CPU graph in Grafana and the request rate; whether the HPA or the limit is the real problem. After the action, `09 verify` checks that the new replicas are Ready and the alert clears.

## Node alerts
`KRNodeNotReady` and `KRNodePressure` are detected and notified. There is no node diagnoser and no automated action: check `kubectl describe node <node>` and the node's Docker container.

## When the automation itself fails
- **Slack shows a failed execution message:** open the execution in the n8n editor; the row is in `system_errors`.
- **An incident is stuck:** `11 escalation-timer` escalates incidents with no state change for 20 minutes.
- **n8n is down:** critical alerts and the Watchdog still reach Slack directly (see `verify-alerting.md`).
- **More:** `failure-behaviour.md` (what each failure does) and `recovery.md` (restoring the databases).
