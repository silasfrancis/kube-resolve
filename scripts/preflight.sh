#!/usr/bin/env bash
# Read-only checks. Changes nothing. Run first, on the VM.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

log "OS / arch / resources"
. /etc/os-release
echo "  os   : ${PRETTY_NAME}"
echo "  arch : $(uname -m)   (arm64 images required if aarch64)"
echo "  cpu  : $(nproc) vCPU"
echo "  ram  : $(free -h | awk '/^Mem:/ {print $2}') total, swap $(free -h | awk '/^Swap:/ {print $2}')"
echo "  disk : $(df -h / | awk 'NR==2 {print $4}') free on /"
[[ $ID == ubuntu || $ID == debian ]] || warn "scripts are written for Ubuntu/Debian"
sudo -n true 2>/dev/null || warn "passwordless sudo not available; scripts will prompt for a password"

log "Firewall state (check this first if anything cannot connect)"
if command -v ufw >/dev/null; then
  as_root ufw status verbose | sed 's/^/  ufw: /'
else
  echo "  ufw: not installed"
fi
echo "  iptables INPUT chain (first rules):"
as_root iptables -S INPUT 2>/dev/null | head -n 12 | sed 's/^/    /' || true
echo "  Also check the cloud-side firewall (Oracle VCN security list / NSG): ingress should be SSH only,"
echo "  egress must allow all (or at least 443 and 7844 TCP/UDP)."

log "Outbound connectivity"
check_https() { curl -fsS -o /dev/null --max-time 8 -w '' "$1" 2>/dev/null && echo "  ok   : $1" || echo "  FAIL : $1"; }
check_https https://download.docker.com/linux/ubuntu/gpg
check_https https://pkg.cloudflare.com/cloudflare-main.gpg
check_https https://api.cloudflare.com/client/v4/ips
if timeout 6 bash -c '</dev/tcp/region1.v2.argotunnel.com/7844' 2>/dev/null; then
  echo "  ok   : Cloudflare tunnel edge, TCP 7844 (UDP 7844 cannot be tested from here)"
else
  echo "  FAIL : Cloudflare tunnel edge, TCP 7844 (cloudflared will not connect until egress allows it)"
fi
