# Verify the alert fallback and the Watchdog (Phase 7)

The config is already in `k8s/helm/kube-prometheus-stack.values.yaml`. These checks prove it works. Run them from the VM, repo folder.
Nothing here changes policy or workflows. Alertmanager is in the cluster; the Slack URLs come from `compose/secrets` (see `task cluster:observability`). A port-forward is needed (see Setup).

## Setup (once per shell)
Alertmanager is not exposed on the VM (it is not a NodePort), so `localhost:9093` only works **while a port-forward is running**. Your values file sets `fullnameOverride: kps`, so the service is called `kps-alertmanager`.
```
kubectl --context kind-kube-resolve -n monitoring get svc | grep alertmanager
kubectl --context kind-kube-resolve -n monitoring port-forward svc/kps-alertmanager 9093:9093 > /dev/null 2>&1 &
sleep 2; curl -s localhost:9093/-/ready
```
The last line should print `OK`. Stop the port-forward afterwards with `kill %1` (or `pkill -f 'port-forward svc/kps-alertmanager'`).

## 1. Critical alert reaches Slack while n8n is down
The fallback route matches `kube_resolve="true"` and `severity="critical"`.
```
task dc -- stop n8n
curl -s -XPOST localhost:9093/api/v2/alerts -H 'Content-Type: application/json' -d '[{
  "labels": {"alertname":"FallbackTest","kube_resolve":"true","severity":"critical","namespace":"kr-test"},
  "annotations": {"summary":"Fallback test: n8n is stopped on purpose"}}]'
```
Expect, within about a minute (`group_wait` 10 s): a **FIRING: FallbackTest** message in the critical Slack channel. The delivery to n8n fails and is retried in the background; that is normal.
Then `task dc -- start n8n`. The test alert resolves by itself after 5 minutes (`resolve_timeout`).
If nothing arrives: the Slack Secret holds the placeholder (see the WARNING in `task cluster:observability`); fix the two files in `compose/secrets`, re-run that task and delete the Alertmanager pod.

## 2. A warning is NOT sent to Slack directly
Repeat step 1 with `"severity":"warning"` and the alertname `FallbackTestWarning`. Expect nothing in the critical channel (with n8n running it becomes an incident instead).

## 3. The Watchdog heartbeat
Expect one post an hour in the heartbeat channel: "KubeResolve alerting pipeline is alive". To prove that silence means breakage:
`kubectl --context kind-kube-resolve -n monitoring scale statefulset/prometheus-kps-prometheus --replicas=0` (check the name with `kubectl get statefulset -n monitoring`), wait for the next hourly slot, expect **no** post, then scale back to 1.
Known limit: nobody is paged by the silence. You have to notice it. An external dead man's switch is listed as future work.

## Report back
Which of 1 to 3 behaved differently, and what you saw in Slack.
