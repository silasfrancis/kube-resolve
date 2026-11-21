# Update install

Extract this zip over your repo (it holds only the files that changed). Then:

## 1. Delete two files
- `live-testing.md` in the repo root (you keep `docs/live-testing.md`)
- `workflows/exports/18-thread-sync.json:Zone.Identifier`

## 2. Paste two things into n8n
| Workflow | Node | Paste |
|---|---|---|
| `05 policy` | `Decide` (Code) | `workflows/code/8-policy-decide.js` |
| `02 orchestrator` | `Request approval` (Postgres) | `workflows/sql/approval-request.sql` |

Every other changed code or SQL file only has comments changed. You do not need to paste them.

## 3. Load the policy
```bash
python3 scripts/policy.py validate && bash scripts/policy-seed.sh
```
The only value that changed in `policy.yaml` is `ai.min_confidence: high`. The rest is notes: each category is explained, and so is how the AI is used.
If you keep your own copy of `policy.yaml`, set that one value and copy the notes you want.

## 4. Check in n8n (not in the repo)
- `08 remediate-rollback`: the Postgres nodes must use the `incident-store` credential, not `incident-store-fail`. The export in the repo still shows the old one.
- `18 thread-sync`: connect the **error output** of `Post thread reply` to `Stop and Error`, so Slack failures are not silent.
- After pasting, re-export `05 policy` and `02 orchestrator` into `workflows/exports/`.

## 5. What you should see now
| Situation | Decision |
|---|---|
| Crash, restart is `auto`, AI says `none` | restart runs automatically; Slack shows an `ai_differs` note |
| Bad rollout, findings say `deployment`, AI says `config` | rollback waits for your approval (buttons on the incident's main message); Slack shows both views |
| AI confidence below high | AI is ignored for the decision; shown in Slack only |
| AI proposes an action (only in `propose` mode) | always waits for approval |

## What changed
- Policy: the AI no longer turns an automatic action into an approval. Its category blocks an action only when confidence is high and it does not conflict with the findings.
- `policy.yaml`: notes for every category and each action.
- Approval requests accept actions in mode `auto` (needed when the AI proposes one).
- "Phase" wording removed from specs, docs, comments and tests. Kubernetes `phase` fields stay.
- `docs/live-testing.md` stage 5 says where the Approve button is.
- `SESSION_CONTEXT.md` updated (section 1C).
