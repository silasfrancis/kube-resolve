#!/usr/bin/env bash
# Host firewall for the VM (Ubuntu, ufw): deny all inbound except SSH. Outbound stays open (cloudflared, Slack, Gemini, image pulls).
#   bash scripts/host-firewall.sh            read-only: shows what is listening, what ufw says, and the commands it would run
#   bash scripts/host-firewall.sh --apply    runs them (asks for sudo when needed)
# Safety: it refuses to apply when it cannot find the SSH port, and it allows that port BEFORE enabling the firewall.
# Known limit: Docker publishes container ports through its own iptables rules, which ufw does not filter. This stack only
# publishes on 127.0.0.1 (Postgres, n8n), so nothing is exposed that way; the check below lists anything that is not.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
APPLY=0; [[ ${1:-} == --apply ]] && APPLY=1
[[ -z ${1:-} || ${1:-} == --apply ]] || die "usage: bash scripts/host-firewall.sh [--apply]"
SUDO=""; [[ $(id -u) -eq 0 ]] || SUDO="sudo"

# 1. the SSH port(s) in use: from the running sshd, falling back to its config, then to 22 only if sshd is listening there
ports=()
if command -v ss > /dev/null; then
  while read -r p; do [[ -n $p ]] && ports+=("$p"); done < <(ss -tlnpH 2> /dev/null | awk '/sshd/ {n=split($4,a,":"); print a[n]}' | sort -un)
fi
if ((${#ports[@]} == 0)) && command -v sshd > /dev/null; then
  while read -r p; do [[ -n $p ]] && ports+=("$p"); done < <($SUDO sshd -T 2> /dev/null | awk '$1=="port" {print $2}' | sort -un)
fi
((${#ports[@]})) || die "could not find the SSH port (no sshd listening, no sshd -T output). Not touching the firewall."
for p in "${ports[@]}"; do [[ $p =~ ^[0-9]{1,5}$ ]] || die "unexpected SSH port value: $p"; done
log "SSH port(s): ${ports[*]}"

# 2. what listens on a non-loopback address right now (this is what a firewall has to cover)
log "TCP listeners that are not on loopback:"
if command -v ss > /dev/null; then
  ss -tlnH 2> /dev/null | awk '{print $4}' | grep -v -E '^(127\.|\[::1\]|::1)' | sort -u | sed 's/^/    /' || true
else
  echo "    (ss not installed: apt install iproute2)"
fi

# 3. ufw
command -v ufw > /dev/null || die "ufw is not installed. Install it with: sudo apt install ufw"
log "ufw status:"; $SUDO ufw status 2> /dev/null | sed 's/^/    /' || echo "    (needs sudo to read)"

cmds=("ufw default deny incoming" "ufw default allow outgoing")
for p in "${ports[@]}"; do cmds+=("ufw limit ${p}/tcp comment 'ssh'"); done
cmds+=("ufw --force enable" "ufw status verbose")

log "commands:"
for c in "${cmds[@]}"; do echo "    ${SUDO:+$SUDO }$c"; done
if ((!APPLY)); then log "dry run only. Keep your current SSH session open, then run with --apply."; exit 0; fi

log "applying (the SSH rule is added before the firewall is enabled)"
for c in "${cmds[@]}"; do eval "${SUDO:+$SUDO }$c"; done
log "done. Open a SECOND ssh session now to confirm you can still log in before closing this one."
