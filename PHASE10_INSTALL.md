# Phase 10: updated Taskfile, live testing guide, documentation, Slack incident thread

Unzip over the repo root. Nothing to delete. This replaces `kube-resolve-phase10a.zip` and its `PHASE10A_INSTALL.md`
(delete that file if you already unzipped it).

## Do these, in order
1. `task db:migrate` (new migration `20261118000000_incident_event_slack_thread.sql`; existing timeline rows are marked as already posted).
2. Build `18-thread-sync` in the n8n editor from `workflows/specs/10-thread-sync.md`, publish it, export it to `workflows/exports/`.
3. `task demo`, then look at the demo incident's Slack thread.

## Files
| File | What |
|---|---|
| `db/migrations/20261118000000_incident_event_slack_thread.sql` | columns that remember what was posted to Slack |
| `workflows/specs/10-thread-sync.md` | the workflow, node by node, what each row becomes, known gaps |
| `workflows/code/29-thread-format.js` | Code node: timeline rows to sentences, one reply per incident |
| `workflows/sql/thread-claim.sql`, `thread-mark.sql`, `thread-stuck.sql` | claim unposted rows, mark them posted, list what never reached Slack |
| `Taskfile.yaml` | adds `db:migrate`; everything from before (policy:seed, workload:*, k6:*, status, alerts, demo, 8-check rbac-test) |
| `README.md`, `docs/architecture.md`, `docs/design-decisions.md`, `docs/limitations-and-future-work.md`, `docs/runbooks.md`, `docs/live-testing.md` | documentation, updated for the thread |
| `docs/ci-chaos-app.md`, `docs/hardening.md`, `apps/chaos-app/README.md` | corrected (they described tasks, scripts and CI settings that no longer exist) |

## Not verified
- The formatter ran against sample rows here (Node, no n8n). The SQL and the migration were not run against your Postgres, and the Slack node's thread option was not tried: check the first run.
- `task --list` and `task --dry` only for the Taskfile.
- README results rows for k6, chaos and MTTR are empty until you have the numbers.

## Three stale comments I did not touch (they are in files you edit)
- `k8s/manifests/workloads/chaos-app.yaml` line 2 says the image is loaded with a task that no longer exists.
- `k8s/manifests/kind-config.yaml` line 2 names `scripts/kind-env.sh`, which does not exist.
- `policies/kube-resolve/policy.yaml` line 4 names `scripts/kill-switch.sh`, which does not exist.
