# Recovery

Not yet rehearsed. Rehearse it once and fix this page with what you learn.

## Back up (do it now, and on a schedule later)
- **n8n encryption key**: `compose/secrets/n8n_encryption_key`. Copy it off the VM (password manager). Without it the stored credentials cannot be read.
- **Databases** (on the VM, repo folder):
  ```
  docker compose --env-file .env -f compose/docker-compose.yaml exec -T postgres pg_dump -U postgres -d incidents -Fc > incidents-$(date +%F).dump
  docker compose --env-file .env -f compose/docker-compose.yaml exec -T postgres pg_dump -U postgres -d n8n -Fc > n8n-$(date +%F).dump
  ```
  Copy both files off the VM (`scp` to your PC).
- **Workflows**: export them to `workflows/exports/` and commit (credentials are not exported).

## Restore on a new VM
1. Install tools and clone the repo; recreate `.env` and `compose/secrets/`, **with the same `n8n_encryption_key`**.
2. Start the stack with `task stack:up` (Postgres starts empty and the migrations run).
3. Restore the data: stop n8n (`task dc -- stop n8n`), then
   ```
   docker compose --env-file .env -f compose/docker-compose.yaml exec -T postgres pg_restore -U postgres -d incidents --clean --if-exists < incidents-DATE.dump
   docker compose --env-file .env -f compose/docker-compose.yaml exec -T postgres pg_restore -U postgres -d n8n --clean --if-exists < n8n-DATE.dump
   ```
   then `task dc -- up -d n8n`. Do not restore the n8n dump without the original encryption key.
4. Re-seed the policy (`python3 scripts/policy.py validate && bash scripts/policy-seed.sh`) and check the Slack, Gemini and Kubernetes credentials.

## What still works if the VM is lost
The kind cluster and its Alertmanager are on the VM too, so if the VM is gone, nothing runs. If only n8n is down, Alertmanager still sends critical alerts and the Watchdog straight to Slack.
