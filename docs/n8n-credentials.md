# n8n credentials

The workflows use seven credentials. **Every one of them must exist, with exactly these names and filled in, before you publish the workflows** ([runbook.md](runbook.md), Part 5). The n8n package creates them as empty placeholders when you import it; a file-by-file import does not create them at all. Secrets are never part of a package or an export, so every installation fills in its own.

Secrets never go into a workflow, a Code node, `.env` or Git. Code nodes cannot read environment variables on purpose; anything secret comes from a credential.

| # | Name | n8n credential type | Used by |
|---|---|---|---|
| 1 | `k8s-diagnose` | Header Auth | the HTTP nodes that read the Kubernetes API (01, 03, 08, 09) |
| 2 | `k8s-remediate` | Header Auth | only the nodes that change the cluster: `Restart`, `Scale`, `Rollback` in the three 08 workflows |
| 3 | `alertmanager_webhook_token` | Header Auth | the webhook of `01 ingest` |
| 4 | `incident-store` | Postgres | every Postgres node |
| 5 | `KubeResolve` | Slack OAuth2 API | every Slack node (06, 10, 12, 18) |
| 6 | `KubeResolve` | Google Gemini (PaLM) API | the Gemini node of `04 ai-analyze` |
| 7 | `slack-signing-secret` | Crypto | the HMAC node of `14 slack-verify` |

If you cannot use the AI step, skip credential 6 and set `ai.enabled: false` in the policy.

**Contents**

- [1 and 2. Kubernetes access: k8s-diagnose, k8s-remediate](#1-and-2-kubernetes-access-k8s-diagnose-k8s-remediate)
- [3. Alertmanager webhook token: alertmanager_webhook_token](#3-alertmanager-webhook-token-alertmanager_webhook_token)
- [4. Incident store: incident-store](#4-incident-store-incident-store)
- [5. Slack: KubeResolve (Slack OAuth2 API)](#5-slack-kuberesolve-slack-oauth2-api)
- [6. Gemini: KubeResolve (Google Gemini API)](#6-gemini-kuberesolve-google-gemini-api)
- [7. Slack signing secret: slack-signing-secret](#7-slack-signing-secret-slack-signing-secret)
- [After creating them](#after-creating-them)

## 1 and 2. Kubernetes access: `k8s-diagnose`, `k8s-remediate`

Two Header Auth credentials, one per ServiceAccount:

| Field | Value |
|---|---|
| Name (header) | `Authorization` |
| Value | `Bearer ` followed by the token, with no line break after it |

- `k8s-diagnose`: the contents of `compose/secrets/n8n_diagnose_token`
- `k8s-remediate`: the contents of `compose/secrets/n8n_remediate_token`

Those files are written in [runbook.md](runbook.md) Part 2.1 (in the sandbox, by `task cluster:tokens`). They are written without a trailing newline. Print one with `cat compose/secrets/n8n_diagnose_token` and paste it after `Bearer `.

Keep the two apart. The read-only token must be the only one used for reading, and the write token must reach only the three nodes that change the cluster. If you ever need to rotate a token, delete the token Secret in `kube-resolve-system`, apply the RBAC manifest again to recreate it, export it again and update the credential.

The API server address is not part of these credentials. It lives in the `17 settings` workflow, and the cluster's CA certificate is loaded into n8n through `NODE_EXTRA_CA_CERTS` ([runbook.md](runbook.md), Part 2.2). TLS verification stays on.

## 3. Alertmanager webhook token: `alertmanager_webhook_token`

Header Auth, the same shape as above:

| Field | Value |
|---|---|
| Name (header) | `Authorization` |
| Value | `Bearer ` followed by the contents of `compose/secrets/alertmanager_webhook_token` |

This is the shared token that Alertmanager sends and `01 ingest` checks. It is not a Kubernetes credential. The same file goes into the Secret that Alertmanager mounts (Part 2.5).

## 4. Incident store: `incident-store`

| Field | Value |
|---|---|
| Host | `postgres` |
| Port | `5432` |
| Database | `incidents` |
| User | `n8n_app` |
| Password | the contents of `compose/secrets/n8n_app_password` |
| SSL | disable (the connection stays on the internal Compose network) |

Use `n8n_app`, never the `migrator` or `postgres` users. `n8n_app` can select, insert and update but cannot delete or change the schema, and that limit is part of the design. Use the **Test** button in n8n to confirm the connection.

## 5. Slack: `KubeResolve` (Slack OAuth2 API)

This is how n8n proves itself to Slack when it posts and edits messages. The shipped workflows use the Slack OAuth2 credential type.

1. In your Slack app (api.slack.com/apps, created from `slack/manifest.yaml` in Part 4), copy **Client ID** and **Client Secret** from Basic Information.
2. In n8n, create a **Slack OAuth2 API** credential named `KubeResolve`. n8n shows an OAuth redirect URL on the credential form. Copy it.
3. In the Slack app, under OAuth & Permissions, add that URL to **Redirect URLs** and save.
4. Back in n8n, paste the Client ID and Client Secret and press **Connect**, then approve the app in Slack.

The app only asks for `chat:write` and `commands`. It deliberately has no permission to post in channels it was not invited to, so run `/invite @KubeResolve` in the incidents channel.

If you prefer a bot token, the Slack node also supports **Access Token** authentication: create a **Slack API** credential with the **Bot User OAuth Token** (`xoxb-...`) from OAuth & Permissions, then change the authentication setting on each Slack node (`Post message` and `Update message` in 06, `Post to Slack` in 10 and 12, `Post thread reply` and `Close old thread` in 18).

## 6. Gemini: `KubeResolve` (Google Gemini API)

| Field | Value |
|---|---|
| API Key | a key from Google AI Studio |
| Host | the default |

Keep the key scoped to this project. Rotate it if it is ever pasted into a chat, a workflow or a commit.

The free tier has rate limits, and Google may use free-tier data to improve its products. KubeResolve redacts and limits what it sends, and counts its own calls per minute and per day (`ai.max_calls_per_minute`, `ai.max_calls_per_day` in `policy.yaml`). Set those from your own quota page.

## 7. Slack signing secret: `slack-signing-secret`

This is how n8n checks that a button click or a slash command really came from Slack. It is different from the Slack credential above: the credential is n8n proving itself to Slack, the signing secret is Slack proving itself to n8n.

| Field | Value |
|---|---|
| Credential type | **Crypto** |
| HMAC Secret | the **Signing Secret** from the Slack app (Basic Information, App Credentials) |

Only the HMAC secret field is filled in. If you rotate the signing secret in Slack, update this credential, and update `compose/secrets/slack_signing_secret` too if you use the demo (`task demo` signs its test requests with that file).

## After creating them

1. For any node that still shows a credential warning, open it and pick the credential by name ([runbook.md](runbook.md), Part 5.2).
2. Make sure no node uses a credential that is not on this list. Every Postgres node uses `incident-store`; only `Restart`, `Scale` and `Rollback` use `k8s-remediate`.
3. If you restore n8n's database on another host, keep the same `compose/secrets/n8n_encryption_key`; otherwise the stored credentials cannot be decrypted and must be created again ([recovery.md](recovery.md)).
