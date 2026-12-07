# Runbook: install and run KubeResolve

This guide takes you from an empty Linux host to your first incident in Slack, against your own Kubernetes cluster. Follow the parts in order. Each part ends with a check.

If you would rather try the platform on a throwaway cluster first, do [testing.md](testing.md), which replaces Part 2 with a local sandbox and then returns here.

**Contents**

- [Before you start](#before-you-start)
- [Part 1: the platform host](#part-1-the-platform-host)
- [Part 2: connect the platform to your cluster](#part-2-connect-the-platform-to-your-cluster)
- [Part 3: start the platform and publish it to Slack](#part-3-start-the-platform-and-publish-it-to-slack)
- [Part 4: the Slack app](#part-4-the-slack-app)
- [Part 5: n8n](#part-5-n8n)
- [Part 6: the policy](#part-6-the-policy)
- [Part 7: verify](#part-7-verify)
- [Part 8: go live](#part-8-go-live)
- [Where to change what](#where-to-change-what)
- [Adding another namespace](#adding-another-namespace)

## Before you start

| You need | Notes |
|---|---|
| A Linux host (Ubuntu or Debian) | Runs n8n, PostgreSQL and the tunnel. 2 vCPU and 4 GB of memory is a reasonable start. Needs outbound internet and a network path to your cluster's API server, Prometheus and Loki |
| A Kubernetes cluster | Any distribution, with `kubectl` access as a cluster admin for the one-time setup |
| In the cluster | Prometheus with Alertmanager (the Prometheus Operator, for the `PrometheusRule` object), kube-state-metrics, cAdvisor metrics, and Loki holding pod logs labelled `namespace`, `pod` and `container` |
| A Slack workspace | You can create apps in it |
| A domain managed by Cloudflare | For the Slack callbacks and the protected editor. Any HTTPS proxy that forwards two paths works instead; see Part 3 |
| A Gemini API key | Optional. Get one in Google AI Studio |

**Have the values for the n8n credentials in [n8n-credentials.md](n8n-credentials.md) ready.** The workflows will not run without them. If you import the package, it creates them as empty placeholders and Part 5 tells you when to fill them in.

How the parts fit together:

| Part | What | Where it runs |
|---|---|---|
| 1 | Platform host: tools, repository, settings | the platform host |
| 2 | Cluster side: access, alert rules, Alertmanager route | your cluster |
| 3 | Start the platform and publish it to Slack | the platform host, a machine with a browser |
| 4 | Slack app | Slack |
| 5 | n8n: credentials, workflows, settings | the n8n editor |
| 6 | Policy | the platform host |
| 7 | Verify | everywhere |
| 8 | Go live | everywhere |

## Part 1: the platform host

1. Get the repository onto the host (`git clone`) and open a shell in it. Every command below runs from the repository root.
2. Check the host and install the tools (Docker Engine with Compose, `kubectl`, `task`, `helm`):
   ```bash
   bash scripts/install-tools.sh
   ```
   Log out and in again so the `docker` group applies. The installer also installs `kind`; you do not need it for a real cluster.
3. Create your settings file:
   ```bash
   cp .env.example .env
   ```
   Edit `.env`:

   | Setting | Meaning |
   |---|---|
   | `DOMAIN_NAME` | your Cloudflare-managed domain |
   | `SUBDOMAIN` | host name for the Slack callbacks (for example `kube-resolve`) |
   | `EDITOR_SUBDOMAIN` | host name for the n8n editor (for example `kube-resolve-admin`) |
   | `N8N_VERSION` | the n8n image tag; check n8n's security advisories for a current patched release |
   | `TZ` | time zone used by n8n schedules, for example the daily report |

   Leave the image versions and the rest as they are.
4. Generate the secrets (database passwords, the n8n encryption key, the Alertmanager webhook token). Existing files are never overwritten:
   ```bash
   task secrets
   ```

**Check:** `task` prints a list of tasks and `compose/secrets/` holds the generated files.

## Part 2: connect the platform to your cluster

Everything here is done with `kubectl` against your cluster. Use `--context <your-context>` if your current context is not the right one.

### 2.1 Give n8n two identities

The repository defines a read-only identity (`n8n-diagnose`) and a narrow write identity (`n8n-remediate`) in namespace `kube-resolve-system`.

1. The Roles and RoleBindings in `k8s/manifests/rbac/` grant access to the namespace `workloads`. **Edit both files and replace `workloads` with the namespace your applications run in.** For more than one namespace, copy the Role and RoleBinding blocks once per namespace. Leave the `ClusterRole` for nodes as it is.
2. Create the namespace and apply:
   ```bash
   kubectl create namespace kube-resolve-system
   kubectl apply -f k8s/manifests/rbac/
   ```
3. Check what each identity can and cannot do:
   ```bash
   SA=system:serviceaccount:kube-resolve-system
   kubectl auth can-i get pods -n <ns> --as=$SA:n8n-diagnose              # yes
   kubectl auth can-i get secrets -n <ns> --as=$SA:n8n-diagnose           # no
   kubectl auth can-i patch deployments.apps -n <ns> --as=$SA:n8n-remediate   # yes
   kubectl auth can-i delete persistentvolumeclaims -n <ns> --as=$SA:n8n-remediate  # no
   ```
4. Export the two tokens. You will paste them into n8n credentials in Part 5. Store them in the git-ignored secrets folder on the platform host:
   ```bash
   mkdir -p compose/secrets && chmod 700 compose/secrets
   for sa in diagnose remediate; do
     kubectl -n kube-resolve-system get secret n8n-$sa-token -o jsonpath='{.data.token}' | base64 -d > compose/secrets/n8n_${sa}_token
     chmod 600 compose/secrets/n8n_${sa}_token
   done
   ```
   The token Secrets are filled in by Kubernetes a few seconds after they are created. If a file is empty, wait and repeat.

### 2.2 Find the API address and CA certificate

```bash
kubectl config view --raw --minify -o jsonpath='{.clusters[0].cluster.server}'; echo
mkdir -p compose/certs
kubectl config view --raw --minify -o jsonpath='{.clusters[0].cluster.certificate-authority-data}' | base64 -d > compose/certs/cluster-ca.crt
```

The first command prints the API server URL; it must be reachable from the platform host. The second saves the cluster's CA certificate. n8n verifies TLS against it. (If your API server presents a certificate from a public CA, you can skip the CA file and the edit below.)

The API server's certificate must be valid for the host name you will use in the URL. If you reach the API through a load balancer or an alias, check that the name is in the certificate's subject alternative names.

Now make n8n trust that CA. Open `compose/docker-compose.yaml` and add the two marked lines to the `n8n` service:

```yaml
  n8n:
    environment:
      # ... existing entries ...
      NODE_EXTRA_CA_CERTS: /certs/cluster-ca.crt                # add
    volumes:
      - n8n_data:/home/node/.n8n                                # existing
      - ./certs/cluster-ca.crt:/certs/cluster-ca.crt:ro         # add
```

`NODE_EXTRA_CA_CERTS` is read when n8n starts, so it takes effect when the stack is started in Part 3.

### 2.3 Prometheus and Loki addresses

n8n queries Prometheus and Loki over HTTP without a credential. Decide the two base URLs, for example `http://prometheus.internal:9090` and `http://loki.internal:3100`. They must be reachable from the platform host and from nothing you do not trust (a private network or VPN is the usual way). No trailing slash.

### 2.4 Install the alert rules

`k8s/manifests/monitoring/alert-rules.yaml` is a `PrometheusRule` with the alerts that start incidents.

1. Check three things in the file before applying:
   - `metadata.namespace` and the `release: kps` label must match how your Prometheus selects rules. Look at your Prometheus resource's `ruleSelector` and `ruleNamespaceSelector` and change the namespace and label to match.
   - The expressions exclude system namespaces with `namespace!~"kube-.*|monitoring|kube-resolve-system|local-path-storage"`. Adjust that list to the namespaces you do not want incidents for.
   - Review the `for:` durations and the 80 percent CPU threshold against your workloads.
2. Apply it:
   ```bash
   kubectl apply -f k8s/manifests/monitoring/alert-rules.yaml
   ```

Every rule carries the label `kube_resolve: "true"` and an `alert_type`. Only alerts with that label are sent to KubeResolve.

### 2.5 Route those alerts to n8n

Add a route and a receiver to your Alertmanager configuration. The example below shows the pieces that matter; merge them into your existing configuration (in a kube-prometheus-stack install, under `alertmanager.config` in the Helm values; `k8s/helm/kube-prometheus-stack.values.yaml` is a complete working example).

```yaml
route:
  group_by: ["alertname", "namespace"]
  group_wait: 10s
  group_interval: 1m
  repeat_interval: 4h
  routes:
    - receiver: n8n-ingest
      matchers:
        - 'kube_resolve = "true"'
inhibit_rules:
  # a pod-level problem already explains "Deployment has unavailable replicas"
  - source_matchers:
      - 'alert_type =~ "CrashLoopBackOff|ImagePullBackOff|OOMKilled|PodPending"'
    target_matchers:
      - 'alert_type = "DeploymentUnavailable"'
    equal: ["namespace"]
receivers:
  - name: n8n-ingest
    webhook_configs:
      - url: https://<an address Alertmanager can reach>/webhook/alertmanager
        send_resolved: true          # required: resolved alerts close incidents
        http_config:
          authorization:
            type: Bearer
            credentials_file: /etc/alertmanager/secrets/alertmanager-n8n/token
```

The bearer token is the file `compose/secrets/alertmanager_webhook_token`, created by `task secrets` in Part 1. Put its contents in a Secret that Alertmanager mounts (`kubectl -n <monitoring-ns> create secret generic alertmanager-n8n --from-file=token=compose/secrets/alertmanager_webhook_token`, then list it under `alertmanagerSpec.secrets`).

**Alertmanager has to be able to reach n8n's `/webhook/alertmanager` path.** By default n8n is published on the platform host's loopback interface only. To let your cluster reach it, publish the port on an address the cluster can reach: in `compose/docker-compose.yaml`, change the `ports` entry of the `n8n` service from `"127.0.0.1:${N8N_PORT:-5678}:5678"` to the host's address, for example `"<host address>:${N8N_PORT:-5678}:5678"` (or to `"${N8N_PORT:-5678}:5678"` for all interfaces), and restart n8n with `task stack:up`. Then use `http://<host address>:5678/webhook/alertmanager` as the receiver URL above. If you change the port, change it in the URL too.

Do not leave the port open to the world. Allow it only from the cluster's addresses in the host firewall and any cloud security group. The path is also protected by the bearer token, but the editor is served on the same port. The tunnel keeps the public editor behind Cloudflare Access, so the port you publish should only be reachable from your private network.

If alerts do not arrive, check the firewall rules between the cluster and the host first (host firewall, cloud security group, and any network policy on the Alertmanager pod), then the receiver URL, then the token.

**Optional but recommended:** route critical `kube_resolve` alerts and the always-firing `Watchdog` alert straight to a Slack incoming webhook as well. Then critical problems and a silent pipeline are visible even when n8n is down. `k8s/helm/kube-prometheus-stack.values.yaml` shows the routes and receivers (`slack-critical`, `slack-heartbeat`).

### 2.6 Logs

`03 diagnose` queries Loki with the labels `namespace` and `pod`. Make sure your log shipper sets those labels. `k8s/helm/alloy.values.yaml` is a working Grafana Alloy configuration that also sets `container`, `app` and `node`.

**Check Part 2:** you have two token files in `compose/secrets`, a CA file in `compose/certs`, the API, Prometheus and Loki addresses written down, the alert rules visible in Prometheus (Alerts page), and the address Alertmanager will use to reach n8n.

## Part 3: start the platform and publish it to Slack

### 3.1 Cloudflare Tunnel

Run this on a machine with a browser (your workstation); the Cloudflare login needs one.

1. Clone the repository there too, `cp .env.example .env` and use the same `DOMAIN_NAME`, `SUBDOMAIN` and `EDITOR_SUBDOMAIN` as on the host.
2. Install the CLI and create the tunnel and DNS records:
   ```bash
   bash scripts/install-tools.sh --pc
   bash scripts/cloudflared-tunnel.sh
   ```
3. The script writes the tunnel ID into `compose/cloudflared/config.yaml` and saves the credentials as `compose/secrets/cloudflared-credentials.json`. **Open `config.yaml` and replace the example host names with yours** (webhook host and editor host). Remove the Prometheus and Grafana entries unless you want to publish them through the same tunnel (they must then be protected by Cloudflare Access).
4. Copy `compose/cloudflared/config.yaml` and `compose/secrets/cloudflared-credentials.json` to the same paths on the platform host.

Before starting the stack, in the Cloudflare dashboard (Zero Trust) create a **self-hosted Access application** for the editor host name with an Allow policy for your email address. Do **not** put Access on the webhook host: Slack cannot log in, and the two webhook paths are protected by the Slack signature instead.

If the tunnel will not connect, check the firewall first: cloudflared needs outbound TCP and UDP on port 7844.

### 3.2 Start the stack

On the platform host:

```bash
task stack:up
```

This generates any missing secrets, starts PostgreSQL, applies the database migrations, starts n8n and, when the tunnel credentials exist, cloudflared, then runs a smoke test.

**Back up `compose/secrets/n8n_encryption_key` somewhere off the host now.** Without it, stored n8n credentials cannot be read after a restore (see [recovery.md](recovery.md)).

Open the editor at `https://<EDITOR_SUBDOMAIN>.<DOMAIN_NAME>`, sign in through Access and create the n8n owner account.

**Check Part 3:**
```bash
task dc -- ps                                   # postgres, n8n, cloudflared healthy
curl -i https://<webhook host>/                 # 404 from cloudflared: the editor is not exposed here
curl -i https://<editor host>/                  # redirect to the Access login
```

## Part 4: the Slack app

1. At api.slack.com/apps choose **Create New App, From a manifest** and paste `slack/manifest.yaml`. **Replace the two example URLs in it with your webhook host** (`https://<webhook host>/webhook/slack-investigate` and `https://<webhook host>/webhook/slack-approval`). Install the app to your workspace.
2. Create a channel for incidents and invite the bot: `/invite @KubeResolve`. The app has no permission to post in channels it was not invited to.
3. Copy these values; you need them in Part 5:
   - the **channel ID** (channel details, bottom of the About tab);
   - the app's **Client ID and Client Secret**, or the **Bot User OAuth Token** (`xoxb-...`), depending on how you authenticate the Slack nodes (see [n8n-credentials.md](n8n-credentials.md));
   - the **Signing Secret** (Basic Information, App Credentials).
4. Copy your own **member ID** (your profile, three dots, Copy member ID). It goes into the policy as an approver in Part 6.
5. Optional, for the direct Alertmanager route: create one or two Incoming Webhooks in the app for a critical-alert channel and a heartbeat channel.

## Part 5: n8n

### 5.1 Import the workflows and credentials

**Recommended: import the n8n package.** [`workflows/package/kube-resolve.n8np`](../workflows/package/kube-resolve.n8np) is an [n8n package](https://docs.n8n.io/build/manage-workflows/n8n-packages.md) that holds all 20 workflows and the seven credentials in one file, so one command replaces twenty imports. n8n packages need n8n 2.27.0 or newer.

1. In the editor open **Settings, n8n API** and create an API key as the owner. Keep it out of Git.
2. From the repository root, on any machine that can reach your n8n, run:

   ```bash
   export N8N_URL=<address of your n8n>
   export N8N_API_KEY=<your API key>
   npx @n8n/cli package import --file=workflows/package/kube-resolve.n8np
   ```

   `N8N_URL` is the base address of your n8n, the one the command line can reach, for example `https://n8n.example.com`. It must reach the n8n API directly, so an address behind a login page such as Cloudflare Access does not work. `npx` comes with Node.js, which `scripts/install-tools.sh` installs.

n8n checks the whole package first. If anything blocks the import it writes nothing and lists every problem, so you can fix them and run the command again. On success you have the 20 workflows as unpublished drafts, with their IDs and the links between them kept, and the seven credentials as empty placeholders with the names used in [n8n-credentials.md](n8n-credentials.md). A package never contains secrets: n8n does not export credential data.

If the command is refused with a `403`, the message names the missing API key scope or license feature. A project package needs a license that supports team projects. If you cannot use the package, import file by file instead:

**Alternative: file by file.** In the editor choose **Workflows**, then import each file in `workflows/exports/` (20 files). Exports contain no credentials, so you create them yourself in 5.2.

See [workflows/package/README.md](../workflows/package/README.md) for the details of the package.

### 5.2 Credentials

- **After a package import**, the seven credentials already exist as empty placeholders. Open each one in the **Credentials** list and fill in its values as described in [n8n-credentials.md](n8n-credentials.md). Do not rename them and do not create duplicates.
- **After a file-by-file import**, create every credential in [n8n-credentials.md](n8n-credentials.md) with exactly the names given there, then open each node that shows a credential warning and select the matching credential.

A workflow that uses a credential that is still a placeholder cannot be published (5.5).

### 5.3 Check the links

Workflows refer to each other by workflow ID. The package keeps the IDs, but a file-by-file import can change them, which leaves a link pointing at the wrong workflow or at nothing. **Do not skip this check: open each workflow in the table below and confirm that every Execute Workflow node points at the right workflow by name.**

   | Open this workflow | Check its Execute Workflow nodes point to |
   |---|---|
   | 01 ingest | 02 orchestrator, 17 settings |
   | 02 orchestrator | 06 notify, 03 diagnose, 04 ai-analyze, 05 policy, 16 remediate |
   | 03 diagnose, 06 notify, 10, 12 | 17 settings |
   | 04 ai-analyze, 05 policy | 13 config |
   | 07 approval-callback | 14 slack-verify, 06 notify, 16 remediate |
   | 15 slack-investigate | 14 slack-verify, 02 orchestrator, 17 settings |
   | 16 remediate | the three 08 workflows |
   | each 08 | 09 verify, 17 settings (scale also 13 config) |
   | 09 verify | 13 config, 17 settings |
   | 11 escalation-timer | 13 config, 06 notify |
   | 18 thread-sync | 17 settings, 06 notify |

1. Check that **10 error-handler** is the Error Workflow of every other workflow (workflow settings, Error Workflow), and set it where it is not. When the IDs changed on import, the stored value points at an ID from the original instance.
2. In **18 thread-sync** settings, turn off saving of successful executions: it runs every 15 seconds.

### 5.4 Settings

Open **17 settings**, node `Values`, and replace the example values with yours. This is the single place for addresses; no other workflow has them hard-coded.

```json
{
  "cluster":    { "name": "my-cluster", "api_url": "https://<your API server>:6443" },
  "prometheus": { "url": "http://<prometheus address>" },
  "loki":       { "url": "http://<loki address>" },
  "incident":   { "reopen_window_minutes": 30 },
  "diagnosis":  { "lookback_minutes": 30, "recent_rollout_minutes": 30, "cpu_near_limit_ratio": 0.8,
                  "memory_near_limit_ratio": 0.9, "max_pods": 3, "log_tail_lines": 200,
                  "max_log_lines": 100, "max_log_bytes": 8000, "max_events": 15 },
  "slack":      { "alerts_channel_id": "<channel ID>", "thread_hours": 6 },
  "urls":       { "grafana_public": "https://<grafana address>", "prometheus_public": "https://<prometheus address>" }
}
```

| Value | Notes |
|---|---|
| `cluster.name` | A label for this cluster: lowercase letters, digits and hyphens. It is part of every incident fingerprint and of the policy allowlist, so choose it once and use the same string in `policy.yaml` |
| `cluster.api_url`, `prometheus.url`, `loki.url` | Required. No trailing slash |
| `slack.alerts_channel_id` | Required. The channel the bot posts to |
| `slack.thread_hours` | A new Slack thread starts for an incident after this many hours of activity. `0` keeps one thread |
| `urls.grafana_public` | Required. Used for the Grafana link in Slack messages; use any valid URL if you have no Grafana |
| `urls.prometheus_public` | Optional link in Slack messages |
| `diagnosis.*` | Optional tuning of how much evidence is collected. Defaults apply if the group is missing |

The workflow checks these values on every run and fails with a clear message when one is missing or malformed.

### 5.5 Publish

Publish all 20 workflows. Imported workflows arrive unpublished, and a workflow that is only saved does not run, and the webhook paths are not registered until `01`, `07` and `15` are published.

**Check Part 5:** the executions list of `18 thread-sync` fills with a run every 15 seconds and none of them fail.

## Part 6: the policy

**The policy drives everything.** `policies/kube-resolve/policy.yaml` decides which workloads may be touched, which cause gets which action, whether a person must approve, how often an action may repeat, how far it may go, and whether the AI has any say. Nothing else in the platform makes those choices, so the shipped file is a starting point: read it, and edit it to match how you want your cluster handled. Every heading is explained by comments in the file; [system.md](system.md) explains the design. Then load it into the database.

At minimum, change:

| Heading | Set to |
|---|---|
| `dry_run.enabled` | `true` for now. The whole flow runs and actions are recorded but nothing is sent to the cluster |
| `allowed_workloads` | your cluster name (the same string as `cluster.name` in 17 settings), your namespace and the Deployments that may be acted on (`deployment/<name>`; `*` is allowed inside a name with at least three literal characters). Anything not listed is never touched |
| `approvals.approvers` | your Slack member ID. An empty list means nobody can approve and nobody can run `/investigate` |
| `ai` | your model name and call limits (take them from your AI Studio quota page), or `enabled: false` to switch the AI step off |

Then:

```bash
python3 scripts/policy.py validate && bash scripts/policy-seed.sh
```

Run it again after every edit. The database, not the file, is what the workflows read.

**Check:** the seed prints one line per policy heading.

## Part 7: verify

1. **n8n can reach your cluster services.** From the host:
   ```bash
   task dc -- exec n8n wget -qO- <prometheus url>/-/healthy
   task dc -- exec n8n wget -qO- <loki url>/ready
   ```
   For the API server, open the `03 diagnose` workflow later and look for `collection_error` evidence rows on a first incident. That is what a network, DNS or TLS problem looks like.
2. **The flow works end to end without touching the cluster.** The demo posts Alertmanager fixtures and a signed `/investigate` to your n8n and checks the database. It needs your real Slack signing secret in `compose/secrets/slack_signing_secret` on the host (the same value as in the n8n credential), and dry run on:
   ```bash
   read -rs S && printf '%s' "$S" > compose/secrets/slack_signing_secret; unset S
   task demo
   task demo -- clean        # removes the demo incidents
   ```
   Messages appear in your Slack channel. The demo shows the flow and the guards; without a cluster there is nothing for diagnosis to read.
3. **A real alert reaches n8n.** Create a harmless failing workload in an allowlisted namespace, for example a Deployment whose image tag does not exist, and wait for `KRImagePullBackOff` (2 minutes). You should see a Slack message, then a thread with the investigation, the AI view and the policy decision. With dry run on, nothing is changed in the cluster. Delete the test Deployment afterwards.
4. **Approvals work.** If the decision needs approval, press **Approve** as a person on the approver list. In dry run the action is recorded and nothing changes. Press it as someone who is not on the list and confirm you are refused.

Something not working? Start with the incident's timeline:

```bash
task dc -- exec postgres psql -U postgres -d incidents -c "select id,status,alert_type,workload,started_at from incidents order by id desc limit 5;"
task dc -- exec postgres psql -U postgres -d incidents -c "select occurred_at,event_type,actor,from_status,to_status from incident_events where incident_id=<ID> order by id;"
task dc -- exec postgres psql -U postgres -d incidents -c "select * from system_errors order by id desc limit 5;"
```

and the failed executions in the n8n editor.

## Part 8: go live

1. Let a few real incidents run in dry run and read the Slack threads. Check that the diagnosis is right for your workloads, that the decisions are what you would want, and that nothing is allowlisted that should not be.
2. Tune what you need: alert thresholds in `alert-rules.yaml`, evidence limits in 17 settings, cooldowns, attempts, replica bounds and modes in `policy.yaml`.
3. In `policy.yaml` set `dry_run.enabled: false` and run `bash scripts/policy-seed.sh`. It takes effect at the next action; no republish is needed.
4. Schedule backups ([recovery.md](recovery.md)).

**The kill switch** stops every action immediately while everything else keeps working: incidents, evidence and notifications continue and decisions are recorded. It is a row in the database, and re-seeding the policy never resets it:

```bash
task dc -- exec postgres psql -U postgres -d incidents -c "update policy_config set value='{\"enabled\": true, \"reason\": \"maintenance\"}' where app='kube-resolve' and key='kill_switch';"
```

Set `"enabled": false` the same way to turn actions back on.

## Where to change what

| To change | Edit | Then |
|---|---|---|
| Addresses, Slack channel, evidence limits | `17 settings`, node `Values` | save and publish |
| What may be done, who may approve, limits, AI | `policies/kube-resolve/policy.yaml` | `python3 scripts/policy.py validate && bash scripts/policy-seed.sh` |
| When an alert fires | `k8s/manifests/monitoring/alert-rules.yaml` | `kubectl apply -f` it |
| Alert grouping, inhibit rules, receivers | your Alertmanager configuration | reload Alertmanager |
| Credentials | n8n credentials, `compose/secrets/` | restart n8n if a secret file changed |
| A new workload to protect | RBAC in its namespace, `allowed_workloads` | apply RBAC, re-seed |

Fixed safety caps live in the Code-node snippets and are not meant to be tuned: the stored size of one evidence item, the AI validator's text limits, the age limit of a Slack signature (300 seconds) and the PromQL rate windows.

## Adding another namespace

1. Copy the Role and RoleBinding blocks of both ServiceAccounts into the new namespace and apply them.
2. Add an entry for it to `allowed_workloads` in `policy.yaml` and re-seed.
3. Check that the alert rules do not exclude the namespace.
