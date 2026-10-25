# Workflows `02 orchestrator` (stub) and `06 notify` (basic)

## `02 orchestrator` (stub for now)
Grows in Phases 3 to 5. For Phase 2 it only announces the incident.

| # | Node | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | Input Data Mode: Define using fields below, field `incident_id` (Number) |
| 2 | `Notify` | Execute Workflow | workflow `06 notify`, Wait for Sub-Workflow Completion on, inputs `incident_id` = `{{ $json.incident_id }}`, `message_type` = `alert` |
| 3 | `Return` | Set (or Code) | returns the envelope `{ ok: true, data: { incident_id }, error: null }` |

Status stays `new` for now. The transitions to `investigating` and onward are added when `03 diagnose-*` exists.

## `06 notify` (basic: one message per incident)

| # | Node (exact name) | Type | Settings |
|---|---|---|---|
| 1 | `Execute Workflow Trigger` | Execute Workflow Trigger | fields `incident_id` (Number), `message_type` (String) |
| 2 | `Load incident` | Postgres | Execute Query, `incident-store`, query = `workflows/sql/notify-load.sql`, Query Parameters `{{ [$json.incident_id] }}` |
| 3 | `Build Slack message` | Code, Run Once for Each Item | paste `workflows/code/5-notify-blocks.js`; set `SLACK_CHANNEL_ID` and `GRAFANA_URL` at the top |
| 4 | `Update existing?` | IF | `{{ $json.update }}` is true |
| 5a | `Post message` (false) | Slack | Credential `slack-bot`; Resource Message, Operation Send; Send To: Channel, By ID `{{ $json.channel }}`; Text `{{ $json.text }}`; Message Type Blocks, Blocks `{{ $json.blocks_json }}` |
| 5b | `Update message` (true) | Slack | Operation Update; Channel `{{ $json.channel }}`; Message Timestamp `{{ $json.ts }}`; same Blocks |
| 6 | `Store Slack ref` | Postgres | after 5a only: `workflows/sql/notify-store-ref.sql`; Query Parameters `{{ [$('Build Slack message').item.json.incident_id, $json.channel, $json.ts, 'alert'] }}` |
| 7 | `Return` | Set (or Code) | envelope `{ ok: true, data: { incident_id }, error: null }` |

First-run checks:
- The Slack node's Blocks field may want `{"blocks": [...]}` instead of a bare array. If it rejects the value,
  wrap `blocks_json` in that object.
- Check the Slack node's output field names for the channel ID and message timestamp (`channel` and `ts`,
  or `message.ts`) and adjust node 6.
- A Slack failure should not lose the incident: set the Slack nodes to On Error = Continue and let `Return`
  report `ok: false` (error behaviour is formalised in Phase 7).

## Slack app
1. api.slack.com/apps, Create New App, From a manifest, paste `slack/manifest.yaml`, install to your workspace.
2. Copy the **Bot User OAuth Token** (`xoxb-...`) into an n8n **Slack API** credential named `slack-bot`.
3. Create a channel, `/invite @KubeResolve`, copy its **channel ID** (channel details, bottom of the About tab).
4. Keep the app's **Signing Secret** for Phase 5 (signature verification). Not needed yet.
The app has no `chat:write.public` scope on purpose, so the bot can only post where it was invited.
