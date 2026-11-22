# Update install

This zip holds every file that differs from the repo you uploaded (including the changes of the earlier update), so extract it over your repo.

## 1. Delete two files
- `live-testing.md` in the repo root (you keep `docs/live-testing.md`)
- `workflows/exports/18-thread-sync.json:Zone.Identifier`

## 2. Paste into n8n
| Workflow | Node | Paste |
|---|---|---|
| `03 diagnose` | `Build evidence` (Code) | `workflows/code/7-diagnose-evidence.js` |
| `05 policy` | `Decide` (Code) | `workflows/code/8-policy-decide.js` |
| `04 ai-analyze` | `Build prompt` (Code) | `workflows/code/17-ai-build-prompt.js` |
| `04 ai-analyze` | `Validate` (Code) | `workflows/code/18-ai-validate.js` |
| `02 orchestrator` | `Request approval` (Postgres) | `workflows/sql/approval-request.sql` |
| `09 verify` | `Init loop` (Code) | `workflows/code/11-verify-init.js` |
| `17 settings` | `Check and return` (Code) | `workflows/code/27-settings-check.js` |

`03 diagnose` also gets `workflows/code/6-diagnose-plan.js` in `Plan requests`. The other changed code and SQL files only have comments changed. Re-export the changed workflows into `workflows/exports/` afterwards.

Then, in `17 settings`, add this group to the JSON of the `Values` node (after `incident`). It is optional: without it the same numbers apply as defaults.
```json
"diagnosis": { "lookback_minutes": 30, "recent_rollout_minutes": 30, "cpu_near_limit_ratio": 0.8, "memory_near_limit_ratio": 0.9, "max_pods": 3, "log_tail_lines": 200, "max_log_lines": 100, "max_log_bytes": 8000, "max_events": 15 }
```
`docs/configuration.md` lists where every value lives and why. The 60 minute rollback age stays in `policy.yaml`, because the database guard reads it there.

## 3. Load the policy
```bash
python3 scripts/policy.py validate && bash scripts/policy-seed.sh
```
`alert_actions` is replaced by `category_actions`. Seeding removes the old key. Paste the code and seed the policy before you test: if only one of the two is done, every incident ends as notify only (safe, but nothing acts).
If you keep your own copy of `policy.yaml`, copy the `category_actions` heading, the `cpu` and `memory` entries in each `blocked_categories` list, and `ai.min_confidence: high`.

## 4. Refresh the AI eval (once)
```bash
task ai:eval:live
```
The AI categories are now `app_error, config, scheduling, storage, cpu, memory, deployment, unknown`. One recorded answer still says `resource` and shows as invalid until this runs.

## 5. Still to check in n8n (not in the repo)
- `08 remediate-rollback`: the Postgres nodes must use the `incident-store` credential, not `incident-store-fail`.
- `18 thread-sync`: connect the error output of `Post thread reply` to a `Stop and Error` node.

## 6. What you should see
| Situation | Decision |
|---|---|
| Crash with no recent change (either alert type) | restart, automatic |
| New image that never becomes Ready, an earlier revision exists | rollback, waits for your approval |
| Bad image on a Deployment with no earlier revision | notify only (`no_previous_revision`), no approval card |
| Rollout older than 60 minutes | notify only (`rollout_too_old`) |
| CPU saturation (`HighCPU`) | scale, waits for your approval |
| OOMKilled, missing config, PVC, unschedulable pod, unknown cause | notify only |
| AI disagrees or is less than highly confident | the rule stands; Slack shows both views |

## What changed
- Tunable values: the diagnosis thresholds (CPU and memory share, recent-rollout window, log and event limits) moved into a `diagnosis` group in `17 settings`; the verify window moved into `policy.yaml` (`verify.stable_minutes`). New guide `docs/configuration.md`.
- The action follows the cause the diagnosis finds (`category_actions`), not the alert type.
- `resource` is split into `cpu` and `memory`; "Insufficient cpu/memory on the nodes" counts as `scheduling`.
- `DeploymentUnavailable` now reads the status of the Deployment's pods, so a crash is seen as `app_error`. A recent image change with an earlier revision to return to counts as `deployment`, ahead of a crash it caused.
- A rollback is only proposed when there is an earlier revision with a different image and the current one is young enough.
- Earlier update: the AI never changes how an action runs; policy notes for every category; approval requests accept `auto`; no "Phase" wording; where to approve in `docs/live-testing.md`.
- `SESSION_CONTEXT.md` updated (sections 1C, 1D and 1E).

## Not built
- Full-disk detection (no alert or hint for an evicted pod yet).
- One incident per workload (two alerts for one fault still make two Slack messages).
