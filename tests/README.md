# tests/

Tests that run **without a Kubernetes cluster**. Integration tests talk to the n8n webhooks the way Alertmanager
does (an HTTP POST with the bearer token) and then check what landed in Postgres. The folder grows with every
phase; see "Rules for every phase" below.

```bash
tests/run.sh unit          # Code-node snippets and other pure logic. Needs only Node 22.
tests/run.sh sql           # queries against a throwaway Postgres with the real migrations. Needs Docker.
tests/run.sh integration   # fixtures posted to the running n8n. Needs the stack up, not the cluster.
tests/run.sh all           # everything (default). Exit code is non-zero if anything failed.
```

## Layout
| Path | What |
|---|---|
| `fixtures/<source>/` | Input payloads, shared by every layer. `alertmanager/` today; later `slack/`, `ai/` |
| `unit/` | Runs the exact snippets from `workflows/code/` with fake n8n variables (`node --test`) |
| `sql/` | `run.sh` starts a Postgres of the stack's version, applies `db/migrations`, runs `ingest.sh` |
| `integration/phaseN-*.sh` | One script per phase; `run.sh` runs them all in order |
| `lib/common.sh`, `lib/n8n.sh` | `check`, `expect`, `poll`, `db`, `post_alert`, `reset_test_data`, `require_n8n` |

## Running the integration tests
On the VM, from the repo root, with the stack up and workflows `01 ingest`, `02 orchestrator` and `06 notify`
**active** (the production webhook URL is used):
```bash
tests/run.sh integration
KR_SKIP_SLACK=1 tests/run.sh integration     # skip the check that needs the Slack app
```
From your PC after `bash scripts/push-to-vm.sh`: `ssh -t oracle-vm 'cd kube-resolve && tests/run.sh integration'`.

| Variable | Default | Meaning |
|---|---|---|
| `N8N_URL` | `http://127.0.0.1:5678` | where n8n listens |
| `N8N_WEBHOOK_BASE` | `webhook` | use `webhook-test` while a workflow is open in the editor listening for a test event |
| `KR_WEBHOOK_TOKEN_FILE` | `compose/secrets/alertmanager_webhook_token` | the bearer token |
| `KR_PSQL_CMD` | `docker compose ... exec -T postgres psql -U postgres -d incidents` | any command that reads SQL on stdin |
| `KR_SKIP_SLACK` | unset | `1` skips checks that need a Slack message to have been posted |
| `KR_SKIP_GEMINI` | unset | `1` skips the one scenario of `phase6-ai.sh` that calls Gemini for real (the integration tests of phases 2 to 5 switch the AI off themselves) |

## Safety
- Every fixture uses the namespace `kr-test`. `reset_test_data` deletes **only** incidents with that namespace
  (their events, approvals and actions go with them through `on delete cascade`). Real incidents are not touched.
- Created incidents make `06 notify` post a real Slack message in your channel (title mentions `kr-test`).
- Pods in `kr-test` do not exist, so ingest's API lookup gets a 404 and falls back to the name guess.
  The expected workload is identical, so the tests pass with or without a cluster running.

## Current coverage
| Phase | Where | Checks |
|---|---|---|
| 2 | `unit/snippets.test.js` | 5 snippets, 15 tests, including a full chain run that must produce the documented fingerprint |
| 2 | `sql/ingest.sh` | created, duplicate, resolved, reopen in and out of the window, remediating and awaiting-approval handling, ignored, 20-way race, notify queries (16 checks) |
| 2 | `integration/phase2-ingest.sh` | firing, duplicate, one pod resolved, all resolved, reopen, new incident after the window, wrong token, malformed payload, 20-request burst (27 checks) |
| 3 | `unit/diagnose.test.js` | `6-diagnose-plan.js`, `7-diagnose-evidence.js`, `5-notify-blocks.js` against recorded Kubernetes, Prometheus and Loki responses (`fixtures/kubernetes/`, 6 failure scenarios): request planning, redaction, hints, partial evidence, size caps, Slack evidence section (22 tests) |
| 3 | `sql/phase3.sh` | `orchestrator-start`, `diagnose-load`, `evidence-insert`, `notify-load`, run as a role with n8n_app's rights (29 checks) |
| 3 | `integration/phase3-diagnose.sh` | firing alert starts the investigation, evidence and diagnose outcome stored (partial without kr-test pods), duplicate does not investigate again, reopen investigates again |
| 4 | `unit/policy.test.js` | `8-policy-decide.js`: every rule (kill switch, allowlist as a list with `*` patterns, Deployments only, blocked causes, cooldown, attempts, modes), all reasons reported, fails closed (19 tests) |
| 4 | `unit/remediate.test.js` | `9-remediate-restart-request.js` and `10-remediate-restart-result.js`: patch content, name validation, dry run, failure handling (7 tests) |
| 4 | `unit/verify.test.js` | `11-verify-init.js` and `12-verify-evaluate.js`: the five recovery checks, unreadable data is never "recovered", deadline, worse, progress deadline (11 tests) |
| 4 | `unit/notify-decision.test.js` | Decision and Action sections of the Slack message (7 tests) |
| 4 | `unit/policy-file.test.js` | `scripts/policy.py` with `policies/kube-resolve/{policy.yaml,schema.json}`: 34 broken files are rejected with readable messages, strict YAML reading (duplicate keys, yes/no, dates, numbers), SQL only upserts and deletes this app's stale rows, and a made-up second application proves nothing in the script is kube-resolve specific (48 tests; needs python3-yaml and python3-jsonschema) |
| 4 | `sql/phase4.sh` | `config-load`, `policy-context`, `decision-record`, `action-request` (every guard incl. the allowlist with patterns and malformed values, dry run, 8 parallel callers), `action-finish`, `verify-load/finish`, `escalate`, notify columns, policy seed, per-application scoping of policy_config and kill-switch survival (130 checks) |
| 4 | `integration/phase4-policy.sh` | dry-run restart, kill switch through `scripts/kill-switch.sh`, not allowlisted, no action for the type, approval mode, cooldown, max attempts escalates. Saves and restores `policy_config`; never changes the cluster |
| 5 | `unit/slack.test.js` | `13-slack-verify-prepare.js` and `14-slack-verify-compare.js` with real HMACs (valid, tampered body, wrong secret, replayed timestamp, future timestamp, malformed headers), `15-slack-approval-parse.js` (clicks, bad values, foreign response URL) and `16-investigate-parse.js` (usage errors, injection-looking input) (21 tests) |
| 5 | `unit/notify-approval.test.js` | the Approval section of the Slack message: buttons while pending, who decided, expired, no buttons once the incident moved on (10 tests) |
| 5 | `sql/phase5.sh` | `approval-request`, `approval-decide` (every refusal, double click, 8-way approve/reject race), the approved path of `action-request` (one action per approval, dry run included, kill switch, cooldown and allowlist still apply, 8 parallel callers), `approval-sweep`, `stale-escalate`, `slack-user-allowed`, the approval column of `notify-load`, and `ingest-resolved` for an `analyzed` incident (101 checks) |
| 5 | `integration/phase5-approval.sh` | bad, missing, stale and tampered signatures (401), unauthorized click, approve (dry run) with a replayed request, reject, a click after expiry, an alert that clears while waiting, the escalation timer (expired approval, stuck `verifying` incident), `/investigate` (approver, stranger, bad usage, duplicate). Needs a test copy of the real signing secret in `compose/secrets/slack_signing_secret`. Saves and restores `policy_config`; never changes the cluster |
| 6 | `unit/ai.test.js` | `17-ai-build-prompt.js`, `18-ai-validate.js`, `19-ai-provider-error.js`: when Gemini is not called (off, no evidence, same evidence, per-minute and per-day limits), what is sent (ids, priority order, size budget, logs as untrusted data with `<` escaped so a log cannot close the tag, second redaction, sanitised labels), 30 ways an answer can be invalid, redaction of the stored answer, error classification; the prompt file, the schema, the validator constants and the three redaction lists are kept identical; the JS validator and the JSON schema are compared on a corpus (61 tests) |
| 6 | `unit/policy-ai.test.js` | how `8-policy-decide.js` uses the analysis: ignored when off, invalid, unavailable or low confidence; the AI category can block but never unblock; disagreement turns automatic into approval; propose mode (always approval, every guard still applies, refusals recorded as `ai_proposal_not_allowed`); params never used (26 tests) |
| 6 | `unit/notify-ai.test.js` | the AI hypothesis section of the Slack message (own section, labelled unverified, unavailable and invalid wording, escaping of model text, size cap) and the AI notes in the Decision section (12 tests) |
| 6 | `unit/ai-eval.test.js` | `ai/eval/run.js`: the cases equal what the diagnose snippets produce, no secret in the cases, the committed recorded run and its pinned numbers, thresholds and exit codes, every metric with made-up answers (unsafe recommendation, unsafe automatic action, overconfidence, injection, invalid, unavailable), the Gemini call against a stub (key in a header, retries, errors) (21 tests) |
| 6 | `sql/phase6.sh` | `ai-context` (evidence of the newest diagnose run only, 60-row cap, call counters that ignore our own refusals, newest valid analysis), `ai-analysis-insert` (all three statuses, NULL output, timeline event, unknown incident, bad status), and the `ai` column of `policy-context` and `notify-load` (35 checks) |
| 6 | `integration/phase6-ai.sh` | AI off in policy, no `ai` heading, the local call limit stops a call while the incident is still analysed, and (unless `KR_SKIP_GEMINI=1`) one real Gemini call: row stored, refs are real evidence, decision records the analysis. Saves and restores `policy_config`; never changes the cluster |

## What was verified, and what was not
- Phase 6: `unit` (283 tests) and `sql` (311 checks in five files) were run for real on Node 22 and Postgres 16 with your migrations,
  and the new tests were mutation-checked (each of 27 deliberate breakages of the snippets and queries made a test fail).
  `integration/phase6-ai.sh` has only been syntax-checked: it needs your n8n with `04 ai-analyze` built and a Gemini credential.
  The Gemini call in `ai/eval/run.js` was tested against a stub only; it has never talked to Google. The committed recorded answers in
  `ai/eval/recorded/` are **hand-written**, so the eval numbers they give say nothing about Gemini until you run `task ai:eval:live`.
- Phase 5 (before Phase 6): `unit` (163 tests) and `sql` (276 checks in four files) were run for real on Node 22 and Postgres 16 with your migrations.
  `integration/phase5-approval.sh` has only been syntax-checked: it needs your n8n with workflows 07, 11, 14 and 15 built, and
  the real Slack signing secret.
- `unit` and `sql` were run for real (Node 22, Postgres 16, your migration).
- `integration` was run against a private stand-in that executes the real snippets and SQL behind an HTTP
  server, to shake out the scripts themselves (27 of 27 passed, and the runner exits 1 when n8n is down).
  It has **not** been run against your real n8n 2.43.5: that depends on the workflows being wired as specced.
  The Slack check was not exercised at all.

## Rules for every phase  (copy into SESSION_CONTEXT.md)
1. Every phase that adds or changes a workflow also adds tests here. No phase is finished without them.
2. New input shapes go in `fixtures/<source>/`, using the `kr-test` namespace and workload `kr-test-app`.
3. Every new Code-node snippet in `workflows/code/` gets a unit test that runs the file itself, not a copy.
4. Every new or changed query in `workflows/sql/` gets a case in `tests/sql/`.
5. Add `integration/phaseN-<name>.sh`: post fixtures to the n8n webhooks, assert on Postgres. It must pass with no
   cluster, so stub or degrade at the edges (fixtures instead of the API, Slack and Gemini checks skippable).
   Scenarios that really need Kubernetes belong to `chaos/` (Phase 9), not here.
6. Only ever delete test data by the `kr-test` namespace. Never truncate tables.
7. Update the coverage table above and keep `tests/run.sh all` green. CI (Phase 9) just calls it.
