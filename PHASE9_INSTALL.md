# Phase 9: everything in one place

Unzip at the repo root (it only adds or replaces the files listed here). Everything older is replaced by this zip: you can delete
`phase9a`, `phase9b`, `phase9c`, `phase9c-rollout`, `phase9j`, `phase9k` and `phase9ci`. If you ever applied `phase9k`, delete its `chaos/` folder.
9a (`17 settings`) and 9b (`12 reporting`) are already on your side and your snippets are newer than mine, so they are not repeated;
only `workflows/specs/09a-settings.md` is updated, to your schema (`cluster.api_url`, `urls.grafana_public`).

## What is in it

| Area | Files |
|---|---|
| Chaos manifests (`k8s/manifests/workloads/`) | new: `chaos-app-oom`, `-crash`, `-cpu`, `-bad-image`, `-bad-rollout`; changed: `chaos-app-pvc` (missing StorageClass), `chaos-app-fulldisk` (Service added) |
| `k6` namespace and policy | `k8s/manifests/00-namespaces.yaml`, `k8s/manifests/networkpolicies/workloads.yaml` (selects every `part-of: kube-resolve` pod; allows `monitoring` and `k6`) |
| k6 scenarios | `k6/<scenario>.js` (nine, the source), `k6/manifests.sh` (rebuilds the manifests), `k8s/k6/<scenario>.yaml` (generated: ConfigMap + Job) |
| CI | `.github/workflows/chaos-app.yaml`, `docs/ci-chaos-app.md` |
| Specs | `workflows/specs/09c-chaos-manifests.md`, `09c-k6.md`, `09a-settings.md`, `08b-saturation-alert.md` (the CPU demo no longer uses a script) |

## Order on the VM (Linux, from the repo root)

```bash
kubectl --context kind-kube-resolve apply -f k8s/manifests/00-namespaces.yaml -f k8s/manifests/networkpolicies/workloads.yaml
task -t apps/chaos-app/Taskfile.yaml load                                  # builds both images and loads them into kind
kubectl --context kind-kube-resolve apply -f k8s/manifests/workloads/chaos-app.yaml
kubectl --context kind-kube-resolve apply -f k8s/k6/smoke.yaml             # first run
kubectl --context kind-kube-resolve -n k6 logs -f job/k6-smoke
kubectl --context kind-kube-resolve delete -f k8s/k6/smoke.yaml            # stop; delete before applying a scenario again
```

Then run `steady` once for the baseline (read `p(95)`, set `P95_MS` in `k6/steady.js`, `bash k6/manifests.sh`). After that, one scenario at a time:
for `oom`, `crash`, `cpu` and `fulldisk` apply the matching `chaos-app-<name>.yaml` first and delete it afterwards; for `rollout` follow `09c-k6.md`.
Details, pass criteria and what to check first: `workflows/specs/09c-chaos-manifests.md` and `09c-k6.md`.

## CI secrets (GitHub, repository secrets)

`DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` (an access token with Read and Write). See `docs/ci-chaos-app.md`.

## Not tested on a real cluster

The YAML parses, the k6 scripts pass against a mock of the chaos app (k6 v2.2.0), and `actionlint` accepts the workflow. Nothing has run on your cluster or on GitHub yet.
Check first: `docker pull grafana/k6:2.2.0`, `smoke` connecting (NetworkPolicy, `k6` namespace label), and the `pvc` scenario's alerts (I expect two incidents).

## Next

You: export the workflows. Me: the end-to-end demo (Alertmanager fixtures to the n8n webhook, then a signed `/investigate`), no cluster needed.
