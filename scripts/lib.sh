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

# Loads KEY=VALUE settings from .env in the repo root (the only place settings live).
# A variable already set in the environment wins, so you can override for one run:
#   DOMAIN_NAME=example.org bash scripts/cloudflared-tunnel.sh
load_env() {
  local line key val
  [[ -f $REPO_ROOT/.env ]] || die ".env not found in $REPO_ROOT. Create it with: cp .env.example .env"
  while IFS= read -r line || [[ -n $line ]]; do
    [[ $line =~ ^[[:space:]]*(#|$) ]] && continue
    [[ $line =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"
    val="${BASH_REMATCH[2]}"
    val="${val%\"}"; val="${val#\"}"
    if [[ -z ${!key:-} ]]; then export "$key=$val"; fi
  done < "$REPO_ROOT/.env"
}

require_var() { [[ -n ${!1:-} ]] || die "$1 is not set. Add it to .env (or pass $1=<value> for this run)."; }
