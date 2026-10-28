#!/usr/bin/env bash
# One entry point. Run from the repo root.
#   tests/run.sh unit          Code-node snippets and other pure logic. Needs only Node.
#   tests/run.sh sql           Queries against a throwaway Postgres. Needs Docker.
#   tests/run.sh integration   Posts fixtures to the running n8n like Alertmanager does. Needs the stack, no cluster.
#   tests/run.sh all           Everything above (default).
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2
status=0
run() { printf '\n\033[1;34m== %s ==\033[0m\n' "$1"; shift; "$@" || status=1; }

unit()        { node --test tests/unit/*.test.js; }
sql()         { bash tests/sql/run.sh; }
integration() { local f rc=0; for f in tests/integration/phase*.sh; do run "$f" bash "$f" || rc=1; done; return $rc; }

case "${1:-all}" in
  unit)        run unit unit ;;
  sql)         run sql sql ;;
  integration) integration || status=1 ;;
  all)         run unit unit; run sql sql; integration || status=1 ;;
  *)           echo "usage: tests/run.sh [unit|sql|integration|all]" >&2; exit 2 ;;
esac
exit $status
