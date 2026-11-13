# Phase 9c, part 1: one manifest per scenario, and the `k6` namespace

Rule: a scenario that leaves the pod unable to run the next test gets its own manifest, named `chaos-app-<issue>.yaml`.
Scenarios that keep the pod usable (error rate, latency, the positive 200 checks) stay on the default
`chaos-app`, which k6 loads. The bad rollout is the default Deployment re-applied with a faulty image (`chaos-app-bad-rollout.yaml`). All files are in `k8s/manifests/workloads/`. Every name starts with `chaos-app`, so the policy
allowlist (`deployment/chaos-app-*`) and the NetworkPolicy already cover them.

| File | The fault | Alert that should fire | What the policy file does |
|---|---|---|---|
| `chaos-app.yaml` (unchanged) | none by itself | none | target of restart, scale and rollback |
| `chaos-app-bad-rollout.yaml` (new) | the same Deployment as `chaos-app.yaml` with the image `1.1.0-faulty`, applied on top of it | `KRDeploymentUnavailable` (3m) | `DeploymentUnavailable: rollback` (approval) |
| `chaos-app-oom.yaml` (new) | k6 calls `/leak?mb=N` in steps until the 64Mi limit is passed | `KRContainerOOMKilled` | `OOMKilled: none`, notify only |
| `chaos-app-crash.yaml` (new) | k6 calls `/crash` again after every restart | `KRPodCrashLooping` (2m) | `CrashLoopBackOff: restart` (auto) |
| `chaos-app-cpu.yaml` (new) | k6 sends steady traffic to `/work` | `KRHighCPU` (3m) | `HighCPU: scale` (approval) |
| `chaos-app-bad-image.yaml` (new) | the image tag does not exist | `KRImagePullBackOff` (2m) | `rollback` is proposed and refused: a new Deployment has no earlier revision |
| `chaos-app-pvc.yaml` (changed) | the claim names a StorageClass that does not exist | `KRPVCPending` (5m), probably also `KRPodPending` | `PVCPending: none` |
| `chaos-app-fulldisk.yaml` (Service added) | k6 calls `POST /fill` until the volume limit | none of the current rules is meant for this | n/a |

Each Deployment has one replica, the same hardening as `chaos-app`, and its own Service (except `bad-image`, whose pod never
runs), so k6 can reach it at `http://<name>.workloads.svc:8080`. The expected alert for `pvc` (two incidents from one cause) is
my expectation, not something I have seen on your cluster. The old `chaos-app-pvc.yaml` also served a "bound PVC" case; that case
is gone, the file now tests a Pending PVC only.

## Namespace and NetworkPolicy

- `00-namespaces.yaml`: new namespace `k6`.
- `networkpolicies/workloads.yaml`: `allow-chaos-app-ingress` now selects every pod labelled `app.kubernetes.io/part-of: kube-resolve`
  instead of three names, so a new manifest needs no edit. Ingress on 8080 is allowed from the `monitoring` namespace (Prometheus)
  and from the `k6` namespace. The old rule for pods labelled `chaos-load` is gone. Whether kind enforces NetworkPolicies at all
  depends on its network plugin (see the note at the top of that file).

## Apply and remove (run from the repo root)

```bash
kubectl --context kind-kube-resolve apply -f k8s/manifests/00-namespaces.yaml -f k8s/manifests/networkpolicies/workloads.yaml
kubectl --context kind-kube-resolve apply -f k8s/manifests/workloads/chaos-app-oom.yaml
kubectl --context kind-kube-resolve delete -f k8s/manifests/workloads/chaos-app-oom.yaml
```

One scenario at a time: delete the previous one before applying the next. Never apply the whole `workloads` folder: it would start every scenario at once.
The bad rollout is the exception to delete-first: apply `chaos-app-bad-rollout.yaml` on top of a healthy `chaos-app`, and apply `chaos-app.yaml` again to go back (this also resets `replicas` to 2 if a scale action changed it).

## Not done yet in 9c

The k6 Jobs are described in `09c-k6.md`. Also, the tasks `deploy`, `deploy-pvc` and `remove` in `apps/chaos-app/Taskfile.yaml` point at `apps/chaos-app/manifests/`, which does not
exist: the manifests live in `k8s/manifests/workloads/`. I did not change that file.
