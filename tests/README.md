# The demo

`tests/demo.sh` runs the whole incident flow through the real n8n and Postgres with no Kubernetes cluster: it posts Alertmanager
fixtures (`tests/fixtures/alertmanager/`) to the webhook, then a signed `/investigate`, and checks the incident store after each step.
n8n posts real messages to your Slack channel while it runs.

```bash
bash tests/demo.sh          # run it (on the VM, from anywhere)
bash tests/demo.sh clean    # remove the demo incidents afterwards
```

Needs: n8n running with the workflows published; the policy seeded with `dry_run: enabled: true`; your real Slack signing secret in
`compose/secrets/slack_signing_secret` (the same value as in the Crypto credential of workflow 14); at least one approver in the policy.

| Setting | Default |
|---|---|
| `N8N_URL` | `http://127.0.0.1:5678` |
| `N8N_WEBHOOK_BASE` | `webhook` (`webhook-test` while a workflow is open in the editor) |
| `KR_PSQL_CMD` | the `postgres` container of the compose stack, as the superuser, database `incidents` (any command that reads SQL on stdin) |
| `KR_SLACK_SECRET_FILE` | `compose/secrets/slack_signing_secret` |
| `DEMO_AI` | `off` (Gemini is switched off while it runs and put back at the end); `on` keeps it on and spends calls |

The demo uses the namespace `kr-test` (never an allowed namespace, so the policy only decides) and the workload `deployment/chaos-app-demo` in `workloads`
(allowed by `deployment/chaos-app-*`, so a restart is decided and recorded as a dry run). Cleanup deletes only those.
Without a cluster the diagnose step finds nothing to read: the demo shows the flow and the guards, not the quality of a diagnosis or a real fix.
