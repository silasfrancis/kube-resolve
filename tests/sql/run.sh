#!/usr/bin/env bash
# Starts a throwaway Postgres (same version as the stack), applies db/migrations, runs ingest.sh, removes it.
# Needs Docker. To use your own Postgres instead: KR_SQL_PSQL='<command reading SQL on stdin>' tests/sql/ingest.sh
set -uo pipefail
KR_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [[ -n ${KR_SQL_PSQL:-} ]]; then
  PSQL_CMD="$KR_SQL_PSQL"
else
  command -v docker >/dev/null || { echo "docker is required (or set KR_SQL_PSQL)" >&2; exit 2; }
  PGV=$(grep -E '^POSTGRES_VERSION=' "$KR_ROOT/.env" 2>/dev/null | cut -d= -f2 | tr -d '"')
  NAME="kr-sqltest-$$"
  docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=test "postgres:${PGV:-16}" >/dev/null || exit 2
  trap 'docker stop "$NAME" >/dev/null 2>&1' EXIT
  for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && break; sleep 1; done
  docker exec "$NAME" psql -U postgres -qc 'CREATE DATABASE krtest' || exit 2
  PSQL_CMD="docker exec -i $NAME psql -U postgres -d krtest -At -v ON_ERROR_STOP=1"
fi

# apply only the "up" part of every migration, in order
for m in "$KR_ROOT"/db/migrations/*.sql; do
  awk '/-- migrate:up/{f=1;next} /-- migrate:down/{f=0} f' "$m" | $PSQL_CMD >/dev/null || { echo "migration failed: $m" >&2; exit 2; }
done

rc=0
for t in "$KR_ROOT"/tests/sql/*.sh; do      # ingest.sh, phase3.sh, ... (every phase adds its own file)
  [[ $(basename "$t") == run.sh ]] && continue
  KR_SQL_PSQL="$PSQL_CMD" bash "$t" || rc=1
done
exit $rc
