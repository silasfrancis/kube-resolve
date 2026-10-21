#!/usr/bin/env bash
# Shared helpers. Source this, do not run it.
set -Eeuo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_DIR="$REPO_ROOT/compose"

log()  { printf '\033[1;34m[+]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[!]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[x]\033[0m %s\n' "$*" >&2; exit 1; }

need_cmd() { command -v "$1" >/dev/null 2>&1 || die "missing command: $1"; }
as_root()  { if [[ $EUID -eq 0 ]]; then "$@"; else sudo "$@"; fi; }
confirm()  { local a; read -r -p "$1 [y/N] " a; [[ $a =~ ^[Yy]$ ]]; }

# Reads KEY=VALUE settings from compose/.env (or compose/.env.example if .env does not exist).
# Variables already set in the environment win over the file, so you can override per run:
#   DOMAIN_NAME=example.org bash scripts/cloudflared-tunnel.sh
ENV_FILE_USED=""
load_env() {
  local f="$COMPOSE_DIR/.env" line key val
  if [[ ! -f $f ]]; then
    [[ -f "$COMPOSE_DIR/.env.example" ]] || die "neither compose/.env nor compose/.env.example found"
    warn "compose/.env not found, reading defaults from compose/.env.example"
    f="$COMPOSE_DIR/.env.example"
  fi
  ENV_FILE_USED="$f"
  log "Settings from ${f#"$REPO_ROOT"/} (environment variables override it)"
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    [[ $line =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"; val="${BASH_REMATCH[2]}"
    val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
    [[ -z ${!key:-} ]] && export "$key=$val"
  done < "$f"
  return 0
}

# require_var NAME: fail with a message that says where the value was looked for.
require_var() {
  local name=$1
  [[ -n ${!name:-} ]] || die "$name is not set.
  Looked in: ${ENV_FILE_USED:-(no env file loaded)}
  Set it there, or pass it for this run:  $name=<value> bash $0"
}