# scripts/

Everything that *starts or applies* something is a task in the root `Taskfile.yaml` (`task` lists them).
These scripts are only for installing tools and for the two things that must run on your PC.

All settings live in one file, `.env` in the repo root (`cp .env.example .env`). The scripts read it
through `lib.sh`, Docker Compose and the Taskfile read the same file.

| Script | Where | Purpose |
|---|---|---|
| `preflight.sh` | VM | Read-only: arch, resources, firewall state, outbound reachability (incl. Cloudflare 7844) |
| `install-tools.sh` | VM | Base packages, Docker Engine + Compose, kind, kubectl, helm, task (versions from `.env`) |
| `install-tools.sh --pc` | PC | Base packages and the `cloudflared` CLI only |
| `cloudflared-tunnel.sh` | PC | Cloudflare login, create tunnel + DNS records, write the UUID into `config.yaml`, save the credentials locally |
| `push-to-vm.sh` | PC | rsync the working tree to the VM over SSH (no commit or clone needed); skips what `.pushignore` lists; sends `.env` only the first time or with `--env`, and the tunnel credentials when they exist |
| `local/ssh-tunnel.sh` | PC | Break-glass: `localhost:5678` to n8n on the VM (`start`, `bg`, `status`, `stop`) |
| `lib.sh` | | Shared helpers, sourced by the others, never run directly |

Use `bash <script>` if copying dropped the executable bits.
