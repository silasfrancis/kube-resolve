#!/usr/bin/env bash
# Post a sample Alertmanager payload to the n8n ingest webhook, from the repo root on the VM.
# usage: phase2/samples/send.sh phase2/samples/alertmanager-crashloop-firing.json [test|prod]
# "test" uses n8n's test URL (works while the workflow is open with "Listen for test event");
# "prod" uses the production URL (the workflow must be active).
set -euo pipefail
file=${1:?payload file}
mode=${2:-test}
base=http://127.0.0.1:${N8N_PORT:-5678}
[ "$mode" = prod ] && path=webhook || path=webhook-test
curl -sS -o /dev/null -w "HTTP %{http_code}\n" -X POST "$base/$path/alertmanager" \
  -H "Authorization: Bearer $(cat compose/secrets/alertmanager_webhook_token)" \
  -H 'Content-Type: application/json' \
  --data-binary "@$file"
