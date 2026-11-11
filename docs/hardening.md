# Hardening (Phase 8c): what is in place, what is enforced, what is not

| Layer | What | Check | Status |
|---|---|---|---|
| Kubernetes RBAC | Two ServiceAccounts; read-only for diagnosis, a narrow write account (patch on deployments and their scale subresource, create on jobs) | `task cluster:rbac-test` (can-i, including negative tests) | built earlier |
| Kubernetes NetworkPolicy | `workloads`: default deny ingress, allow Prometheus and the load pod to reach chaos-app on 8080. `kube-resolve-system`: deny all | `bash scripts/netpol-check.sh` | **only protects when the cluster's network plugin enforces policies**. kind's default (kindnet) may not: the check says `NOT ENFORCED` (exit 3) in that case |
| Host firewall | ufw: deny inbound except SSH, allow outbound | `bash scripts/host-firewall.sh` (dry run), `--apply` to enable | script verified with stubs; not run on a VM |
| Published ports | Postgres and n8n bind to 127.0.0.1 only | `ss -tln` (the firewall script lists non-loopback listeners) | built earlier |
| Secrets | `.env`, `compose/secrets`, `certs`, `backups` ignored by Git; permissions; no secret patterns in tracked files | `bash scripts/check-secrets.sh` | verified on test repos |
| n8n | no `kubectl`, no kubeconfig, no Execute Command; tokens as separate credentials; TLS verification on | review | built earlier |
| Policy | every action allowlisted, bounded, with guards in the database; the AI only recommends | `policies/kube-resolve/policy.yaml` | built |

## Known limits (state these in the README)
- **NetworkPolicy enforcement depends on the network plugin.** To make the policies real on kind, create the cluster with `networking.disableDefaultCNI: true` and install Calico or Cilium. That was left out on purpose to keep the setup simple.
- Egress is not restricted, and the `monitoring` namespace has no default-deny: the Prometheus operator's admission webhooks and the NodePort access from n8n make a blanket deny risky without testing against an enforcing plugin.
- ufw does not filter ports that Docker publishes. This stack publishes only on loopback, which is why it is safe; the firewall script lists any listener that is not.
- The host firewall protects the VM only; the n8n callback path is reachable through the Cloudflare Tunnel (outbound connection), with Slack signature verification on every request.
- Tokens for the ServiceAccounts are long-lived Secrets (short-lived tokens with rotation are future work).
