#!/usr/bin/env bash
# Proves a backup can be restored: loads an incident-store dump into a scratch database, compares row counts with the
# live database, then drops the scratch database. The live databases are only read, never changed.
#   bash scripts/db-restore-test.sh [path/to/incidents-....dump]     (or: task db:restore-test)
# With no argument it uses the newest backups/incidents-*.dump.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_env

OUT="${BACKUP_DIR:-$REPO_ROOT/backups}"
FILE="${1:-}"
if [[ -z $FILE ]]; then FILE="$(ls -1t "$OUT"/incidents-*.dump 2>/dev/null | head -n 1 || true)"; fi
[[ -n $FILE && -s $FILE ]] || die "no incident-store dump found. Run: task db:backup"
SCRATCH="incidents_restore_test"
TABLES=(incidents incident_events evidence ai_analyses approvals actions policy_config system_errors)

pgx() {
  if [[ -n ${KR_PG_EXEC:-} ]]; then $KR_PG_EXEC "$@"
  else docker compose --env-file "$REPO_ROOT/.env" -f "$COMPOSE_DIR/docker-compose.yaml" exec -T postgres "$@"; fi
}
sql() { pgx psql -U postgres -d "$1" -At -v ON_ERROR_STOP=1 -c "$2"; }

cleanup() { sql postgres "DROP DATABASE IF EXISTS $SCRATCH" > /dev/null 2>&1 || true; }
trap cleanup EXIT

log "restoring $(basename "$FILE") into scratch database $SCRATCH"
cleanup
sql postgres "CREATE DATABASE $SCRATCH" > /dev/null
# --no-owner / --no-privileges: the scratch copy is owned by postgres, and the roles of the real stack are not needed.
pgx pg_restore -U postgres -d "$SCRATCH" --no-owner --no-privileges --exit-on-error < "$FILE" \
  || die "pg_restore failed: this backup cannot be restored"

fail=0
printf '%-18s %10s %10s\n' table restored live
for t in "${TABLES[@]}"; do
  r="$(sql "$SCRATCH" "SELECT CASE WHEN to_regclass('public.$t') IS NULL THEN 'missing' ELSE (SELECT count(*)::text FROM public.$t) END" 2>/dev/null || echo error)"
  l="$(sql incidents "SELECT CASE WHEN to_regclass('public.$t') IS NULL THEN 'missing' ELSE (SELECT count(*)::text FROM public.$t) END" 2>/dev/null || echo error)"
  printf '%-18s %10s %10s\n' "$t" "$r" "$l"
  # A table that exists live must exist in the restore. (Rows can differ: the live database keeps growing.)
  if [[ $l != missing && $r == missing ]]; then fail=1; fi
  if [[ $r == error ]]; then fail=1; fi
done
if ((fail)); then die "restore test FAILED: a table is missing or unreadable in the restored copy"; fi
log "restore test OK (row counts can be lower than live: the live database grew after the dump)"
