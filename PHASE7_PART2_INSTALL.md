# Phase 7 part 2: backups, restore test, alert fallback check, Compose audit

Unzip over the repo (new files only; the only existing file you touch is the Taskfile, by hand, below).
- `scripts/db-backup.sh`, `scripts/db-restore-test.sh`
- `docs/verify-alerting.md` (how to prove the Slack fallback and the Watchdog work)
- `docs/recovery.md` (updated: uses the scripts), `workflows/specs/07-reliability.md` (step 1 corrected: there is no `task db:migrate`; migrations run with `task stack:up`)

## 1. Add two tasks to `Taskfile.yaml` (two-space indent, inside `tasks:`, for example after `stack:down`)
```yaml
  db:backup:
    desc: Dump the incident store and n8n databases to backups/ (keeps the newest 7 of each)
    cmds:
      - bash scripts/db-backup.sh

  db:restore-test:
    desc: Restore the newest incident-store dump into a scratch database, compare counts, drop it
    cmds:
      - bash scripts/db-restore-test.sh
```
## 2. Keep dumps out of Git
Add this line to `.gitignore`: `backups/`

## 3. Run, in this order
1. `task db:backup`  then  `task db:restore-test` (expect "restore test OK" and a table of row counts)
2. Copy the two newest files in `backups/` off the VM with the `scp` line the script prints, and keep `compose/secrets/n8n_encryption_key` somewhere separate.
3. `docs/verify-alerting.md`, checks 1 to 3. Report which one behaved differently.

## Compose audit (read from the files, nothing run)
| Item | Finding | Action |
|---|---|---|
| Restart policies | `postgres`, `n8n`, `cloudflared`: `unless-stopped`; `migrate` is one-shot (`no`) | none |
| Healthchecks | `postgres`, `n8n`, `cloudflared` have them; `migrate` is one-shot | none |
| Pinned images | `n8n`, `dbmate`, `cloudflared` are exact versions. `postgres` is `16-alpine` (the minor version floats) | optional: pin the exact version, see `docker exec kube-resolve-postgres-1 postgres --version` |
| n8n version drift | Your screenshot shows n8n **2.45.3**, `.env.example` says **2.43.5** | check `N8N_VERSION` in your `.env` and in `.env.example` and make them the same |
| Helm chart versions | `KPS_CHART_VERSION`, `LOKI_CHART_VERSION`, `ALLOY_CHART_VERSION` are empty in `.env.example`, so the newest chart is installed on each run | fill them from `helm --kube-context kind-kube-resolve list -n monitoring` (CHART column) |
| Postgres port | Published on `127.0.0.1:5432` (the plan says not published at all) | your DBeaver connects to `172.18.0.2:5432`, so the publish may be unnecessary; decide in Phase 8 hardening |

## Verified in Claude's sandbox
Both scripts, against a real Postgres 16 with a stand-in for `docker compose exec`: three backups keep only the newest 2 (`BACKUP_KEEP=2`), directory mode is 700, restore test restores into a scratch database, row counts match live,
the scratch database is dropped afterwards, and a corrupt file is refused with a clear error. **Not verified:** the same commands through real `docker compose exec` on your VM, and `docs/verify-alerting.md` (the Alertmanager service name `kps-kube-prometheus-stack-alertmanager` is my assumption from the release name `kps`; the first command prints the real one).
