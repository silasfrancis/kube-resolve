# compose/

Platform stack for kube-resolve: **n8n** and **PostgreSQL** (n8n's own database plus the incident store).

```
compose/
  docker-compose.yaml        n8n + postgres
  docker-compose.kind.yaml   VM-only override: attaches n8n to the kind network
  docker-compose.tunnel.yaml VM-only override: adds cloudflared for the Slack callbacks
  cloudflared/config.yaml    tunnel ingress rules (only the Slack webhook paths)
  secrets/                  generated, gitignored
  scripts/
    gen-secrets.sh          creates secrets/* (never overwrites)
    smoke-test.sh           checks DBs, role boundaries, exposure, n8n health
    postgres/init/          bind-mounted to /docker-entrypoint-initdb.d
      01-init-databases.sh  creates the n8n + incidents databases and 3 roles
```

The incident tables come from `../db/migrations`, applied by the one-shot `migrate` service
(dbmate, as the `migrator` role) after Postgres is healthy and before n8n starts.
Roll back the latest migration by hand:
`docker compose run --rm --entrypoint /bin/sh migrate -c 'export DATABASE_URL="postgres://migrator:$(cat /run/secrets/migrator_password)@postgres:5432/incidents?sslmode=disable"; dbmate --no-dump-schema --migrations-dir /db/migrations rollback'`

## First run (local or VM)

```bash
cp .env.example .env         # repo root: the one settings file for everything
task stack:up                # secrets, pull, start, wait for health, smoke test
task dc -- ps                # any docker compose command, with the right files and .env
```

For a local run, uncomment `N8N_EDITOR_BASE_URL=http://localhost:5678` in the root `.env`, then open
http://localhost:5678 and create the owner account. On the VM the editor lives at
`https://n8n-admin.lefrancis.org` (see the tunnel section below).

## Design notes

- **Two databases, three roles.** `n8n` owns n8n's database. `migrator` owns the
  incident store and is the only role that can change its schema. `n8n_app` is what
  workflows use at runtime: SELECT, INSERT and UPDATE through default privileges,
  no DELETE, no DDL.
- **Postgres is never published** and sits on an `internal` network with no route out.
  n8n sits on both `backend` and `edge` (for outbound Slack and Gemini calls).
- **n8n is published on 127.0.0.1 only.** Slack's callback will arrive through
  cloudflared on the Compose network later, not through a host port.
- **Execute Command node is excluded** and env access from Code nodes is blocked.
- **Init scripts run once**, on an empty data volume. After editing one:
  `task dc -- down -v && task stack:up` (this wipes all data).
- **Back up `secrets/n8n_encryption_key` somewhere off the VM.** Losing it makes
  stored n8n credentials unreadable.
- **Secret files are mode 644** inside a 700 directory, because the containers run as
  non-root users and read them through a bind mount.

## On the VM, once kind exists

Nothing to edit. `task cluster:create` creates the `kind` Docker network and writes the API CA to
`compose/certs/kind-ca.crt`; after that `task stack:up` automatically adds `docker-compose.kind.yaml`
(kind network, CA mount and `NODE_EXTRA_CA_CERTS`) and recreates n8n. The same goes for
`docker-compose.tunnel.yaml`, which is added once `secrets/cloudflared-credentials.json` exists.

## Cloudflare Tunnel (Slack callbacks and the editor)

`cloudflared` makes an outbound connection to Cloudflare, so the VM keeps zero inbound
ports (Oracle security list and ufw stay SSH-only). One tunnel serves two hostnames:

| Hostname | Exposes | Protection |
|---|---|---|
| `n8n.lefrancis.org` | only `/webhook/slack-approval` and `/webhook/slack-investigate`; everything else 404s at cloudflared | Slack request signature verified in `07 approval-callback` |
| `n8n-admin.lefrancis.org` | the full n8n editor | Cloudflare Access (only your identity gets through) |

Cloudflare terminates HTTPS for both. n8n itself listens on plain http inside the Docker network.
Alertmanager to n8n stays on the internal Docker network and never uses the tunnel.

### Setup

Prerequisites: lefrancis.org is active on Cloudflare, and there are no existing `n8n` or
`n8n-admin` A/AAAA/CNAME records in that zone (delete them, otherwise the DNS step reports a
conflict and your VM IP stays exposed).

**On the VM**
1. `cp .env.example .env` and review it. Use the same `SUBDOMAIN`, `EDITOR_SUBDOMAIN` and
   `DOMAIN_NAME` on your PC.
2. `bash scripts/preflight.sh`, then `bash scripts/install-tools.sh` (Docker + Compose, kind,
   kubectl, helm, task). Log out and back in so the docker group applies.

**On your PC** (the Cloudflare login needs a browser)
3. `cp .env.example .env`, `bash scripts/install-tools.sh --pc` (installs the `cloudflared` CLI), then run
   `bash scripts/cloudflared-tunnel.sh`. It logs in, creates the tunnel and both DNS records, and
   writes the UUID into `cloudflared/config.yaml` and the credentials into
   `secrets/cloudflared-credentials.json`. Commit the updated `config.yaml`.
   Then set `VM_HOST` in `.env` and run `bash scripts/push-to-vm.sh`, which sends the code, the
   config and the credentials to the VM.
4. **Create the Cloudflare Access application before starting the stack** (below).

**Back on the VM**
5. `task stack:up`: generates secrets, starts the stack, runs the smoke test.
6. Test from anywhere:
   - `curl -i https://n8n.lefrancis.org/` returns 404 from cloudflared (editor not exposed there).
   - `curl -i -X POST https://n8n.lefrancis.org/webhook/slack-approval` reaches n8n and
     returns n8n's JSON "webhook not registered" 404 until the workflow is active.
   - `curl -i https://n8n-admin.lefrancis.org/` returns a 302 redirect to `cloudflareaccess.com`
     (Access login), not the n8n page.
   - In a browser, open `https://n8n-admin.lefrancis.org`, sign in through Access, then create
     the n8n owner account.

### Cloudflare Access for the editor

In the Cloudflare dashboard, open **Zero Trust** (first time: choose a team name and the free
plan; Cloudflare may ask for a payment method even for free, check their current terms).
Menu names shift occasionally, so follow their current "self-hosted application" docs if
the labels differ.

1. **Access controls, Applications, Add an application, Self-hosted.**
2. Name: `n8n editor`. Public hostname: `n8n-admin.lefrancis.org` (whole hostname, no path).
3. Add a policy: action **Allow**, rule **Emails** equal to your email address. Leave everything
   else off so nobody else matches.
4. Login method: **One-time PIN** (emailed code) is enough to start; add Google or GitHub
   SSO later if you prefer.
5. Set a session duration you are comfortable with (for example 8 hours) and save.

Do not put an Access application on `n8n.lefrancis.org`: Slack cannot log in, and the webhook
paths are protected by the Slack signature check instead.

Optional: a Cloudflare rate-limit or WAF rule on the webhook hostname.

If the tunnel will not connect, check the firewall first: cloudflared needs **outbound**
port 7844 (TCP and UDP) to Cloudflare, so confirm the Oracle security list egress rules
and any ufw outbound policy allow it.

### Break-glass

If Access or the tunnel is down, reach n8n over SSH with `scripts/local/ssh-tunnel.sh`
(see the note in that script about `N8N_EDITOR_BASE_URL`), or use `docker compose exec`
on the VM.
