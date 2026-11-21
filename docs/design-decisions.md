# Design decisions

Each entry says what was decided, why, and what it costs.

## 1. The AI recommends, a deterministic policy decides
Gemini returns structured JSON. `05 policy` validates it and makes the decision from rules in Git. The AI never executes anything.
- The action must be one of an allowlisted set. Anything else is rejected by the validator.
- The AI analyses the evidence and presents it to a person; the policy, written by people, decides. The AI's category can add a block only when its confidence is `high` and it does not conflict with the diagnosis findings. When it disagrees, conflicts or is less confident, the policy stands (a restart stays automatic, a rollback still waits for approval) and the person sees both views. In `propose` mode an AI proposal always needs approval and passes every guard.
- Numbers (replica counts, steps) are never taken from the AI or from an approval; they are computed from the live Deployment and bounded by policy.
- Why: a model is wrong sometimes and logs can contain prompt injection. The blast radius should not depend on the model being right.
- Cost: the AI cannot be the clever part of the remediation. It explains; rules act.

## 2. State lives in Postgres, never in a running workflow
Incident state, approvals, cooldowns and attempt counts are rows. A Slack click starts a fresh execution that reads the row; nothing waits open for a human.
- Why: n8n can restart mid-incident. `11 escalation-timer` sweeps stale incidents from the database, so a restart loses no incident.
- Cost: more SQL than a workflow that just waits.

## 3. Guards run inside one SQL statement
Kill switch, allowlist, cooldown, attempt limit, approval validity and scale bounds are checked in `workflows/sql/action-request.sql`, and the incident row is the race gate. `05 policy` applies the same rules earlier only so Slack can say why.
- Why: a workflow editing mistake cannot skip a guard that is not in the workflow.

## 4. Alerting does not depend on n8n
Prometheus and Alertmanager live in the cluster. Critical alerts and a Watchdog heartbeat also go straight to Slack, so alerting survives n8n being down. n8n runs outside the cluster, so a cluster failure does not take down the responder.
- Cost: the fallback and Watchdog routes are configured but have not been seen working yet.

## 5. n8n calls the Kubernetes REST API with ServiceAccount tokens
No `kubectl`, no kubeconfig, no Execute Command node. Two ServiceAccounts: a read-only one for diagnosis and a narrow write one used only by `remediate-*` workflows. TLS is verified against the cluster CA.
- Why: this is how an external automation platform would be granted access in production, and the calls return structured JSON.

## 6. Slack approvals only through a real Slack app
Signatures are verified on every request in one shared sub-workflow (`14`). The Send-and-Wait operation is not used (a security update on 1 Oct 2026 made it unsuitable). Only approvers listed in the policy can approve or run `/investigate`. One approval authorizes exactly one action, and a dry run uses it up.

## 7. Dry run is a policy setting, on by default
The whole flow runs, including guards and the approval click, but nothing is sent to Kubernetes. The action is recorded with `dry_run = true` and the incident returns to `analyzed`. Dry runs do not count toward cooldown or attempt limits.

## 8. Rollback without Argo CD
`08 remediate-rollback` does what `kubectl rollout undo` does: it patches the pod template back to the newest older ReplicaSet whose containers differ. A guard refuses when there is no previous revision or when the current revision is older than the policy limit (then it is probably not a bad rollout).

## 9. Verification is a real check
A successful API response is not recovery. `09 verify` checks that the action was applied, the rollout completed, pods are Ready, restart counts stopped rising, and the alert cleared in Prometheus. An action type with no check stays pending and ends `deadline_exceeded`, so it can never be reported recovered by mistake.

## 10. Policy per application, in Git
`policies/<app>/policy.yaml` plus a JSON Schema, validated before loading into `policy_config`. Empty `policy_config` means notify only (fail closed). Allowlists name cluster, namespace and workload; `*` is allowed only inside a name with at least three literal characters.

## 11. One diagnose workflow
One `03 diagnose` branches on the alert type instead of one sub-workflow per type. It also stores a deterministic `hints` row (likely category, strong or weak signals) that policy uses and the AI receives.

## 12. Evidence is redacted before it leaves the cluster side
Redaction runs when the bundle is built and again before the prompt. Log text is wrapped as data in the prompt. Free-tier Gemini data may be used by Google, so evidence is also minimised and capped.

## 13. Failures of the automation are data too
`10 error-handler` records every failed production execution in `system_errors` and posts to Slack. Metrics about the system are SQL views, not a second monitoring system.

## 14. No Terraform, no event exporter, no Argo CD
One VM does not need Terraform (setup is `scripts/` and tasks). Detection is Prometheus and Loki only; events are read from the Kubernetes API at investigation time. Argo CD was left out on purpose: nothing complex.

## 15. The Slack thread is a copy of the timeline
Every step already writes a row to `incident_events`. `18 thread-sync` posts each new row once, as a sentence, in a thread under the incident's first message. No workflow has to remember to notify, so nothing can happen silently, and a refused click or a failed step is as visible as a success.
- Cost: up to 15 seconds of delay, and an extra scheduled workflow. Things that happen before an incident exists (an unauthorized `/investigate`, a bad signature) have no timeline and are not in any thread.

## 16. A thread does not grow forever
`slack.thread_hours` (in `17-settings`) rotates the thread: when an incident has something new to say and its first message is older than that, `18 thread-sync` posts a fresh alert message and continues there, and the old thread gets a closing line. A quiet incident is never rotated. 0 turns it off.

## 17. Workflows are built in the n8n editor and exported to Git
Community Edition has no built-in Git source control. Workflow JSON is exported to `workflows/exports/` (credentials are never exported). Code-node logic is JavaScript, kept in `workflows/code/`; SQL in `workflows/sql/`; node-by-node specs in `workflows/specs/`.
