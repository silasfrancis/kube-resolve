# Phase 5: Slack approvals, `07 approval-callback`, `11 escalation-timer`, `/investigate`

What this phase adds, in one paragraph: when `05 policy` says `needs_approval`, the incident waits (`awaiting_approval`) and
the Slack message gets **Approve** and **Reject** buttons. A click goes to n8n through the Cloudflare tunnel, `14 slack-verify`
proves Slack sent it, `07` checks the person is an approver and the approval is still open, and only then calls
`08 remediate-restart`. An approval nobody answers expires and the incident is escalated by `11`. `/investigate` starts a
manual investigation. Nothing here changes how automatic (`mode: auto`) restarts work.

New workflows: `14 slack-verify` (sub-workflow), `07 approval-callback` (webhook), `11 escalation-timer` (schedule),
`15 slack-investigate` (webhook). Changed: `02 orchestrator`, `06 notify`, `08 remediate-restart`.
Only `01`, `07` and `15` have webhooks. `n8n.lefrancis.org` already exposes exactly `/webhook/slack-approval` and
`/webhook/slack-investigate` through the tunnel.

## Before building (in this order)

### 1. Policy: approvers and a mode to try
`policies/kube-resolve/policy.yaml` now has `escalation.stale_minutes` and the schema checks that `approvers` are Slack member
IDs. Put your own ID in (Slack: your profile, three dots, **Copy member ID**, it looks like `U024BE7LH`). The same list may run
`/investigate`. To try the flow by hand also set `actions.restart.mode: approval` (put it back to `auto` afterwards if you
want automatic restarts). Then on the VM:
```bash
python3 scripts/policy.py validate && bash scripts/policy-seed.sh
```
Keep `dry_run: enabled: true` until you have rehearsed the live test below.

### 2. Slack signing secret (never in a workflow, never in Git)
Code nodes cannot read env vars or `crypto`, and Community Edition has no Variables, so the secret is a file that only
workflow `14` reads. `compose/docker-compose.yaml` now bind-mounts `compose/secrets/slack_signing_secret` read-only at
`/files/slack_signing_secret`. Your compose already sets `N8N_RESTRICT_FILE_ACCESS_TO=/files`, so the Read/Write Files node may
read that one path and nothing else (the other secrets stay out of reach).

On the VM (the real value is not sent by `push-to-vm.sh`, secrets are never synced):
```bash
bash compose/scripts/gen-secrets.sh          # creates the placeholder file if it is missing
read -rs S && printf '%s' "$S" > compose/secrets/slack_signing_secret; unset S    # paste the Signing Secret, Enter
chmod 644 compose/secrets/slack_signing_secret
docker compose --env-file .env -f compose/docker-compose.yaml up -d n8n
```
The Signing Secret is in Slack: api.slack.com/apps, your app, **Basic Information**, **App Credentials**. While the file holds
the `REPLACE_ME` placeholder every Slack request is refused, which is the safe default.

**Spike (5 minutes, do it before building 14):** make a throwaway workflow: Manual Trigger, **Read/Write Files from Disk**
(Operation *Read File(s) From Disk*, File(s) Selector `/files/slack_signing_secret`). Execute it. You must see one item with a
binary field `data`. If you get an access error, send me the exact text; do not change `N8N_RESTRICT_FILE_ACCESS_TO`.

### 3. SQL: nothing to migrate
The `approvals` table already exists. New query files (paste each into its Postgres node): `approval-request.sql`,
`approval-decide.sql`, `approval-sweep.sql`, `stale-escalate.sql`, `slack-user-allowed.sql`. Changed: `action-request.sql`
(**five** parameters now), `action-finish.sql`, `notify-load.sql`. Check that `tests/run.sh sql` is green first.

## `14 slack-verify` (sub-workflow)

Purpose: say whether a request really came from Slack. Slack signs every request with the app's signing secret:
`HMAC-SHA256(secret, "v0:<timestamp>:<raw body>")`. The workflow recomputes it and compares.

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | Input data mode: *Define using fields below*. Fields (all String): `raw_body`, `timestamp`, `signature`, `now` (leave `now` empty, only tests use it) |
| 2 | `Read secret file` | Read/Write Files from Disk | Operation *Read File(s) From Disk*, File(s) Selector `/files/slack_signing_secret` |
| 3 | `Secret to text` | Extract From File | Operation *Extract From Text File*, Input Binary Field `data`, Destination Output Field `data` |
| 4 | `Prepare` | Code, Run Once for All Items | paste `workflows/code/13-slack-verify-prepare.js` |
| 5 | `HMAC` | Crypto | Action *Hmac*, Type *SHA256*, Value `{{ $json.base }}`, Property Name `computed`, Secret `{{ $json.secret }}`, Encoding *HEX* |
| 6 | `Compare` | Code, Run Once for All Items | paste `workflows/code/14-slack-verify-compare.js` |

It returns the usual envelope `{ ok, data, error }`. `error` is `secret_not_configured`, `empty_body`, `bad_timestamp`,
`stale_timestamp` (older or newer than 5 minutes: a captured request cannot be replayed later), `bad_signature_format` or
`bad_signature`.

**Required workflow settings (three dots, Settings):** *Save successful production executions* = **Do not save**, *Save failed
production executions* = **Do not save**, *Save execution progress* off, *Save manual executions* off. The secret passes
through the node outputs, and saved executions are stored in the database where anyone with editor access can read them. If
you ever need to debug, turn saving on for a moment, then delete those executions.

## `07 approval-callback`

Purpose: handle a click on Approve or Reject. Slack waits at most 3 seconds, so the answer goes out right after the signature
check and the real work continues afterwards.

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Webhook` | Webhook | HTTP Method POST, Path `slack-approval`, Authentication None, **Respond: Using 'Respond to Webhook' Node**, Add Option **Raw Body** on |
| 2 | `Raw body to text` | Extract From File | Operation *Extract From Text File*, Input Binary Field `data`, Destination Output Field `data` |
| 3 | `Verify signature` | Execute Workflow | `14 slack-verify`, wait on. Fields: `raw_body` = `{{ $json.data }}`, `timestamp` = `{{ $('Webhook').item.json.headers['x-slack-request-timestamp'] }}`, `signature` = `{{ $('Webhook').item.json.headers['x-slack-signature'] }}` |
| 4 | `Signature ok?` | IF | `{{ $json.ok }}` is true. False goes to node 5, true to node 6 |
| 5 | `Respond 401` | Respond to Webhook | Respond With *Text*, Response Body `bad signature`, Response Code 401. End of this branch. (Never say why it failed.) |
| 6 | `Respond 200` | Respond to Webhook | Respond With *No Data*, Response Code 200 |
| 7 | `Parse click` | Code, Run Once for All Items | paste `workflows/code/15-slack-approval-parse.js` |
| 8 | `Our button?` | IF | `{{ $json.ok }}` is true. False: the branch ends (a signed request that is not our button) |
| 9 | `Decide` | Postgres | `workflows/sql/approval-decide.sql`, Query Parameters `{{ [$json.approval_id, $json.incident_id, $json.user_id, $json.decision] }}` |
| 10 | `Outcome?` | Switch | on `{{ $json.outcome }}`: `approved` to output 1, `rejected` to output 2, fallback (Extra Output) to node 14 |
| 11 | `Notify approved` | Execute Workflow | output 1. `06 notify`, wait on, `incident_id` = `{{ Number($json.incident_id) }}`, `message_type` = `update` (shows "Approved by @you") |
| 12 | `Remediate restart` | Execute Workflow | `08 remediate-restart`, wait on, `incident_id` = `{{ Number($('Decide').item.json.incident_id) }}`, `requested_by` = `{{ $('Parse click').item.json.user_id }}`, `approval_id` = `{{ String($('Decide').item.json.approval_id) }}`. On Error: Continue |
| 13 | `Notify result` | Execute Workflow | `06 notify`, wait on, same fields as node 11. End |
| 14 | `Notify rejected` | Execute Workflow | output 2. `06 notify` as node 11. End |
| 15 | `Refusal text` | Code, Run Once for All Items | the fallback output of node 10. Connect it to nodes 16 and 18. Code below |
| 16 | `Has reply URL?` | IF | `{{ $json.url }}` is not empty. True to node 17 |
| 17 | `Tell the person` | HTTP Request | POST `{{ $json.url }}`, Send Body on, Body Content Type JSON, Specify Body *Using JSON*: `{{ JSON.stringify({ response_type: 'ephemeral', replace_original: false, text: $json.text }) }}`, no credential, Timeout 8000, On Error: Continue |
| 18 | `Expired?` | IF | a second connection from `Refusal text`: `{{ $json.reason }}` is equal to `expired`. True to node 19 |
| 19 | `Notify expired click` | Execute Workflow | `06 notify`, wait on, `incident_id` = `{{ Number($json.incident_id) }}`, `message_type` = `update` (the Slack message then shows "Expired" and no buttons). End |

`Refusal text` (paste this):
```js
const d = $('Decide').first().json;
const p = $('Parse click').first().json;
const TEXT = {
  not_authorized: 'You are not on the approver list, so this click did nothing.',
  already_decided: 'Someone already decided this approval.',
  expired: 'This approval expired before the click. The incident was escalated to a human.',
  incident_not_waiting: 'The incident is no longer waiting for approval (it may have resolved).',
  unknown_approval: 'That approval does not exist.',
  bad_decision: 'Unknown button.',
};
return [{ json: { url: p.response_url, reason: d.reason, incident_id: d.incident_id, text: TEXT[d.reason] || 'This click did nothing.' } }];
```
A refused click is a message, never an action. The database decides (`approval-decide.sql`, one statement, so two clicks cannot
both win): not an approver, already decided, expired and incident-no-longer-waiting are all refused and written to the incident
timeline with who tried. Approve leaves the incident `awaiting_approval` until `08` moves it to `remediating`; Reject returns it
to `analyzed`; an approval that expired but was never swept is expired and its incident escalated right there.

`07` stays running while `08` and `09` run (minutes). That is fine: Slack already got its 200.

## `08 remediate-restart`: two small changes
- `Execute Workflow Trigger`: add the field `approval_id` (String, optional).
- `Request action`: Query Parameters become
  `{{ [$json.incident_id, 'restart', '{}', $json.requested_by ?? 'policy', $json.approval_id ?? ''] }}` (five values; the query
  has five parameters now).

With an approval id the guards in `action-request.sql` change like this, and nothing else does: the incident must be
`awaiting_approval` (not `investigating` or `analyzed`), and the approval must be `approved`, belong to this incident and this
action, and not have been used before (`approval_invalid` otherwise). The kill switch, allowlist, cooldown and maximum attempts
still apply to an approved action. An approval is good for exactly one action, a dry run included.

## `02 orchestrator`: the `needs_approval` branch
`Which decision?` (Switch): add a rule `needs_approval` as **output 3** (keep `auto_remediate` as 1, `escalate` as 2, fallback
unchanged). New node:

| # | Node | Type | Settings |
|---|---|---|---|
| 12 | `Request approval` | Postgres | output 3. `workflows/sql/approval-request.sql`, Query Parameters `{{ [$('Execute Workflow Trigger').item.json.incident_id, $('Decide').item.json.data.action, JSON.stringify($('Decide').item.json.data.params ?? {})] }}` |

Connect `Request approval` to the existing `Notify result`. The Slack message is rebuilt from the database, so it shows the
buttons while the approval is pending and says "Could not be requested" with the reason in the timeline when it was refused
(kill switch on, no approvers configured, action not in `approval` mode).

## `06 notify`: two replacements, no new nodes
- `Load incident`: replace its query with `workflows/sql/notify-load.sql` (it now also returns the latest approval).
- `Build Slack message`: replace the code with `workflows/code/5-notify-blocks.js`.
The buttons are `kr_approve` and `kr_reject`, value `<approval id>:<incident id>`. Approve asks "Are you sure?" first.

## `11 escalation-timer`

Purpose: nothing may wait forever. It expires approvals nobody answered and escalates incidents a crashed workflow left behind
(this is also the recovery path for "n8n restarted mid-incident").

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Every minute` | Schedule Trigger | Trigger Interval *Minutes*, Minutes Between Triggers 1 |
| 2 | `Config` | Execute Workflow | `13 config`, wait on |
| 3 | `Expire approvals` | Postgres | from `Config`. `workflows/sql/approval-sweep.sql`, no Query Parameters |
| 4 | `Notify expired` | Execute Workflow | `06 notify`, wait on, **Mode: Run Once for Each Item**, `incident_id` = `{{ Number($json.incident_id) }}`, `message_type` = `update` |
| 5 | `Escalate stale incidents` | Postgres | from `Config` too (a second connection from `Config`, so it runs even when nothing expired). `workflows/sql/stale-escalate.sql`, Query Parameters `{{ [$('Config').item.json.data.policy.escalation.stale_minutes] }}` |
| 6 | `Notify stale` | Execute Workflow | as node 4, from node 5 |

An expired approval escalates its incident (nobody decided, so a human looks). A new, investigating, remediating or verifying
incident with no change for `escalation.stale_minutes` (20) is escalated. `analyzed` and `awaiting_approval` are resting states
with their own rules and are never touched by the stale sweep. Set the workflow's Error Workflow later, in Phase 7.

## `15 slack-investigate` (`/investigate <namespace>/<deployment> [alert type]`)

Purpose: start the normal pipeline by hand. The record has the same shape `01 ingest` builds (source `slack`, severity `info`),
goes through the same fingerprint and the same upsert query, and then through `02`. Only people on `approvals.approvers` can
use it, because a manual run with a pod alert type can lead to a restart. The default type is `DeploymentUnavailable` (its
diagnosis needs no pod names, and policy has no automatic action for it).

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Webhook` | Webhook | POST, Path `slack-investigate`, Respond: *Using 'Respond to Webhook' Node*, Raw Body on |
| 2 | `Raw body to text` | Extract From File | as in `07` |
| 3 | `Verify signature` | Execute Workflow | as in `07` |
| 4 | `Signature ok?` | IF | as in `07`; false goes to a `Respond 401` node |
| 5 | `Parse command` | Code, Run Once for All Items | true branch. paste `workflows/code/16-investigate-parse.js` |
| 6 | `Parse ok?` | IF | `{{ $json.ok }}` is true. False to `Respond usage` |
| 7 | `Respond usage` | Respond to Webhook | Respond With *JSON*, body `{{ { response_type: 'ephemeral', text: $json.usage } }}` |
| 8 | `Fingerprint` | Crypto | true branch of 6. Action *Hash*, Type *SHA256*, Value `{{ $json.fingerprint_input }}`, Property Name `fingerprint`, Encoding *HEX* (exactly like `01 ingest`) |
| 9 | `Allowed?` | Postgres | `workflows/sql/slack-user-allowed.sql`, Query Parameters `{{ [$json.slack.user_id] }}` |
| 10 | `Is allowed?` | IF | `{{ $json.allowed }}` is true. False to `Respond not allowed` |
| 11 | `Respond not allowed` | Respond to Webhook | JSON `{ "response_type": "ephemeral", "text": "Only people on the approver list can run /investigate." }` |
| 12 | `Respond ack` | Respond to Webhook | true branch of 10. JSON `{{ { response_type: 'ephemeral', text: 'Investigation requested for ' + $('Fingerprint').item.json.namespace + '/' + $('Fingerprint').item.json.workload.replace('deployment/', '') + ' (' + $('Fingerprint').item.json.alert_type + '). If one is already open, follow its Slack message.' } }}` |
| 13 | `Upsert incident` | Postgres | `workflows/sql/ingest-firing.sql`, Query Parameters `{{ [JSON.stringify($('Fingerprint').item.json)] }}` (same as in `01`) |
| 14 | `Start investigation?` | IF | `{{ $json.outcome === 'created' || $json.outcome === 'reopened' }}` |
| 15 | `Orchestrate` | Execute Workflow | true branch. `02 orchestrator`, `incident_id` = `{{ Number($json.incident_id) }}`, with the same wait setting as the node in `01 ingest` that starts `02` |

A duplicate (an open incident for that fingerprint) starts nothing; the reply says so in general terms.

## Slack app
`slack/manifest.yaml` needs no change (scopes `chat:write` and `commands`, both URLs already set). After you have the signing
secret in the file (above), open the app's **Interactivity & Shortcuts** page and check the Request URL is
`https://n8n.lefrancis.org/webhook/slack-approval`, and **Slash Commands** shows `/investigate` pointing at
`https://n8n.lefrancis.org/webhook/slack-investigate`. If you changed the manifest, reinstall the app and update the `slack-bot`
credential token.

## Tests
```bash
tests/run.sh unit         # slack.test.js (signature, replay, tampering, click and command parsing), notify-approval.test.js
tests/run.sh sql          # phase5.sh: approval request, decide (race), approved path of action-request, sweep, stale
tests/run.sh integration  # phase5-approval.sh, needs workflows 01 to 15 active and the real signing secret in the file
```
The integration script signs its requests with the same file n8n reads, so it fails early with a clear message when the
secret is still the placeholder. It uses a dry run, the fake workload `kr-test-app` and fake Slack user IDs, saves the policy
first and puts it back at the end, and posts real messages to your Slack channel.

## Live test with a real restart (manual, not in `tests/run.sh`)
Only after the tests above are green, the chaos app is running in `workloads`, and you are watching:
1. `policy.yaml`: `actions.restart.mode: approval`, your member ID in `approvers`, `dry_run: enabled: false`; `bash scripts/policy-seed.sh`.
2. Break the app (`kubectl -n workloads exec deploy/chaos-app -- wget -qO- localhost:8080/crash` or your usual way), wait for the Slack message.
3. Press **Approve**. Expected: the message says "Approved by @you", the Deployment gets a new `restartedAt`, the pods roll, `09` verifies and the incident resolves.
4. Put `dry_run` back to `true` and the mode back to what you want, then `bash scripts/policy-seed.sh`.

## First-run checks (n8n 2.45.3, not run yet)
1. The spike above: `Read/Write Files from Disk` can read `/files/slack_signing_secret`.
2. In `07` with Raw Body on, the request body arrives as binary field `data` and `Extract From File` turns it into text. If the binary field has another name, use that name in `Raw body to text` and in `Execute Workflow` fields. The text must be byte-for-byte what Slack sent (no re-encoding), or every signature fails.
3. The header names are lowercase in `$('Webhook').item.json.headers`.
4. The `HMAC` node's settings (Action Hmac, SHA256, Secret field, HEX) produce a 64-character lowercase string in `computed`.
5. A workflow that has already answered with `Respond to Webhook` keeps running its next nodes.
6. A click on **Approve** with the placeholder secret returns 401 and the buttons do nothing (expected). With the real secret the message changes within a few seconds.
7. `14`'s executions are not listed after a run (the Do-not-save settings took effect).
