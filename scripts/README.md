# scripts/

## On the VM

**Fastest path on a fresh VM:** `bash scripts/bootstrap-vm.sh` runs 00 to 02 for you (add `--with-firewall`
to include 03). Keep the whole folder together: every script needs `lib.sh` next to it.
Use `bash <script>` if unzipping dropped the executable bits.

| Script | Purpose |
|---|---|
| `bootstrap-vm.sh` | Runs 00, 01, 02 (and optionally 03) in one go |
| `00-preflight.sh` | Read-only: arch, resources, firewall state, outbound reachability (incl. Cloudflare 7844) |
| `01-install-docker.sh` | Docker Engine + Compose plugin, log rotation, docker group |
| `02-install-tools.sh` | jq, git, curl, openssl, netcat, `cloudflared` CLI (the CLI is only needed on the PC, harmless here) |
| `03-start-stack.sh` | Generate secrets, `docker compose up -d`, smoke test (needs the tunnel files from your PC) |

## On your PC

| Script | Purpose |
|---|---|
| `cloudflared-tunnel.sh` | Cloudflare login, create tunnel + DNS records, write the UUID into `config.yaml`, save the credentials, optionally `--copy-to user@vm:~/kuberesolve` |
| `local/ssh-tunnel.sh` | Break-glass: `localhost:5678` to n8n on the VM (`start`, `bg`, `status`, `stop`) |

`lib.sh` holds shared helpers (sourced by the others, never run directly).
kind, kubectl and helm come in the kind phase.
