# `04 ai-analyze` and the changes around it

**What this adds, in one paragraph.** After `03 diagnose` has collected evidence, a new workflow `04 ai-analyze` sends a redacted copy of
it to Gemini and asks for one JSON answer: the likely cause, how sure it is, which evidence it rests on, and at most one suggested action.
The answer is checked by code (a validator) before anything uses it, stored in `ai_analyses`, and shown in Slack in its own section.
`05 policy` then reads it. **The AI analyses and presents; the policy is written by people and decides.** The AI never changes how an action runs (rules below). If Gemini is slow, rate
limited, down or wrong, the incident goes through on the findings and the rules alone, and Slack says the AI was not available.

An everyday comparison: the AI is a colleague who reads the incident notes and writes a suggestion on a sticky note. The policy is the
manager with the rulebook. The sticky note can make the manager more careful ("this might be a config problem, let's ask a person"),
but it can never make the manager break a rule.

## The rules (what policy does with an analysis)

| Situation | What happens |
|---|---|
| `ai` heading missing, or `ai.enabled: false` | The AI is skipped. Nothing is sent to Gemini, no row is stored, the decision is made from the findings and the rules alone. |
| Analysis is `unavailable` or `invalid`, or its confidence is below `ai.min_confidence` (`high` in the committed policy) | Shown in Slack, **ignored by policy**. The rules decide on the findings alone. |
| The AI's category is in the action's `blocked_categories` (for example `config` for a restart), its confidence reaches `ai.min_confidence`, and it does **not conflict** with the findings (the findings name no cause, or the same one) | The action is blocked, like a finding would. The AI can only **add** blocks; it can never remove one that the findings raised. |
| The AI's category **conflicts** with the findings (both name a cause and the causes differ) | The findings and the rules decide. A note `ai_conflicts_with_findings` shows both views to the person. |
| The AI disagrees with the policy action (says `none` or another action) | **Nothing changes.** An automatic action stays automatic, an action in mode `approval` still waits for a person. A note `ai_differs` shows the disagreement in Slack. |
| `ai.mode: propose`, the alert type has no action in `alert_actions`, the AI proposes one of the four allowlisted actions | That becomes the candidate. **It always needs approval**, even if the action's mode is `auto`. Every guard still applies (kill switch, allowlist, Deployment only, cooldown, attempts). If a guard refuses it, the reason `ai_proposal_not_allowed` is recorded next to the real reason. |
| `ai.mode: advisory` (the committed default) | The AI never proposes an action for an alert type that has none. |
| AI `params` (for example replicas for scale) | **Never used.** Policy returns `params: {}`. Scale and rollback work out their own numbers inside their workflows. |

The database guards in `action-request.sql` are unchanged, so even a bug in the snippet cannot skip them.

## The `ai` policy heading (new, optional)

```yaml
ai:
  enabled: true
  mode: advisory            # advisory | propose
  model: gemini-2.5-flash   # also what the Gemini node of 04 must use
  min_confidence: high      # low | medium | high
  max_calls_per_minute: 4   # counted in the database, across all incidents
  max_calls_per_day: 50     # rolling 24 hours
  max_evidence_chars: 24000 # how much evidence goes into one prompt (about 6000 tokens)
```

The three numbers and the model are **placeholders**: open your project's rate-limit page in Google AI Studio, look at the limits of the
Flash model you want, and set the two call limits **below** them. Free-tier limits and model names change; check before relying on them.
Removing the whole heading switches the AI off. After editing: `python3 scripts/policy.py validate && bash scripts/policy-seed.sh` (the
seed now writes **10** rows).

**Free tier and privacy.** Google may use free-tier inputs and outputs to improve its products, and human reviewers may read them.
That is why evidence is redacted twice (once in `03`, again in `04`) and why nothing beyond the redacted evidence is ever sent.
Do not point this at a cluster whose logs you would not want a third party to read.

## Why validation is in a Code node and not a Structured Output Parser

The plan suggested the n8n Structured Output Parser. This design uses the Basic LLM Chain **without** a parser and validates the text in
`18-ai-validate.js` instead, because (1) a parser that rejects the answer makes the chain fail and the rejected text is lost, while the
audit trail should keep it (`ai_analyses.validation_status = 'invalid'`, with the errors); (2) the same file also runs in the eval and in
the unit tests, so there is one definition of "valid"; (3) it checks things a schema cannot: that every evidence ref was really in the
prompt. If you still want a parser later, add it as a second line of defence; do not remove the validator.

## Nodes of `04 ai-analyze` (exact names; the snippets look them up)

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | field `incident_id` (Number). Save the workflow before another workflow can see the field |
| 2 | `Config` | Execute Workflow | `13 config`, wait on. Settings: On Error = Continue (regular output). If it fails, the step is skipped as "disabled" |
| 3 | `Load context` | Postgres | Execute Query, credential `incident-store`, query `workflows/sql/ai-context.sql` (paste from the first line of real SQL), Query Parameters `{{ [Number($('Execute Workflow Trigger').first().json.incident_id)] }}`. Settings: **Always Output Data on** |
| 4 | `Build prompt` | Code, Run Once for All Items | paste `workflows/code/17-ai-build-prompt.js` |
| 5 | `Needs model?` | IF | Boolean: `{{ $json.run }}` is true. **False output goes to `Record?`** |
| 6 | `Gemini chain` | Basic LLM Chain | after the true output of 5. Source for Prompt: *Define below*; Prompt: `{{ $json.user }}`. Chat Messages: add one of type **System** with `{{ $json.system }}`. Leave "Require Specific Output Format" **off**. Settings: Retry On Fail on (Max Tries 2, Wait 5000 ms), On Error = **Continue (using error output)** |
| 6a | `Gemini model` | Google Gemini Chat Model (sub-node of 6) | credential `gemini-api`. Model: expression `{{ $('Build prompt').first().json.model }}`; if the field does not take an expression, pick the model from the list and keep `ai.model` in the policy equal to it. Options: Temperature `0`, Max Output Tokens `2048` (some models spend part of this on thinking) |
| 7 | `Validate` | Code, Run Once for All Items | after the **success** output of 6. Paste `workflows/code/18-ai-validate.js` |
| 8 | `Provider error` | Code, Run Once for All Items | after the **error** output of 6. Paste `workflows/code/19-ai-provider-error.js` |
| 9 | `Record?` | IF | Boolean: `{{ Boolean($json.row) }}` is true. Inputs: the false output of 5, and 7, and 8 (drag all three into it). **False output goes to `Return skipped`** |
| 10 | `Save analysis` | Postgres | Execute Query, `incident-store`, query `workflows/sql/ai-analysis-insert.sql`, Query Parameters `{{ [JSON.stringify($json.row)] }}`. Settings: Always Output Data on |
| 11 | `Return` | Code, Run Once for All Items | see below |
| 12 | `Return skipped` | Code, Run Once for All Items | see below |

`Return`:
```js
const r = $input.first().json;
if (!r.analysis_id) return [{ json: { ok: false, data: null, error: 'incident not found, nothing stored' } }];
return [{ json: { ok: true, data: { analysis_id: Number(r.analysis_id), status: r.status, category: r.category || null,
  confidence: r.confidence || null, proposed_action: r.proposed_action || null, reason: r.reason || null }, error: null } }];
```
`Return skipped` (nothing to store: AI off, no evidence, or the same evidence was already analysed):
```js
const r = $input.first().json;
return [{ json: { ok: true, data: { analysis_id: r.existing_analysis_id || null, status: 'skipped', reason: r.reason || null }, error: null } }];
```

Workflow Settings: **Timeout Workflow on, 120 seconds** (a safety net: the caller continues even if this never answers), Error Workflow
`10 error-handler` (see `07-reliability.md`).

**What each result looks like.** `Build prompt` always returns `{ incident_id, run, status, reason, row }`:
- `run: true`: Gemini is called; `Validate` or `Provider error` produces the row.
- `run: false`, `row: null`: skipped (`disabled`, `no_evidence`, `already_analyzed`): nothing stored.
- `run: false`, `row` set: a **call limit** was reached (`rate_limited_local`): an `unavailable` row is stored so Slack can say so.

## Changes to existing workflows

| Workflow | Change |
|---|---|
| `02 orchestrator` | New node `AI analyze` (Execute Workflow, `04 ai-analyze`, wait on, `incident_id` = `{{ Number($('Execute Workflow Trigger').first().json.incident_id) }}`, On Error = **Continue (regular output)**) **between `Diagnose` and `Notify update`**. Nothing else changes. The new order is: `Diagnose` -> `AI analyze` -> `Notify update` -> `Decide` |
| `05 policy` | `Load context`: repaste `workflows/sql/policy-context.sql` (new last column `ai`). `Decide`: repaste `workflows/code/8-policy-decide.js` |
| `06 notify` | `Load incident`: repaste `workflows/sql/notify-load.sql` (new column `ai`, before `summary`). `Build Slack message`: repaste `workflows/code/5-notify-blocks.js` **and put your own `SLACK_CHANNEL_ID` and `GRAFANA_URL` back in the two lines at the top** |
| `13 config` | nothing (it already returns the whole policy, including `ai`) |

Slack now shows, in this order: *Observed*, *Evidence* (from direct checks), **AI hypothesis** (labelled "not verified", with the cited
evidence ids), *Decision* (with AI notes such as `ai_differs`), *Approval*, *Action*. The footer says `AI: <category>, <confidence>`,
`AI unavailable`, `AI answer rejected`, `AI off` or `AI did not run`. Model text is escaped, so it cannot ping anyone or add links.

## What is stored and where

- `ai_analyses`: one row per attempt: `prompt_version`, `model`, `evidence_ids` (what the model was given), `output` (the answer; kept
  even when invalid, for the audit), `validation_status` (`valid`, `invalid`, `unavailable`), `validation_errors` (a list of errors, or
  `{reason, message}` for `unavailable`), `latency_ms`. Reasons: `rate_limited_local`, `rate_limited`, `timeout`, `auth_error`,
  `provider_unavailable`, `provider_error`.
- `incident_events`: one `outcome` event per row (actor type `ai`, step `ai-analyze`); the policy `decision` event now also carries
  `ai` (status, used, category, confidence, proposed action, relation) and `notes`.

## Failure behaviour (defined, tested where it can be)

| What fails | What happens |
|---|---|
| Gemini times out, 429, 5xx, bad key | Chain error output -> `Provider error` -> row `unavailable` with the reason. Policy ignores it. The incident continues. Slack says why |
| The answer is not JSON, breaks the schema, cites evidence that was never sent, or asks for an action outside the four | Row `invalid` with the error codes. Policy ignores it. Slack says "failed validation" and shows none of its text |
| A call limit (minute or day) is reached | No call. Row `unavailable` / `rate_limited_local` |
| The same evidence was already analysed | No call, nothing stored (`already_analyzed`) |
| `13 config` fails or the policy has no `ai` heading | AI skipped as `disabled` |
| Postgres fails in `Load context` or `Save analysis` | The workflow errors; `02` continues (On Error: Continue); the error handler (`10`) records it |
| `04` itself hangs | The 120 s workflow timeout ends it; `02` continues |
| A log line tries to give orders to the model | Logs are wrapped as untrusted data and the prompt says to ignore orders in them; whatever the model answers still has to pass the validator and policy |

## Build order and what to expect

1. `python3 scripts/policy.py validate && bash scripts/policy-seed.sh` (expect **10** rows) and run `tests/run.sh unit` and `sql` (green).
2. Create the credential `gemini-api` (type: Google Gemini (PaLM) API; API key from Google AI Studio). Never paste the key in chat.
3. Build `04` node by node. Save after node 1 so other workflows can see `incident_id`. **Test it alone first**: open `04`, Execute
   Workflow with pinned trigger data `{ "incident_id": <the id of a kr-test incident that already has evidence> }`.
   - After `Build prompt`: `run: true`, `user` starts with `INCIDENT`, `allowed_refs` lists `ev_<id>`s, `system` begins "You are the diagnosis assistant".
   - After `Gemini chain`: the answer text in a field (I expect `text`; if it is called something else the `Validate` snippet needs that name, tell me).
   - After `Validate`: `status: valid` (or `invalid` with `row.validation_errors` telling you why). After `Save analysis`: a row.
4. Add `AI analyze` to `02`, then repaste the four changed snippets and queries (table above).
5. Once: `task ai:eval:live` (about 11 requests) and keep `ai/eval/results/diagnose-v1.md`; that is the first real measurement.

## First-run checks (the likeliest places n8n differs from this spec; report the first one that behaves differently)

- The Basic LLM Chain's **System** message field and its output field name (`text`?). `Validate` also accepts `output` and `response.text`.
- The error output of the chain: does the item carry the message in `error`? `Provider error` reads `error`, `error.message`, `message`.
- Whether the Gemini model field accepts the expression for the model name.
- Whether Max Output Tokens `2048` is enough (an answer cut off in the middle is `invalid_json`; raise it).
- Whether `Record?` receives items from three nodes (a node input can take several connections).
- That `Always Output Data` on `Load context` gives one empty item for an unknown incident (then `Build prompt` returns `no_evidence`).
