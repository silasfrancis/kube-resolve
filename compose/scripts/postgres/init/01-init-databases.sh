#!/usr/bin/env bash
# Runs ONCE, on first boot of an empty data directory
# (docker-entrypoint-initdb.d). To re-run it: `docker compose down -v`.
#
# Creates:
#   databases : n8n (n8n's own persistence), incidents (kube-resolve incident store)
#   roles     : n8n       owns the n8n database
#               migrator  owns the incidents database, runs schema migrations only
#               n8n_app   used by workflows at runtime: SELECT/INSERT/UPDATE on
#                         incident tables, cannot alter or drop anything
set -Eeuo pipefail

read_secret() { tr -d '\r\n' < "/run/secrets/$1"; }

N8N_PW="$(read_secret n8n_db_password)"
MIGRATOR_PW="$(read_secret migrator_password)"
APP_PW="$(read_secret n8n_app_password)"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v n8n_pw="$N8N_PW" \
  -v migrator_pw="$MIGRATOR_PW" \
  -v app_pw="$APP_PW" <<'SQL'

CREATE ROLE n8n      LOGIN PASSWORD :'n8n_pw'      NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE migrator LOGIN PASSWORD :'migrator_pw' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE n8n_app  LOGIN PASSWORD :'app_pw'      NOSUPERUSER NOCREATEDB NOCREATEROLE;

CREATE DATABASE n8n       OWNER n8n;
CREATE DATABASE incidents OWNER migrator;

REVOKE ALL ON DATABASE n8n       FROM PUBLIC;
REVOKE ALL ON DATABASE incidents FROM PUBLIC;
GRANT CONNECT ON DATABASE incidents TO n8n_app;

-- Incident store: lock down the public schema, then pre-grant what n8n_app
-- gets on every table/sequence the migrator creates from now on.
\connect incidents

REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO migrator;
GRANT USAGE ON SCHEMA public TO n8n_app;

ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO n8n_app;
ALTER DEFAULT PRIVILEGES FOR ROLE migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO n8n_app;

-- DELETE is deliberately not granted. Where a table really needs it,
-- grant it explicitly in that table's migration.
SQL

echo "init: databases and roles created"
