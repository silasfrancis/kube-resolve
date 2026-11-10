# Phase 8b: `HighCPU` saturation alert. Install note

Unzip over the repo. Changed (replace yours): `policies/kube-resolve/schema.json`, `k8s/manifests/monitoring/alert-rules.yaml` (new group at the end only),
`workflows/code/6-diagnose-plan.js`, `7-diagnose-evidence.js`, `16-investigate-parse.js`, `docs/verify-alerting.md` (corrected, see below).
New: `scripts/chaos-cpu.sh`, `workflows/specs/08b-saturation-alert.md`. `policy.yaml` is not in the zip: add `  HighCPU: scale` under `alert_actions:` (spec section 2).
**Start with `workflows/specs/08b-saturation-alert.md`.**

`docs/verify-alerting.md` correction: the Alertmanager service is `kps-alertmanager` (your values set `fullnameOverride: kps`), not the name I wrote before, and it is not a NodePort, so the
checks need a running `kubectl port-forward` first. The Prometheus StatefulSet is `prometheus-kps-prometheus`.

Verified in Claude's sandbox: `promtool check rules` passes for the whole rules file; `promtool test rules` with synthetic series shows `KRHighCPU` does not fire at 3 minutes, fires at 10 minutes for the one pod above 80% with the right labels and summary,
and ignores a low-usage pod, a pod in `monitoring`, and a pod with no CPU limit; the `HighCPU` plan (all requests present, no stray backslashes in the PromQL, StatefulSet refused), the `cpu_near_limit` hint (96% used, 62% throttled, 2 replicas; no hint at 20%) and the existing diagnose, snippet and policy unit tests (88 of 88);
`policy.py validate` accepts `HighCPU`; `chaos-cpu.sh` builds the right `kubectl run` command with a stubbed kubectl and refuses bad arguments.
**Not verified:** anything against the real cluster or n8n, the real PromQL against your Prometheus data (cAdvisor metric labels can differ), and whether the load really keeps one pod at its limit (that is the first thing the demo shows). No new tests were added (testing rule).
