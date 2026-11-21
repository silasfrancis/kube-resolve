# n8n credentials to create in the UI

Create these after `task stack:up` and `task cluster:api-check` work. Names are suggestions; keep them
exactly the same in every workflow so exports stay portable. Credentials are never exported with workflows.

| # | n8n credential type | Name | Values | Used by |
|---|---|---|---|---|
| 1 | Header Auth | `k8s-diagnose` | Name `Authorization`, Value `Bearer ` + contents of `compose/secrets/n8n_diagnose_token` | every HTTP Request node that reads the Kubernetes API (03 diagnose-*, 09 verify, ingest owner lookup) |
| 2 | Header Auth | `k8s-remediate` | Name `Authorization`, Value `Bearer ` + contents of `compose/secrets/n8n_remediate_token` | only the 08 remediate-* HTTP Request nodes |
| 3 | Header Auth | `ingest-webhook` | Name `Authorization`, Value `Bearer ` + contents of `compose/secrets/alertmanager_webhook_token` | the Webhook node of 01 ingest (`/webhook/alertmanager`) |
| 4 | Postgres | `incident-store` | Host `postgres`, Port `5432`, Database `incidents`, User `n8n_app`, Password from `compose/secrets/n8n_app_password`, SSL `disable` | every Postgres node |
| 5 | Slack API | `slack-bot` | Access Token = the **Bot User OAuth Token** (`xoxb-...`) of the KubeResolve Slack app (api.slack.com/apps, OAuth & Permissions) | every Slack node: 06 notify (post and update messages), 07 approval-callback (update the original message), 10 error-handler, 12 reporting |
| 6 | Google Gemini (PaLM) API | `gemini-api` | API Key from Google AI Studio; Host stays the default | the Google Gemini Chat Model node of 04 ai-analyze (and the optional narrative in 12 reporting) |

## Notes

- `ingest-webhook` is the shared token Alertmanager sends; it is not a Kubernetes credential.
- The two ServiceAccount tokens are written by `task cluster:tokens`. Paste the file contents after
  `Bearer ` with no trailing newline (the files are written without one).
- Kubernetes API URL for HTTP Request nodes: `https://kube-resolve-control-plane:6443`. TLS verification
  stays on; the CA is trusted through `NODE_EXTRA_CA_CERTS`, not the node's certificate option.
- Prometheus: `http://kube-resolve-control-plane:30090`. Loki: `http://kube-resolve-control-plane:30310`
  (NodePort set in `k8s/manifests/monitoring/loki-nodeport.yaml`).
- Do not give the Postgres credential the migrator user. `n8n_app` can only SELECT, INSERT and UPDATE.
- Because `N8N_BLOCK_ENV_ACCESS_IN_NODE` is true, Code nodes cannot read environment variables; anything
  secret must come from a credential.
- Slack: the app has no `chat:write.public` scope on purpose, so the bot only posts in channels it was
  invited to (`/invite @KubeResolve`). The channel ID is not a secret and lives in the Code node of 06 notify
  (later in workflow 13 config).
- Slack signing secret: not an n8n credential yet. Keep it from the Slack app's Basic Information page; how
  07 approval-callback reads it is in `workflows/specs/05-approval-flow.md`, since Code nodes cannot read environment variables.
- Gemini free tier has rate limits, so 04 ai-analyze must tolerate throttling (it falls back to the
  deterministic path). Keep the key scoped to this project and rotate it if it is ever pasted into a chat or a
  workflow export.