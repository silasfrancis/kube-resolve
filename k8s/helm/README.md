# Alertmanager fallback and Watchdog heartbeat (the Phase 7 piece, done early)

New files only. `alertmanager.values.yaml` replaces the whole `alertmanager:` block in
`helm/kube-prometheus-stack.values.yaml`; nothing else in that file changes.

## What it does
- `Watchdog` (always firing) goes to Slack once an hour. If the posts stop, the alerting pipeline is broken.
- Critical kube-resolve alerts go straight to Slack **and** to n8n (`continue: true`), so they are seen even
  when n8n is down. Today the only critical alert is `KRNodeNotReady`.
- `InfoInhibitor` still goes nowhere. Warning alerts still go only to n8n. Stock kube-prometheus alerts are unchanged.

## Verified
Config accepted by `amtool check-config` (Alertmanager 0.28.1), and `amtool config routes test` gave:

| Alert | Receivers |
|---|---|
| Watchdog | slack-heartbeat |
| InfoInhibitor | null |
| stock alert (no kube_resolve label) | null |
| kube-resolve, warning | n8n-ingest |
| kube-resolve, critical | slack-critical and n8n-ingest |

Not verified: Slack delivery, and whether your kps chart version passes `alertmanager.config` through unchanged.

## Steps (Linux, from the repo root)

1. **Create two Slack incoming webhooks.** In your KubeResolve app: Features, Incoming Webhooks, turn it on,
   Add New Webhook to Workspace. Make one for a heartbeat channel (quiet, hourly posts) and one for the
   alerts channel. They may be the same URL if you prefer one channel. (Adding it re-installs the app with an
   `incoming-webhook` scope; I'm describing the Slack UI from memory.)

2. **Create the Secret before applying the values**, or the Alertmanager pod cannot start (it mounts the Secret):
   ```bash
   read -rsp 'heartbeat webhook URL: ' HB; echo
   read -rsp 'critical webhook URL: ' CR; echo
   kubectl --context kind-kube-resolve -n monitoring create secret generic alertmanager-slack \
     --from-literal=heartbeat-url="$HB" --from-literal=critical-url="$CR" \
     --dry-run=client -o yaml | kubectl --context kind-kube-resolve apply -f -
   unset HB CR
   ```

3. **Replace the `alertmanager:` block** in `helm/kube-prometheus-stack.values.yaml` with the one in
   `alertmanager.values.yaml`, then re-run `task cluster:observability` (safe to re-run).

4. **Check:**
   ```bash
   kubectl --context kind-kube-resolve -n monitoring get pods | grep alertmanager
   kubectl --context kind-kube-resolve -n monitoring port-forward svc/kps-kube-prometheus-stack-alertmanager 9093:9093
   # open http://localhost:9093 : Status page shows the 4 receivers; Watchdog appears under Alerts
   ```
   The first Watchdog post should reach Slack within about a minute of the pod restarting. (The service name
   is the usual kps pattern; confirm it with `kubectl -n monitoring get svc`.)

## Caveats
- Passive: nobody is paged when the heartbeat stops. For that, add an external check later (for example
  healthchecks.io fed by the same Watchdog route).
- The webhook URLs are secrets. They live only in the cluster Secret, never in Git.
- Because the Secret is created by hand, a deleted cluster loses it. Add it to the `cluster:observability`
  task later if you want it recreated automatically.
