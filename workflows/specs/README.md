# Workflow specifications

One document per workflow: what it does, its trigger, the nodes it contains and how they connect. The workflows are built in the n8n editor and exported to `../exports/`; the Code-node JavaScript is in `../code/` and the queries in `../sql/`. The documents are generated from the exports, so they list the nodes exactly as exported.

Every workflow that is called returns the same envelope: `ok`, `data`, `error`. There are 18 workflows, numbered 01 to 18; 08 is exported as three files, so there are 20 export files.

| Workflow | Trigger | What it does | Calls | Called by |
|---|---|---|---|---|
| [01 ingest](01-ingest.md) | webhook (Alertmanager) | Receives Alertmanager alerts; creates, updates, reopens or resolves incidents | 02 orchestrator, 17 settings | - |
| [02 orchestrator](02-orchestrator.md) | called | Drives an incident from alert to decision and action | 03 diagnose, 04 ai-analyze, 05 policy, 06 notify, 16 remediate | 01 ingest, 15 slack-investigate |
| [03 diagnose](03-diagnose.md) | called | Read-only evidence from Kubernetes, Prometheus and Loki | 17 settings | 02 orchestrator |
| [04 ai-analyze](04-ai-analyze.md) | called | Gemini analysis of the evidence, validated | 13 config | 02 orchestrator |
| [05 policy](05-policy.md) | called | The deterministic decision | 13 config | 02 orchestrator |
| [06 notify](06-notify.md) | called | Posts and updates the Slack message | 17 settings | 02 orchestrator, 07 approval-callback, 11 escalation-timer, 18 thread-sync |
| [07 approval-callback](07-approval-callback.md) | webhook (Slack) | Handles Approve and Reject clicks | 06 notify, 14 slack-verify, 16 remediate | - |
| [08 remediate-restart](08-remediate-restart.md) | called | Restarts a Deployment | 09 verify, 17 settings | 16 remediate |
| [08 remediate-rollback](08-remediate-rollback.md) | called | Rolls a Deployment back one revision | 09 verify, 17 settings | 16 remediate |
| [08 remediate-scale](08-remediate-scale.md) | called | Scales a Deployment up one step | 09 verify, 13 config, 17 settings | 16 remediate |
| [09 verify](09-verify.md) | called | Checks recovery after an action | 13 config, 17 settings | 08 remediate-restart, 08 remediate-rollback, 08 remediate-scale |
| [10 error-handler](10-error-handler.md) | error trigger | Records and reports failures of the automation | 17 settings | - |
| [11 escalation-timer](11-escalation-timer.md) | schedule, every minute | Expires approvals, escalates stalled incidents | 06 notify, 13 config | - |
| [12 reporting](12-reporting.md) | schedule, daily and weekly | Daily and weekly summaries | 17 settings | - |
| [13 config](13-config.md) | called | Returns the policy | - | 04 ai-analyze, 05 policy, 08 remediate-scale, 09 verify, 11 escalation-timer |
| [14 slack-verify](14-slack-verify.md) | called | Checks the Slack request signature | - | 07 approval-callback, 15 slack-investigate |
| [15 slack-investigate](15-slack-investigate.md) | webhook (Slack) | The `/investigate` command | 02 orchestrator, 14 slack-verify, 17 settings | - |
| [16 remediate](16-remediate.md) | called | Router: restart, scale or rollback | 08 remediate-restart, 08 remediate-rollback, 08 remediate-scale | 02 orchestrator, 07 approval-callback |
| [17 settings](17-settings.md) | called | Shared addresses and tuning values | - | 01 ingest, 03 diagnose, 06 notify, 08 remediate-restart, 08 remediate-rollback, 08 remediate-scale, 09 verify, 10 error-handler, 12 reporting, 15 slack-investigate, 18 thread-sync |
| [18 thread-sync](18-thread-sync.md) | schedule, every 15 seconds | Mirrors the timeline into the Slack thread | 06 notify, 17 settings | - |

Nodes named `Settings` (Execute Workflow into `17 settings`) and `Config` (into `13 config`) sit right after the trigger of the workflows that need shared values or the policy; code reads them by node name, so keep those names.
