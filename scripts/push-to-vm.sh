#!/usr/bin/env bash
# Run on YOUR PC. Copies the working tree to the VM over SSH (rsync), so you can test
# without committing or cloning. Only changed files are sent.
#
#   bash scripts/push-to-vm.sh          code only
#   bash scripts/push-to-vm.sh --env    also overwrite .env on the VM with your local .env
#
# VM_HOST (user@host, or an alias from ~/.ssh/config) and VM_DIR come from .env.
# Sample ~/.ssh/config
#   mkdir -p ~/.ssh && chmod 700 ~/.ssh
#   cat >> ~/.ssh/config <<'EOF'
#   Host oracle-vm
#       HostName [IP_ADDRESS]
#       User ubuntu
#       IdentityFile ~/.ssh/oracle_vm
#       IdentitiesOnly yes
#   EOF
#   chmod 600 ~/.ssh/config ~/.ssh/oracle_vm
#
# Not sent: everything listed in .pushignore, plus .git, .env, compose/secrets and compose/certs.
# Sent on their own: .env (only the first time, or with --env) and
# compose/secrets/cloudflared-credentials.json (if it exists on this PC, mode 644 on the VM).
# Files that exist only on the VM (.env, secrets, certs) are never deleted by the sync.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

SEND_ENV=false
case "${1:-}" in
  "")    ;;
  --env) SEND_ENV=true ;;
  *)     die "usage: bash scripts/push-to-vm.sh [--env]" ;;
esac

need_cmd rsync
load_env
require_var VM_HOST
VM_DIR="${VM_DIR:-kube-resolve}"     # relative to the VM user's home
CREDS="compose/secrets/cloudflared-credentials.json"

log "Pushing to $VM_HOST:$VM_DIR"
ssh "$VM_HOST" "mkdir -p '$VM_DIR'"

EXCLUDES=(--exclude='.git/' --exclude='/.env' --exclude='compose/secrets/' --exclude='compose/certs/')
[[ -f $REPO_ROOT/.pushignore ]] && EXCLUDES+=(--exclude-from="$REPO_ROOT/.pushignore")
rsync -az --delete --itemize-changes "${EXCLUDES[@]}" "$REPO_ROOT/" "$VM_HOST:$VM_DIR/"

if $SEND_ENV; then
  rsync -az "$REPO_ROOT/.env" "$VM_HOST:$VM_DIR/.env"
  log ".env sent (overwrote the VM's copy)"
else
  rsync -az --ignore-existing "$REPO_ROOT/.env" "$VM_HOST:$VM_DIR/.env"   # first push only
fi

if [[ -f $REPO_ROOT/$CREDS ]]; then
  ssh "$VM_HOST" "mkdir -p '$VM_DIR/compose/secrets' && chmod 700 '$VM_DIR/compose/secrets'"
  rsync -az --chmod=F644 "$REPO_ROOT/$CREDS" "$VM_HOST:$VM_DIR/$CREDS"
  log "Tunnel credentials sent"
fi

log "Done. On the VM:  cd $VM_DIR && task stack:up      (or from here: ssh -t $VM_HOST 'cd $VM_DIR && task stack:up')"
