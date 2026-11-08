# workflows/

The n8n workflows are built by hand in the editor. This folder holds what you paste into them and the specs.
Exported workflow JSON goes in `workflows/exports/` once the workflows are finished (credentials are never exported).

| Folder | What |
|---|---|
| `specs/` | Node-by-node build specs: `01-ingest.md`, `02-orchestrator-and-06-notify.md`, `03-diagnose.md`, `04-policy-remediate-verify.md`, `05-approval-flow.md`, `06-ai-analyze.md` |
| `code/` | Code-node snippets, pasted as they are (`1-validate-split.js` ... `19-ai-provider-error.js`; `17-ai-build-prompt.js` carries a copy of `ai/prompts/diagnose-v1.txt`, refreshed by `task ai:sync`) |
| `sql/` | Queries for the Postgres nodes |

Every snippet and query is covered by `tests/` (see `tests/README.md`). Change one here and run `tests/run.sh unit`
and `tests/run.sh sql`.
