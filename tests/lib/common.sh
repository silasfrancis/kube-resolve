#!/usr/bin/env bash
# Shared helpers for the integration and SQL tests. Source this, do not run it.
# No `set -e` on purpose: a failing check is counted, it must not stop the run.

KR_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURES="$KR_ROOT/tests/fixtures"
PASS=0
FAIL=0
FAILED_NAMES=()

# ---- output --------------------------------------------------------------------------------
pass() { PASS=$((PASS + 1)); printf '  \033[32mPASS\033[0m  %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); FAILED_NAMES+=("$1"); printf '  \033[31mFAIL\033[0m  %s\n' "$1"; [[ -n ${2:-} ]] && printf '        %s\n' "$2"; }
section() { printf '\n\033[1m%s\033[0m\n' "$1"; }
summary() {
  printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
  [[ $FAIL -eq 0 ]]
}

# ---- Postgres ------------------------------------------------------------------------------
# kr_psql reads SQL on stdin. Default: the postgres container of the compose stack, as the superuser,
# on the incidents database. Override with KR_PSQL_CMD (any command that reads SQL on stdin).
kr_psql() {
  if [[ -n ${KR_PSQL_CMD:-} ]]; then
    $KR_PSQL_CMD
  else
    docker compose --env-file "$KR_ROOT/.env" -f "$KR_ROOT/compose/docker-compose.yaml" exec -T postgres \
      psql -U postgres -d incidents -At -v ON_ERROR_STOP=1
  fi
}
db() { printf '%s\n' "$1" | kr_psql; }

# ---- assertions ----------------------------------------------------------------------------
trim() { sed 's/^[[:space:]]*//;s/[[:space:]]*$//'; }

# expect "name" "<got>" "<want>"
expect() {
  if [[ $2 == "$3" ]]; then pass "$1"; else fail "$1" "expected '$3', got '$2'"; fi
}

# poll "<sql returning one value>" "<want>" [timeout seconds]; sets LAST_GOT
poll() {
  local sql=$1 want=$2 timeout=${3:-20} i
  LAST_GOT=""
  for ((i = 0; i < timeout * 2; i++)); do
    LAST_GOT=$(db "$sql" 2>/dev/null | head -1 | trim)
    [[ $LAST_GOT == "$want" ]] && return 0
    sleep 0.5
  done
  return 1
}

# check "name" "<sql returning one value>" "<want>" [timeout seconds]  (waits for n8n to catch up)
check() {
  if poll "$2" "$3" "${4:-20}"; then pass "$1"; else fail "$1" "expected '$3', got '$LAST_GOT'"; fi
}
