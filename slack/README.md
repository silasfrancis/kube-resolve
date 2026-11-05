# Slack app

`manifest.yaml` is the app: bot user, scopes `chat:write` and `commands`, the `/investigate` command and the
interactivity URL. Both callback URLs are Slack calling n8n, through the Cloudflare tunnel.

1. api.slack.com/apps, Create New App, From a manifest, paste `manifest.yaml`, install to your workspace.
2. Copy the **Bot User OAuth Token** (`xoxb-...`) into an n8n **Slack API** credential named `slack-bot`.
3. Create a channel, `/invite @KubeResolve`, copy its **channel ID** (channel details, bottom of the About tab).
4. Copy the app's **Signing Secret** (Basic Information, App Credentials) into `compose/secrets/slack_signing_secret` on the VM
   (`read -rs S && printf '%s' "$S" > compose/secrets/slack_signing_secret; unset S`), then `docker compose up -d n8n`. It is how
   `14 slack-verify` checks that a click or a slash command really came from Slack. It is not an n8n credential and never goes
   into a workflow. See `workflows/specs/05-approval-flow.md`.
5. Find your own **member ID** (your profile, three dots, Copy member ID) and put it in `approvals.approvers` in
   `policies/kube-resolve/policy.yaml`. Only people on that list can press Approve or run `/investigate`.

The app has no `chat:write.public` scope on purpose, so the bot can only post where it was invited.
Alertmanager's Slack messages use separate incoming webhooks; see `alertmanager-fallback`.
