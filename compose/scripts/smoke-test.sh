#!/usr/bin/env bash
# Verifies the running stack: databases, role boundaries, no published Postgres
# port, n8n health. Run it with `task stack:smoke` (the Taskfile tells docker compose
# which files and which .env to use).
#
# We connect with `-h postgres` (the container's own service name) rather than
# 127.0.0.1, because the official image trusts localhost connections. Going
# through the service name forces real password authentication.
set -uo pipefail

[[ -n ${COMPOSE_FILE:-} ]] || { echo "Run this through the Taskfile: task stack:smoke" >&2; exit 1; }

cd "$(dirname "${BASH_SOURCE[0]}")/.."

FAILS=0
pass() { echo "PASS  $1"; }
fail() { echo "FAIL  $1"; FAILS=$((FAILS + 1)); }
expect_ok()   { local d=$1; shift; if "$@" >/dev/null 2>&1; then pass "$d"; else fail "$d"; fi; }
expect_fail() { local d=$1; shift; if "$@" >/dev/null 2>&1; then fail "$d (should have been denied)"; else pass "$d"; fi; }

sec() { tr -d '\r\n' < "secrets/$1"; }

# psql_as <user> <secret-file> <db> <sql>
psql_as() {
  local user=$1 secret=$2 db=$3 sql=$4
  docker compose exec -T -e PGPASSWORD="$(sec "$secret")" postgres \
    psql -h postgres -U "$user" -d "$db" -v ON_ERROR_STOP=1 -tA -c "$sql"
}

cleanup() {
  psql_as migrator migrator_password incidents "DROP TABLE IF EXISTS smoke_test" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "== databases and roles =="
expect_ok   "superuser can log in over the network"      psql_as postgres postgres_superuser_password postgres "select 1"
expect_ok   "n8n role can use the n8n database"          psql_as n8n n8n_db_password n8n "select 1"
expect_ok   "migrator can use the incidents database"    psql_as migrator migrator_password incidents "select 1"
expect_ok   "n8n_app can connect to incidents"           psql_as n8n_app n8n_app_password incidents "select 1"
expect_fail "n8n_app cannot connect to the n8n database" psql_as n8n_app n8n_app_password n8n "select 1"
expect_fail "n8n role cannot connect to incidents"       psql_as n8n n8n_db_password incidents "select 1"

echo "== n8n_app privilege boundary =="
expect_fail "n8n_app cannot create tables"               psql_as n8n_app n8n_app_password incidents "create table nope (i int)"
expect_ok   "migrator can create a table"                psql_as migrator migrator_password incidents "create table smoke_test (id serial primary key, v text)"
expect_ok   "n8n_app can INSERT (default privileges)"    psql_as n8n_app n8n_app_password incidents "insert into smoke_test (v) values ('a')"
expect_ok   "n8n_app can SELECT"                         psql_as n8n_app n8n_app_password incidents "select * from smoke_test"
expect_ok   "n8n_app can UPDATE"                         psql_as n8n_app n8n_app_password incidents "update smoke_test set v = 'b'"
expect_fail "n8n_app cannot DELETE"                      psql_as n8n_app n8n_app_password incidents "delete from smoke_test"
expect_fail "n8n_app cannot DROP"                        psql_as n8n_app n8n_app_password incidents "drop table smoke_test"

echo "== exposure =="
if [[ -z "$(docker compose port postgres 5432 2>/dev/null)" ]]; then
  pass "Postgres has no published host port"
else
  fail "Postgres is published on the host"
fi

echo "== n8n =="
expect_ok "n8n /healthz responds" docker compose exec -T n8n wget -q --spider http://127.0.0.1:5678/healthz
expect_ok "n8n is using Postgres (no SQLite file)" bash -c '! docker compose exec -T n8n test -f /home/node/.n8n/database.sqlite'

echo
if [[ $FAILS -eq 0 ]]; then
  echo "All checks passed."
else
  echo "$FAILS check(s) failed."
  exit 1
fi