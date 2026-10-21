# db/

Versioned SQL migrations for the incident store, applied by the one-shot `migrate` service in
`compose/docker-compose.yaml` (dbmate, running as the `migrator` role). n8n creates only its own
internal tables; everything in `migrations/` is ours.

- New migration: add `db/migrations/<YYYYMMDDHHMMSS>_<name>.sql` with `-- migrate:up` and `-- migrate:down` sections.
- Applied automatically on `docker compose up -d`, before n8n starts.
- Roll back the last one by hand: `docker compose run --rm migrate rollback` (see compose/README.md).
- Tables created by `migrator` automatically give `n8n_app` SELECT/INSERT/UPDATE. If a table needs
  DELETE for `n8n_app`, grant it explicitly in that table's migration.
