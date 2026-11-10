# Phase 8c: rollback and hardening. Install note

Unzip over the repo. **Changed (replace yours; they also contain everything from 8a):** `policies/kube-resolve/schema.json`, `workflows/sql/action-request.sql`,
`workflows/code/11-verify-init.js`, `workflows/code/12-verify-evaluate.js`.
**New:** `workflows/code/24-remediate-rollback-plan.js`, `25-...-request.js`, `26-...-result.js`, `workflows/specs/08c-rollback.md`,
`k8s/manifests/networkpolicies/workloads.yaml`, `kube-resolve-system.yaml`, `scripts/netpol-check.sh`, `scripts/host-firewall.sh`, `scripts/check-secrets.sh`, `docs/hardening.md`.
`policy.yaml` is not in the zip: the lines to add are in `workflows/specs/08c-rollback.md` section 1.

## Add four tasks to `Taskfile.yaml` (inside `tasks:`, two-space indent; `KC` is the variable your Taskfile already defines)
```yaml
  cluster:netpol:
    desc: Apply the NetworkPolicies (they protect only if the cluster's network plugin enforces them)
    cmds:
      - '{{.KC}} apply -f k8s/manifests/networkpolicies/'

  netpol:check:
    desc: Test whether the NetworkPolicies are really enforced
    cmds:
      - bash scripts/netpol-check.sh

  host:firewall:
    desc: Show (dry run) the host firewall plan; add --apply through the script to enable it
    cmds:
      - bash scripts/host-firewall.sh

  secrets:check:
    desc: Check that secrets are ignored, not tracked, not world-readable and not in files
    cmds:
      - bash scripts/check-secrets.sh
```
Also make sure `.gitignore` has the line `backups/` (the secrets check fails without it).

## Order
1. Policy lines and seed, re-paste `Request action` (restart and scale workflows), `Init loop` and `Evaluate`.
2. Build `08 remediate-rollback`, add the third output to `16 remediate`, test as a dry run (spec section 5).
3. `task secrets:check`, then `task cluster:netpol` and `task netpol:check` (expect `NOT ENFORCED` on a plain kind cluster; that is a result, not an error), then `task host:firewall` (dry run first; keep your SSH session open before `--apply`).

Verified in Claude's sandbox: the rollback guard on eight cases in a real Postgres (allowed, rollout too old at 61 minutes and allowed at exactly 60, no previous revision for null and for to >= from, missing and text params) and scale still correct;
the three rollback snippets on fake Kubernetes data (picks the newest older revision, skips an identical template, removes `pod-template-hash`, ignores ReplicaSets of other Deployments, refuses a StatefulSet, handles unreadable responses, an accepted-but-not-applied patch counts as failed);
the `rollback_applied` verify check; the existing unit tests (110 of 110);
`netpol-check.sh` with a stubbed kubectl in three situations (enforced, not enforced, too tight); `host-firewall.sh` with stubs (dry run changes nothing, apply adds the SSH rule before enabling, refuses without an SSH port or with a bad argument);
`check-secrets.sh` on test repos (planted secrets, tracked secret paths, loose permissions and a short key are caught; a clean repo passes).
**Not verified:** anything in n8n or on your cluster or VM; whether kind's default plugin enforces NetworkPolicy (the check script finds out); the real JSON patch against your API server.
No new tests were added (testing rule).
