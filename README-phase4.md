# Phase 4 (policy, restart, verify, kill switch): what is in this zip

Everything is a final-name file in the repo's own paths. Unzip over the repo. Files that already exist are overwritten
with their updated version: `workflows/code/5-notify-blocks.js`, `workflows/sql/notify-load.sql`,
`workflows/sql/notify-store-ref.sql` (header only), `workflows/specs/02-orchestrator-and-06-notify.md` and
`tests/integration/phase3-diagnose.sh`. Three more files need your decision, so they are in `patched-existing/`
(diff them, then copy): `tests/README.md`, `tests/integration/phase2-ingest.sh`, `workflows/README.md`.

## New
- `policies/policy.yaml`, `scripts/policy.py`, `scripts/policy-seed.sh`, `scripts/kill-switch.sh`
- `workflows/code/8-policy-decide.js` ... `12-verify-evaluate.js`
- `workflows/sql/config-load.sql`, `policy-context.sql`, `decision-record.sql`, `action-request.sql`, `action-finish.sql`,
  `verify-load.sql`, `verify-finish.sql`, `escalate.sql`
- `workflows/specs/04-policy-remediate-verify.md` (node by node: 13 config, 05 policy, 08 remediate-restart, 09 verify, orchestrator additions)
- tests: 5 unit files, `tests/sql/phase4.sh`, `tests/integration/phase4-policy.sh`, `tests/fixtures/policy/`, `tests/fixtures/alertmanager/oomkilled-firing.json`

## One small change to an existing script (not in the zip)
The policy tools need PyYAML. Add it to the base packages in `scripts/install-tools.sh`:
```bash
sed -i 's/make rsync ca-certificates gnupg/make rsync ca-certificates gnupg python3-yaml/' scripts/install-tools.sh
bash scripts/install-tools.sh
```

## Order
1. `bash scripts/policy-seed.sh` (validates `policies/policy.yaml`, loads it; `dry_run` stays **on**).
2. Run `tests/run.sh unit` and `tests/run.sh sql` (no n8n needed).
3. Build in the n8n UI, in this order, each as in `04-policy-remediate-verify.md`:
   `13 config`, `05 policy`, `09 verify`, `08 remediate-restart` (it calls 09), then the `02 orchestrator` additions.
   Also paste the new `5-notify-blocks.js` and `notify-load.sql` into `06 notify`.
4. Activate all, then `tests/run.sh integration`. The Phase 4 part forces dry-run and never touches the cluster.
5. Optional, once: the live restart test at the bottom of the spec.

## What was verified, and what was not
Run for real in a sandbox, from a clean copy of your repo plus the Phase 3 files plus this zip: all unit tests (including
the policy file validator on 15 deliberately broken files), all SQL tests on Postgres 16 as a role with only SELECT,
INSERT and UPDATE, including eight parallel restart requests for one incident (exactly one passes). I also broke the
guards on purpose (no cooldown, no race gate, dry runs counting) and confirmed the tests fail each time. One real bug
was found that way and fixed in `action-request.sql` before shipping.
**Not run:** anything in n8n, the integration script, `scripts/kill-switch.sh` and `policy-seed.sh` against your Docker
stack, and a real restart or verify against the cluster. The verify checks are tested against recorded-shape responses.
