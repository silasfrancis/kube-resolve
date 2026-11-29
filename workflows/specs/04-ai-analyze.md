# 04 ai-analyze

## Purpose

Asks Gemini to analyse the incident's evidence and stores the validated answer. It decides first whether a call should happen at all (AI enabled, evidence present, call limits not reached, evidence changed), redacts the evidence again, validates the answer against a schema, and records invalid or unavailable outcomes instead of losing them.

## Trigger

Execute Workflow, from `02 orchestrator`.

## Input and output

Input: `incident_id`. Output: the envelope with the stored analysis row, or a skipped result.

## Nodes

In execution order.

| Node | Type | What it does | Code or SQL |
|---|---|---|---|
| Execute Workflow Trigger | Execute Workflow Trigger | Entry point. Receives the inputs listed under Input and output. |  |
| Config | Execute Workflow | Calls `13 config` and keeps the policy for the nodes after it. |  |
| Load context | Postgres | Loads the incident, the evidence of the newest diagnosis run, recent call counts and the newest valid analysis. | `workflows/sql/ai-context.sql` |
| Prompt | Edit Fields | Holds the system prompt as the string field `diagnose`, so the prompt is edited in n8n and the Code node only references it. The reference copy in the repository is `workflows/ai/prompts/diagnose-v1.txt`. | |
| Build prompt | Code | Decides whether the model is called, and builds the system and user prompt from redacted, size-capped evidence (the prompt text comes from the Prompt node). When a call limit is reached it builds an `unavailable` row instead. | `workflows/code/17-ai-build-prompt.js` |
| Needs model? | IF | True: call the model. False: go straight to Record?. |  |
| Gemini chain | Basic LLM Chain | Basic LLM Chain that sends the prompt. The model is the Gemini sub-node. On error the error output is used. |  |
| Record? | IF | True when there is a row to store. |  |
| Validate | Code | Parses the answer and checks it against the analysis schema, including that every cited evidence reference was in the prompt. Produces a `valid` or `invalid` row. | `workflows/code/18-ai-validate.js` |
| Provider error | Code | Turns a model failure (timeout, rate limit, bad key, outage) into an `unavailable` row. | `workflows/code/19-ai-provider-error.js` |
| Save analysis | Postgres | Stores the analysis row, including invalid answers and their errors. | `workflows/sql/ai-analysis-insert.sql` |
| Return skipped | Code | Returns the envelope for a skipped call with nothing to store. |  |
| Return | Code | Returns the envelope with the stored analysis. |  |
| Gemini model | Google Gemini Chat Model | Google Gemini Chat Model sub-node with the Gemini credential. Its model name must match `ai.model` in the policy. |  |

## Connections

- Execute Workflow Trigger -> Config
- Config -> Load context
- Load context -> Prompt
- Prompt -> Build prompt
- Build prompt -> Needs model?
- Needs model? (true) -> Gemini chain
- Needs model? (false) -> Record?
- Gemini chain -> Validate
- Gemini chain (error output) -> Provider error
- Record? (true) -> Save analysis
- Record? (false) -> Return skipped
- Validate -> Record?
- Provider error -> Record?
- Save analysis -> Return

## Calls and called by

Calls: `13 config`.

Called by: `02 orchestrator`.

## Reads and writes

Reads `incidents`, `evidence`, `ai_analyses`, the policy `ai` heading and the prompt text of the `Prompt` node. Writes `ai_analyses`. Sends redacted evidence to Gemini.

## Failure behaviour

Every failure mode ends as a stored row (`invalid`, `unavailable`, with a reason such as `rate_limited_local`), so Slack can say so and the policy decides without the AI. If the `Prompt` node has no text the workflow fails, `02 orchestrator` records an error event and the incident carries on with the rules alone. The workflow has a 120 second execution timeout. The workflow's Error Workflow is `10 error-handler`.
