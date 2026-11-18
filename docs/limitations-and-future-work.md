# Limitations and future work

## Known limitations
- **Community Edition has no RBAC, projects or workflow sharing.** One n8n cannot isolate teams internally; isolation comes from per-team ServiceAccounts, namespace allowlists and the policy.
- **Workflows are only in n8n's database until exported.** Workflow JSON in `workflows/exports/` must be re-exported after every UI change. A pasted SQL query in a Postgres node can drift from the file in `workflows/sql/`.
- **NetworkPolicies may not be enforced on kind.** kind's default network plugin may ignore them. To make them real, create the cluster with the default CNI disabled and install Calico or Cilium. The repository no longer contains the probe script.
- **Host firewall and secrets checks are not in the repository.** `docs/hardening.md` describes the intent; the helper scripts were removed.
- **Tokens are long-lived** ServiceAccount token Secrets. Short-lived tokens with a rotation workflow are future work. SOPS is not used.
- **Egress is not restricted**, and the `monitoring` namespace has no default-deny.
- **No scheduled backups.** `task db:backup` and `task db:restore-test` exist; nothing runs them on a schedule, and copies must be made off the VM by hand. The n8n encryption key is deliberately not copied by the script.
- **The Watchdog heartbeat pages nobody** if Slack stops receiving it; an external dead-man's switch is future work.
- **Slack thread gaps:** events before an incident exists (an unauthorized `/investigate`, a bad Slack signature) are in no thread, and a thread line appears up to 15 seconds after the event.
- **Thread rotation uses the Slack message age,** so an edited or deleted first message does not affect it; a deleted first message breaks the thread and is not handled.
- **No kill-switch helper.** The switch is a row in `policy_config`; there is no script or task to flip it.
- **The approval message for scale and rollback does not show the target** replica count or revision.
- **A bad rollout that shows up as `CrashLoopBackOff` ends as notify-only:** restart is refused for that cause and rollback is mapped only to `ImagePullBackOff` and `DeploymentUnavailable`.
- **Cooldown is per workload but the race gate is per incident:** two different alert types on one workload requested in the same instant could both pass. Rare.
- **`/investigate` has no `PVCPending` type and no pod names**, and a manual run does not link to an existing alert incident with a different alert type.
- **Gemini free tier:** the rate limits in the policy (4 per minute, 50 per day) are placeholders until read from the AI Studio console. Mean latency was about 21 seconds per incident in the eval.
- **The prompt-injection eval case failed** (see the README results). A `diagnose-v2` prompt is not written.
- **Detection gaps:** no alerts for error rate, latency, full filesystems, failed Jobs, missed CronJobs or quota exhaustion. The k6 `errors`, `latency` and `fulldisk` scenarios therefore test the application, not an alert.
- **The alert expressions in `alert-rules.yaml` were written without being tested against real load.**
- **Kubernetes `kube-` namespace prefix:** the namespace `kube-resolve-system` uses a prefix Kubernetes reserves by convention.

## Not built (decided)
- The diagnostic Job action, a node diagnoser, and alerts for failed Jobs, missed CronJobs and quota exhaustion.
- Argo CD / Argo Rollouts.
- The plan's CI (lint, kind, chaos, AI eval). CI only builds and pushes the chaos-app image.
- Unit and SQL test suites (replaced by `tests/demo.sh`).

## Future work
- Queue mode (Redis and workers) for n8n.
- A second kind cluster, to show one n8n serving several teams.
- Short-lived tokens through the TokenRequest API and a rotation workflow.
- Error-rate, latency and storage alerts; Job, CronJob and quota alerts; a node diagnoser.
- A "category to action" mapping so the diagnosis can choose between restart and rollback.
- A diagnostic Job action (a short k6 probe as an independent health check).
- Incident memory for Gemini (pgvector runbooks) and generated postmortems.
- Scheduled backups, restore validation, and an external heartbeat check.
- A CI check that compares each Postgres node in `workflows/exports/` with its file in `workflows/sql/`.
- Ticketing and security-tool integrations.
