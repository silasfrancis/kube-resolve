# Phase 6 install note (AI analysis with Gemini)

Unzip over the repo (`unzip -o phase6.zip` from the repo root). It contains only new or changed files.

## 1. Check the repo side (2 minutes)
```bash
python3 scripts/policy.py validate && bash scripts/policy-seed.sh     # the seed now writes 10 rows
tests/run.sh unit && tests/run.sh sql                                 # expect 283 and 311, all green
task ai:eval                                                          # recorded eval, no network: exits 0
```

## 2. Set the AI limits for your own project (before the first real call)
Open Google AI Studio, find your project's rate-limit page, and look at the Flash model you want to use. Edit `ai:` in
`policies/kube-resolve/policy.yaml` (`model`, `max_calls_per_minute`, `max_calls_per_day`) so the limits are **below** yours,
then `python3 scripts/policy.py validate && bash scripts/policy-seed.sh`. The committed numbers are placeholders.
For the eval, put `GEMINI_API_KEY=...` in `.env` (see `.env.example`). Never paste a key in chat or into a zip.

## 3. n8n (the full node tables are in `workflows/specs/06-ai-analyze.md`)
1. Create the credential `gemini-api` (Google Gemini (PaLM) API).
2. Build `04 ai-analyze`. Test it **alone** first with pinned data `{ "incident_id": <a kr-test incident with evidence> }`.
3. In `02 orchestrator` add `AI analyze` between `Diagnose` and `Notify update` (On Error: Continue).
4. Repaste, from the first line of real SQL / code:
   - `05 policy`: `Load context` <- `workflows/sql/policy-context.sql`; `Decide` <- `workflows/code/8-policy-decide.js`
   - `06 notify`: `Load incident` <- `workflows/sql/notify-load.sql`; `Build Slack message` <- `workflows/code/5-notify-blocks.js`
     (**put your own `SLACK_CHANNEL_ID` and `GRAFANA_URL` back in the two lines at the top**)
5. Tell me the first thing that behaves differently from the spec (the list of likeliest spots is at the bottom of the spec).

## 4. Integration tests
```bash
KR_SKIP_GEMINI=1 bash tests/integration/phase6-ai.sh   # never calls Gemini
bash tests/integration/phase6-ai.sh                    # one real call
bash tests/integration/phase5-approval.sh              # still 51 passed (it now switches the AI off for itself)
```
Phases 2 to 5 integration scripts now switch the AI off for their run and restore it, so they never spend Gemini calls.

## 5. First real measurement
`task ai:eval:live` (about 11 requests). Keep `ai/eval/results/diagnose-v1.md`; it replaces the hand-written numbers.

## What changed in tests you already have
`tests/sql/phase3.sh`, `tests/sql/phase4.sh` (one more empty column in the `notify-load` checks; 10 policy rows instead of 9) and
`tests/unit/policy-file.test.js` (10 headings). Nothing else of the earlier tests changed.
