# Recovery

Backup and restore-test scripts are verified in a sandbox only. Run `task db:restore-test` once on the VM and fix this page with what you learn.

## Back up (do it now, and on a schedule later)
- **n8n encryption key**: `compose/secrets/n8n_encryption_key`. Copy it off the VM (password manager). Without it the stored credentials cannot be read.
- **Databases** (on the VM, repo folder): `task db:backup` writes `backups/incidents-<time>.dump` and `backups/n8n-<time>.dump`, checks that each is a readable archive and keeps the newest 7 of each.
  Copy them off the VM (the script prints the `scp` line). Prove a dump restores: `task db:restore-test` (restores into a scratch database, compares row counts with live, drops it).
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
