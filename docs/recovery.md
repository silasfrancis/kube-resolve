# Backup and recovery

KubeResolve keeps its state in PostgreSQL and its credentials in n8n, encrypted with a key. Back up four things, and you can rebuild the platform on a new host.

## What to back up

| What | Where | Why |
|---|---|---|
| **n8n encryption key** | `compose/secrets/n8n_encryption_key` | Without it the credentials stored in n8n cannot be read, even from a good database dump. Keep a copy somewhere other than the dumps, for example a password manager |
| **Databases** | `task db:backup` | The incident store (`incidents`) and n8n's own data (`n8n`: workflows, credentials, execution history) |
| **Workflows** | `workflows/package/kube-resolve.n8np` and `workflows/exports/` in Git | Export from the n8n editor after every change, and rebuild the package ([workflows/package/README.md](../workflows/package/README.md)). Credentials are never exported |
| **Configuration** | `.env`, `compose/secrets/` (including `cloudflared-credentials.json` and the Slack signing secret), the policy | Secrets are not in Git. The policy is in Git |

The Cloudflare tunnel credentials can also be recreated by running `scripts/cloudflared-tunnel.sh` again.

## Backing up the databases

```bash
task db:backup
```

This writes `backups/incidents-<time>.dump` and `backups/n8n-<time>.dump`, checks that each is a readable archive and keeps the newest seven of each (`BACKUP_KEEP` changes the number). It does not copy the encryption key. **Copy the files off the host** (the script prints an `scp` line); a backup on the machine that fails is not a backup. The `backups/` folder is git-ignored because it holds incident data.

Nothing schedules it. A daily cron entry on the host is enough:

```
15 2 * * *  cd /path/to/kube-resolve && task db:backup
```

(use the full path to `task` if cron does not find it, and add your own copy-off-host step).

### Prove a dump restores

```bash
task db:restore-test
```

It restores the newest incident-store dump into a scratch database, compares row counts with the live one, and drops the scratch database. Run it after the first backup and now and then after, so you know a restore works before you need one.

## Restoring on a new host

1. Install the tools and clone the repository ([runbook.md](runbook.md), Part 1). Recreate `.env` and `compose/secrets/`, **with the same `n8n_encryption_key`**, and put the cluster CA file back in `compose/certs/` with the compose edit from Part 2.2.
2. Start the stack: `task stack:up`. PostgreSQL starts empty and the migrations run.
3. Stop n8n and restore both dumps:
   ```bash
   task dc -- stop n8n
   task dc -- exec -T postgres pg_restore -U postgres -d incidents --clean --if-exists < backups/incidents-<DATE>.dump
   task dc -- exec -T postgres pg_restore -U postgres -d n8n --clean --if-exists < backups/n8n-<DATE>.dump
   task dc -- up -d n8n
   ```
   Do not restore the n8n dump without the original encryption key.
4. Load the policy again: `python3 scripts/policy.py validate && bash scripts/policy-seed.sh`.
5. In the n8n editor check that the workflows are published, the credentials open without errors, and `17 settings` has the right addresses. If the key was lost, recreate the credentials ([n8n-credentials.md](n8n-credentials.md)) and re-import the workflows with the n8n package (`npx @n8n/cli package import --file=workflows/package/kube-resolve.n8np`, [runbook.md](runbook.md), Part 5.1).
6. Tunnel: if the tunnel credentials file is gone, run `scripts/cloudflared-tunnel.sh` again. If the host's address changed, check that Alertmanager still reaches n8n and Slack still reaches the webhook host.

The incident store is history and audit data. If you lose it, the platform still works from empty: alerts that are still firing create incidents again when Alertmanager re-sends them (its repeat interval, 4 hours by default), and cooldown and attempt counters start again.

## What keeps working when parts are down

| Down | Effect |
|---|---|
| n8n only | Alertmanager retries delivery; with the optional direct routes configured, critical alerts and the heartbeat still reach Slack. Incidents stalled mid-flow are escalated after `escalation.stale_minutes` once n8n is back |
| PostgreSQL | Nothing can be recorded. `01 ingest` fails so Alertmanager retries. Restore before expecting incidents to be handled |
| The whole platform host | Prometheus and Alertmanager run in your cluster, so alerting continues and the direct Slack routes still work. Nothing investigates or fixes until the platform is back |
| Slack | Incident state is unaffected; messages and thread lines catch up when Slack is back. Approvals cannot be given |
| Gemini | Incidents are handled on the rules alone |
