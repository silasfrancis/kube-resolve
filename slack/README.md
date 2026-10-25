# Slack app

`manifest.yaml` is the app: bot user, scopes `chat:write` and `commands`, the `/investigate` command and the
interactivity URL. Both callback URLs are Slack calling n8n, through the Cloudflare tunnel.

1. api.slack.com/apps, Create New App, From a manifest, paste `manifest.yaml`, install to your workspace.
2. Copy the **Bot User OAuth Token** (`xoxb-...`) into an n8n **Slack API** credential named `slack-bot`.
3. Create a channel, `/invite @KubeResolve`, copy its **channel ID** (channel details, bottom of the About tab).
4. Keep the app's **Signing Secret** for Phase 5 (signature verification of both callbacks). Not needed yet.

The app has no `chat:write.public` scope on purpose, so the bot can only post where it was invited.
Alertmanager's Slack messages use separate incoming webhooks; see `alertmanager-fallback`.
