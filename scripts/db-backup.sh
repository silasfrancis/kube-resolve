#!/usr/bin/env bash
# Dumps the two databases (incident store and n8n's own) to backups/ as custom-format files, checks that each
# file is a readable archive, and keeps the newest BACKUP_KEEP (default 7) of each.
#   bash scripts/db-backup.sh          (or: task db:backup)
# It does NOT copy the n8n encryption key (compose/secrets/n8n_encryption_key): without that key the credentials
# inside an n8n dump cannot be read, so keep a copy of it somewhere else, apart from the dumps.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
load_env

OUT="${BACKUP_DIR:-$REPO_ROOT/backups}"
KEEP="${BACKUP_KEEP:-7}"
[[ $KEEP =~ ^[1-9][0-9]*$ ]] || die "BACKUP_KEEP must be a whole number of 1 or more"

# KR_PG_EXEC lets a test run the same commands without Docker; normally it is empty.
pgx() {
  if [[ -n ${KR_PG_EXEC:-} ]]; then $KR_PG_EXEC "$@"
  else docker compose --env-file "$REPO_ROOT/.env" -f "$COMPOSE_DIR/docker-compose.yaml" exec -T postgres "$@"; fi
}

umask 077
mkdir -p "$OUT"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"

for db in incidents n8n; do
  final="$OUT/$db-$stamp.dump"
  part="$final.part"
  log "dumping $db"
  if ! pgx pg_dump -U postgres -d "$db" -Fc > "$part"; then rm -f "$part"; die "pg_dump failed for $db"; fi
  [[ -s $part ]] || { rm -f "$part"; die "the $db dump is empty"; }
  if ! pgx pg_restore --list < "$part" > /dev/null; then rm -f "$part"; die "the $db dump is not a readable archive"; fi
  mv "$part" "$final"
  log "  $(basename "$final")  $(du -h "$final" | cut -f1)"

  # Keep the newest $KEEP files for this database, remove the older ones.
  mapfile -t old < <(ls -1t "$OUT/$db-"*.dump 2>/dev/null | tail -n +"$((KEEP + 1))")
  if ((${#old[@]})); then rm -f -- "${old[@]}"; log "  removed ${#old[@]} older $db dump(s)"; fi
done

log "backups are in $OUT"
echo "Copy them off the VM, from your PC:  scp '$(id -un)@<vm-address>:$OUT/*-$stamp.dump' ."
echo "Also keep a copy of compose/secrets/n8n_encryption_key (not included here, on purpose)."
