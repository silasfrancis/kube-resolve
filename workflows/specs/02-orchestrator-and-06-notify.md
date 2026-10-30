# Workflows `02 orchestrator` and `06 notify`

## Passing `incident_id` between workflows (applies to every Execute Workflow node)
- The called workflow's `Execute Workflow Trigger` declares the inputs (Input Data Mode: Define using fields below). Save it
  before the parent can show them. The field name must be exactly `incident_id`: a trailing space is easy to type and
  makes every call fail with `'incident_id ' expects a number`.
- Postgres returns ids as text, so pass `{{ Number($json.incident_id) }}` and leave Attempt To Convert Types **off**.
  The strict check then still catches a missing id.
- Pasting a `.sql` file into a Postgres node: start from the first line of real SQL. n8n evaluates every `{{ }}` it finds,
  even inside a `--` comment, and an invalid one fails the node.

## `02 orchestrator`

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | field `incident_id` (Number) |
| 2 | `Start investigation` | Postgres | Execute Query, `incident-store`, `workflows/sql/orchestrator-start.sql`, Query Parameters `{{ [$json.incident_id] }}` |
| 3 | `Started?` | IF | `{{ $json.started }}` is true. False goes to `Skipped` |
| 4 | `Load incident` | Postgres | `workflows/sql/diagnose-load.sql`, Query Parameters `{{ [$('Execute Workflow Trigger').item.json.incident_id] }}` |
| 5 | `Notify alert` | Execute Workflow | `06 notify`, wait on, `incident_id` = `{{ Number($('Execute Workflow Trigger').item.json.incident_id) }}`, `message_type` = `alert` |
| 6 | `Which diagnoser?` | Switch | on `{{ $('Load incident').item.json.alert_type }}`: `CrashLoopBackOff`, `ImagePullBackOff`, `OOMKilled` to output 1; `PodPending` to 2; `DeploymentUnavailable` to 3; `PVCPending` to 4; fallback to `Return` |
| 7 | `Diagnose crashloop`, `Diagnose pending`, `Diagnose rollout`, `Diagnose pvc` | Execute Workflow | the matching `03 diagnose-*`, wait on, `incident_id` as in node 5. On Error: Continue (regular output), so a diagnose failure still reaches `Notify update` |
| 8 | `Notify update` | Execute Workflow | `06 notify`, wait on, same `incident_id`, `message_type` = `update`. All four diagnose nodes connect here |
| 9 | `Return` | Code | `return [{ json: { ok: true, data: { incident_id: $('Execute Workflow Trigger').first().json.incident_id }, error: null } }];` |
| 10 | `Skipped` | Code | `return [{ json: { ok: true, data: { incident_id: $('Execute Workflow Trigger').first().json.incident_id, skipped: true }, error: null } }];` |

Behaviour:
- The incident goes `new` to `investigating` exactly once. A second start for the same incident, an incident that was
  resolved in the meantime, or an unknown id returns `started = false` and the orchestrator stops (`Skipped`).
- A reopened incident has status `new` again, so it is investigated again.
- The status stays `investigating` after diagnose. `analyzed`, `awaiting_approval` and `remediating` come with Phases 4 to 6.
- Alert types without a diagnoser (node alerts until Phase 8) get the alert message and nothing else.

## `06 notify`

| # | Node (exact name) | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | fields `incident_id` (Number), `message_type` (String) |
| 2 | `Load incident` | Postgres | Execute Query, `incident-store`, `workflows/sql/notify-load.sql`, Query Parameters `{{ [$json.incident_id] }}` |
| 3 | `Build Slack message` | Code, Run Once for Each Item | paste `workflows/code/5-notify-blocks.js`; set `SLACK_CHANNEL_ID` and `GRAFANA_URL` at the top |
| 4 | `Update existing?` | IF | `{{ $json.update }}` is true |
| 5a | `Post message` (false) | Slack | Credential `slack-bot`; Resource Message, Operation **Send**; Send To: Channel, By ID `{{ $json.channel }}`; Message Type Blocks, Blocks `{{ $json.blocks_json }}`; Notification Text `{{ $json.text }}` (expression mode) |
| 5b | `Update message` (true) | Slack | Resource Message, Operation **Update** (not Send: only Update has the Message Timestamp field); Channel By ID `{{ $json.channel }}`; Message Timestamp `{{ $json.ts }}`; Blocks `{{ $json.blocks_json }}` |
| 6 | `Store Slack ref` | Postgres | after 5a only: `workflows/sql/notify-store-ref.sql` (paste from `WITH s AS (`, not the comment header); Query Parameters `{{ [$('Build Slack message').item.json.incident_id, $('Post message').item.json.channel, $('Post message').item.json.message.ts, 'alert'] }}` |
| 7 | `Return` | Code | `return [{ json: { ok: true, data: { incident_id: $('Execute Workflow Trigger').first().json.incident_id }, error: null } }];` |

The message has an **Evidence** section (the hints that `03 diagnose-*` stored) and keeps the line "AI analysis not run yet"
for Phase 6. `Notify alert` posts the message and stores its timestamp, so `Notify update` takes the existing
`Update message` branch and edits the same Slack message.

First-run checks:
- The Slack node's Blocks field may want `{"blocks": [...]}` instead of a bare array. If it rejects the value,
  wrap `blocks_json` in that object.
- A Slack failure should not lose the incident: set the Slack nodes to On Error = Continue and let `Return`
  report `ok: false` (error behaviour is formalised in Phase 7).

## Slack app
1. api.slack.com/apps, Create New App, From a manifest, paste `slack/manifest.yaml`, install to your workspace.
2. Copy the **Bot User OAuth Token** (`xoxb-...`) into an n8n **Slack API** credential named `slack-bot`.
3. Create a channel, `/invite @KubeResolve`, copy its **channel ID** (channel details, bottom of the About tab).
4. Keep the app's **Signing Secret** for Phase 5 (signature verification). Not needed yet.
The app has no `chat:write.public` scope on purpose, so the bot can only post where it was invited.
