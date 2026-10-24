# Phase 2: incident ingest and basic notify

Everything here is a spec, code to paste, SQL, samples and tests. The n8n workflows are built by hand in the UI.
Move the folders into the repo like this: `sql/` to `db/queries/`, `code/` to `n8n/code/`, `samples/` to
`n8n/samples/`, `slack/` to `docs/slack/`, `tests/` to `n8n/tests/` (then fix the two relative paths in
`tests/snippets.test.js`, or just leave the folder as it is).

| File | What |
|---|---|
| `01-ingest.md` | Node-by-node spec for `01 ingest` |
| `02-orchestrator-and-06-notify.md` | Specs for the `02 orchestrator` stub, `06 notify`, and the Slack app setup |
| `code/1..5-*.js` | Code-node snippets, pasted as they are |
| `sql/*.sql` | The four queries used by the Postgres nodes |
| `samples/` | Three Alertmanager payloads and `send.sh` to post them |
| `slack/manifest.yaml` | Slack app manifest |
| `tests/snippets.test.js` | Runs the exact snippets with fake n8n globals |

## Tests you can run now (no cluster needed)
```bash
node --test phase2/tests/snippets.test.js     # 15 tests, Node 22 was used
```

## Build order in the UI
1. Create credentials (`docs/n8n-credentials.md`) plus `slack-bot`.
2. `06 notify`, then `02 orchestrator`, then `01 ingest` (it calls 02, which calls 06).
3. Activate `01 ingest`, then run the sequence below.

## Expected results once built
Use `phase2/samples/send.sh <file> prod`. Deploy chaos-app first for real owner lookups; otherwise the name
guess gives the same workload and records `workload_resolved: false`.

| Send | Expect |
|---|---|
| `alertmanager-crashloop-firing.json` | 1 incident, `deployment/chaos-app`, status `new`, one Slack message |
| same again | no new incident, one more `alert_update` event, no new Slack message |
| `alertmanager-crashloop-one-pod-resolved.json` | still firing (the other pod fails), one more `alert_update` |
| `alertmanager-crashloop-all-resolved.json` | incident `resolved` with a `state_change` event |
| firing again within 30 minutes | the same incident reopened, `reopen_count` 1 |
| firing again after 30 minutes | a new incident |

## What was verified, and what was not
- Verified in a throwaway Postgres 16 using your real migration: all firing and resolved cases above, pending
  approval closing, a 20-way race (one incident, no errors), and the two notify queries.
- Verified by `node --test`: all five snippets, including a full run of the sample payload that produces the
  documented fingerprint hash.
- Not verified: anything inside n8n 2.43.5 or Slack (node field names, Merge behaviour, Crypto output shape,
  Slack blocks format). The first-run checks in each spec list exactly what to look at.
