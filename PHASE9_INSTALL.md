# Phase 9: everything in one place

Unzip at the repo root: it only adds or replaces the files listed here. It replaces every earlier phase 9 zip (`phase9a`, `phase9b`, `phase9c`, `phase9c-rollout`,
`phase9j`, `phase9k`, `phase9ci`), so you can delete those.

If you applied an earlier version of this zip or `phase9k`, remove the files that no longer exist (a kustomize version of the k6 Jobs that was dropped, and the first k6 version):

```bash
rm -rf k6/Taskfile.yaml k8s/k6/base k8s/k6/{cpu,crash,errors,fulldisk,latency,oom,rollout,smoke,steady}/ chaos
```

9a (`17 settings`) and 9b (`12 reporting`) are already on your side and your snippets are newer than mine, so they are not repeated;
only `workflows/specs/09a-settings.md` is updated, to your schema (`cluster.api_url`, `urls.grafana_public`).

## What is in it

| Area | Files |
|---|---|
| Chaos manifests (`k8s/manifests/workloads/`) | new: `chaos-app-oom`, `-crash`, `-cpu`, `-bad-image`, `-bad-rollout`; changed: `chaos-app-pvc` (missing StorageClass), `chaos-app-fulldisk` (Service added) |
| `k6` namespace and policy | `k8s/manifests/00-namespaces.yaml`, `k8s/manifests/networkpolicies/workloads.yaml` (selects every `part-of: kube-resolve` pod; allows `monitoring` and `k6`) |
| k6 scenarios | `k6/<scenario>.js` (nine, the only copy of each script), `k6/manifests.sh` (generates the manifests), `k8s/k6/<scenario>.yaml` (generated: ConfigMap + Job, with a header that says so) |
| CI | `.github/workflows/chaos-app.yaml`, `docs/ci-chaos-app.md` |
| Demo (no cluster needed) | `tests/demo.sh`, `tests/README.md`, `tests/fixtures/alertmanager/crashloop-allowlisted.json` |
| Handoff | `SESSION_CONTEXT.md` (for the next chat, Phase 10) |
| Specs | `workflows/specs/09c-chaos-manifests.md`, `09c-k6.md`, `09a-settings.md`, `08b-saturation-alert.md` (the CPU demo no longer uses a script) |

## Order on the VM (Linux, from the repo root)

```bash
kubectl --context kind-kube-resolve apply -f k8s/manifests/00-namespaces.yaml -f k8s/manifests/networkpolicies/workloads.yaml
task -t apps/chaos-app/Taskfile.yaml load                                  # builds both images and loads them into kind
kubectl --context kind-kube-resolve apply -f k8s/manifests/workloads/chaos-app.yaml
kubectl --context kind-kube-resolve apply -f k8s/k6/smoke.yaml             # first k6 run
kubectl --context kind-kube-resolve -n k6 logs -f job/k6-smoke
kubectl --context kind-kube-resolve delete -f k8s/k6/smoke.yaml            # stop; delete before applying a scenario again
```

Then run `steady` once for the baseline (read `p(95)`, set `P95_MS` in `k6/steady.js`, then `bash k6/manifests.sh`, delete and apply `steady` again). After that, one scenario at a time:
for `oom`, `crash`, `cpu` and `fulldisk` apply the matching `chaos-app-<name>.yaml` first and delete it afterwards; for `rollout` follow `09c-k6.md`.
Details, pass criteria and what to check first: `workflows/specs/09c-chaos-manifests.md` and `09c-k6.md`.

## CI secrets (GitHub, repository secrets)

`DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN` (an access token with Read and Write). See `docs/ci-chaos-app.md`.

## Not tested on a real cluster

The YAML parses, the k6 scripts pass against a mock of the chaos app (k6 v2.2.0), and `actionlint` accepts the workflow. Nothing has run on your cluster or on GitHub yet.
Check first: `docker pull grafana/k6:2.2.0`, `smoke` connecting (NetworkPolicy, `k6` namespace label), and the `pvc` scenario's alerts (I expect two incidents).

## Live testing, in this order

**Before anything (5 minutes)**
1. The zip is applied and the old files deleted (list at the top). All workflows are published. `17 settings` holds your real channel ID and Grafana URL.
2. `EAI_AGAIN`: `docker exec kube-resolve-n8n-1 nslookup kube-resolve-control-plane` must answer (n8n is on the `kind` network; check the name, then the host firewall). Without it every diagnosis has only `collection_error` evidence.
3. `dry_run.enabled: true` in the policy (it is). Leave it on for the first pass.

**Step 1: the demo (no cluster needed).** `bash tests/demo.sh`. It checks n8n, Postgres, the policy and Slack together. Watch your channel. `bash tests/demo.sh clean` afterwards.
It was only run against a stub, so the first surprise is likely in how n8n answers (HTTP code for the malformed payload, the final status in step 4).

**Step 2: the cluster side.** Apply namespaces and policy, `task -t apps/chaos-app/Taskfile.yaml load`, apply `chaos-app.yaml`, then the `smoke` Job: apply `k8s/k6/smoke.yaml`, follow its logs, delete it. Then `steady` once (note p95).

**Step 3: each scenario, one at a time, dry run on.** Delete the previous one first.

| Scenario | Start | Alert (after) | Expect |
|---|---|---|---|
| bad image | apply `chaos-app-bad-image.yaml` | `KRImagePullBackOff` (2 min) | rollback proposed and refused (no earlier revision) |
| pvc | apply `chaos-app-pvc.yaml` | `KRPVCPending` (5 min), probably `KRPodPending` too | notify only; two incidents is my guess |
| oom | apply `chaos-app-oom.yaml`, apply `k8s/k6/oom.yaml` | `KRContainerOOMKilled` | notify only, diagnosis names memory |
| crash | apply `chaos-app-crash.yaml`, apply `k8s/k6/crash.yaml` (can take 20+ min) | `KRPodCrashLooping` (2 min in backoff) | restart recorded as a dry run |
| cpu | apply `chaos-app-cpu.yaml`, apply `k8s/k6/cpu.yaml` | `KRHighCPU` (about 3 min) | Slack Approve/Reject; after Approve a dry-run `scale` 1 to 2 |
| rollout | apply `k8s/k6/rollout.yaml`, a minute later apply `chaos-app-bad-rollout.yaml` | `KRDeploymentUnavailable` (3 min) | Approve; dry-run rollback; k6 shows no user errors |

After each: `select id, status, alert_type from incidents order by id desc limit 3;` and `select action_type, status, dry_run, left(result::text,120) from actions order by id desc limit 3;`.

**Step 4: real runs (only after step 3 looks right).** For `cpu` and `rollout`: set `dry_run.enabled: false`, `bash scripts/policy-seed.sh`, run one scenario, watch recovery and `resolved`, flip it back to `true` and re-seed.
Careful with `crash`: `CrashLoopBackOff: restart` is automatic, so with dry run off it restarts with no click.

**Step 5: keep the numbers** (k6 `steady` baseline, time to alert, MTTA/MTTR from `12 reporting`): they are the README's results table in Phase 10.

## Next

You: live testing above, and export the workflows. Me: Phase 10 (README, diagram, runbooks, decisions doc, demo script), next session, with `SESSION_CONTEXT.md`.
