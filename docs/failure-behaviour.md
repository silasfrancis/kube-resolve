# What happens when something fails

Short table of designed behaviour. **Status**: *seen* = observed on this stack, *built* = implemented, not yet seen, *Phase 7* = added by `07-reliability.md`.
Principle: the incident state lives in Postgres, never in a running execution; alerting for critical alerts also goes straight to Slack without n8n.

| Failure | What the system does | Status |
|---|---|---|
| Kubernetes API unreachable or DNS fails (`EAI_AGAIN`) | `03 diagnose` stores `collection_error` evidence rows and carries on; AI says unknown / low; policy will not restart on missing evidence | seen |
| Loki or Prometheus unreachable | Same: partial evidence with `collection_error` rows | built |
| Kubernetes API fails during a remediation | `08` records the action as `failed`; `09` does not run; the incident is escalated | built |
| Gemini unavailable, rate limited or answers invalid JSON | An `ai_analyses` row (`unavailable` or `invalid`) is stored; Slack says so; policy ignores the AI and decides on rules | seen (invalid), built (unavailable) |
| Our own AI call limit reached | No call; `unavailable` row with reason `rate_limited_local` | built (a test of it failed earlier; see session notes) |
| Slack message cannot be posted | The incident state is unaffected (it is in Postgres); the message is missing until the next update | built, audit Slack node settings |
| Postgres down while an alert arrives | `01` fails before answering, Alertmanager retries; critical alerts still reach Slack through the fallback receiver | Phase 7 (needs the `Respond OK` change) |
| Postgres down for everything else | Nothing can be recorded; `10` cannot write either; n8n execution history shows the failures | known limit |
| A workflow fails with nobody handling it | `10 error-handler` records it in `system_errors` and posts to Slack | Phase 7 |
| A step fails where the incident id is known (`Diagnose`, `AI analyze` in `02`) | `error` event on the incident timeline; the flow continues | Phase 7 |
| n8n restarts mid-incident | Incidents stuck in `new`, `investigating`, `remediating` or `verifying` are escalated by `11` after `escalation.stale_minutes`; waiting approvals expire by time | built |
| The VM is lost | Prometheus and Alertmanager live in the cluster, so critical alerts and the Watchdog still reach Slack through the fallback receiver. See `docs/recovery.md` | built |
| Duplicate or flapping alerts | One open incident per fingerprint; recurrences inside the reopen window reopen it | built |
| Kill switch on | Nothing is changed in the cluster; decisions are recorded | built |
