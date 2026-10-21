#!/usr/bin/env bash
# BREAK-GLASS ONLY. Normal editor access is https://n8n-admin.lefrancis.org (Cloudflare Access).
# Run on YOUR machine (not the VM). Forwards localhost:5678 to n8n on the VM over SSH, for when
# the tunnel or Access is down. The editor may misbehave because N8N_EDITOR_BASE_URL points at
# the admin hostname; for an emergency session set N8N_EDITOR_BASE_URL=http://localhost:5678 in
# compose/.env on the VM and run `docker compose up -d n8n`.
#
#   ./ssh-tunnel.sh start  user@vm     foreground, Ctrl-C to stop
#   ./ssh-tunnel.sh bg     user@vm     background (uses an SSH control socket)
#   ./ssh-tunnel.sh status user@vm
#   ./ssh-tunnel.sh stop   user@vm
#
# user@vm can also come from the VM_HOST env var or be an alias from ~/.ssh/config.
# Then open http://localhost:5678
set -euo pipefail

ACTION="${1:-start}"
VM_HOST="${2:-${VM_HOST:-}}"
LOCAL_PORT="${LOCAL_PORT:-5678}"
REMOTE_PORT="${REMOTE_PORT:-5678}"
SOCK="${TMPDIR:-/tmp}/kuberesolve-n8n-tunnel.sock"

[[ -n $VM_HOST ]] || { echo "usage: $0 {start|bg|status|stop} user@vm   (or set VM_HOST)" >&2; exit 1; }

SSH_OPTS=(-o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3)
FORWARD="127.0.0.1:${LOCAL_PORT}:127.0.0.1:${REMOTE_PORT}"

case "$ACTION" in
  start)  echo "Tunnel up: http://localhost:${LOCAL_PORT} -> ${VM_HOST} (Ctrl-C to stop)"
          exec ssh -N -L "$FORWARD" "${SSH_OPTS[@]}" "$VM_HOST" ;;
  bg)     ssh -fN -M -S "$SOCK" -L "$FORWARD" "${SSH_OPTS[@]}" "$VM_HOST"
          echo "Tunnel running in background: http://localhost:${LOCAL_PORT}" ;;
  status) ssh -S "$SOCK" -O check "$VM_HOST" ;;
  stop)   ssh -S "$SOCK" -O exit "$VM_HOST" ;;
  *)      echo "unknown action: $ACTION" >&2; exit 1 ;;
esac
