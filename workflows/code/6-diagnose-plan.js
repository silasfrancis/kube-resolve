// Code node "Plan requests"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Used by 03 diagnose (one workflow for every alert type: the alert type in the incident decides what is planned).
// Input : one item from the Postgres node "Load incident" (workflows/sql/diagnose-load.sql).
// Output: one item per read-only request: { key, kind, ref, target, source, url, expects }.
//   target 'k8s'     -> HTTP node "K8s requests"     (credential k8s-diagnose)
//   target 'metrics' -> HTTP node "Metrics requests" (no credential: never send the ServiceAccount token to Prometheus or Loki)
// Nothing here changes the cluster. Every name is validated before it is put in a URL or a query.
const S = $('Settings').first().json.data;   // workflow 17 settings (the node in this workflow must be named Settings)
const K8S = S.cluster.api_url;
const PROM = S.prometheus.url;
const LOKI = S.loki.url;
// Tuning values come from the `diagnosis` group of workflow 17 settings; the numbers here are only the defaults.
const D = S.diagnosis || {};
const tune = (v, def, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : def);   // a missing or invalid setting keeps the default
const MAX_PODS = tune(D.max_pods, 3, 1, 10);                 // pods investigated one by one; the namespace pod list covers the rest
const LOOKBACK_MIN = tune(D.lookback_minutes, 30, 5, 240);     // metric and log window
const LOG_TAIL_LINES = tune(D.log_tail_lines, 200, 20, 2000);  // lines read from each pod's log
const LOKI_LIMIT = tune(D.max_log_lines, 100, 10, 1000);       // lines asked from Loki

const inc = $input.first().json;
const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;   // no dots: names go into PromQL and LogQL regexes
const ok = (s) => typeof s === 'string' && s.length <= 253 && NAME.test(s);

const ns = inc.namespace;
if (!ok(ns)) throw new Error('bad namespace name: ' + ns);
const [kind, name] = String(inc.workload || '').split('/');
if (!ok(name)) throw new Error('bad workload name: ' + inc.workload);

let pods = inc.pods;
if (typeof pods === 'string') { try { pods = JSON.parse(pods); } catch (e) { pods = []; } }
pods = (Array.isArray(pods) ? pods : []).filter(ok).slice(0, MAX_PODS);

const reqs = [];
const k8s = (key, kind_, ref, path) => reqs.push({ key, kind: kind_, ref, target: 'k8s', source: 'kubernetes', url: K8S + path, expects: 'json' });
const text = (key, kind_, ref, path) => reqs.push({ key, kind: kind_, ref, target: 'k8s', source: 'kubernetes', url: K8S + path, expects: 'text' });
const prom = (ref, q) => reqs.push({ key: 'prom:' + ref, kind: 'metric', ref, target: 'metrics', source: 'prometheus',
  url: PROM + '/api/v1/query?query=' + encodeURIComponent(q), expects: 'json' });
const loki = (ref, q) => {
  const end = Date.now();
  const start = end - LOOKBACK_MIN * 60 * 1000;
  reqs.push({ key: 'loki:' + ref, kind: 'loki_logs', ref, target: 'metrics', source: 'loki', expects: 'json',
    url: LOKI + '/loki/api/v1/query_range?query=' + encodeURIComponent(q) + '&limit=' + LOKI_LIMIT + '&direction=backward&start=' + start + '000000&end=' + end + '000000' });
};
const evq = (obj) => `/api/v1/namespaces/${ns}/events?fieldSelector=${encodeURIComponent('involvedObject.name=' + obj)}`;

const POD_TYPES = ['CrashLoopBackOff', 'ImagePullBackOff', 'OOMKilled', 'PodPending'];
const type = inc.alert_type;

if (POD_TYPES.includes(type)) {
  for (const p of pods) {
    k8s('pod:' + p, 'pod_status', p, `/api/v1/namespaces/${ns}/pods/${p}`);
    k8s('events:' + p, 'events', p, evq(p));
    if (type === 'CrashLoopBackOff' || type === 'OOMKilled') {
      // No container parameter: fine for single-container pods; a multi-container pod answers 400 and is recorded as such.
      text('logs:' + p, 'logs_current', p, `/api/v1/namespaces/${ns}/pods/${p}/log?tailLines=${LOG_TAIL_LINES}`);
      text('logs-previous:' + p, 'logs_previous', p, `/api/v1/namespaces/${ns}/pods/${p}/log?tailLines=${LOG_TAIL_LINES}&previous=true`);
    }
  }
  k8s('namespace-pods', 'namespace_pods', ns, `/api/v1/namespaces/${ns}/pods`);
  if (kind === 'deployment') {
    k8s('deployment', 'deployment', name, `/apis/apps/v1/namespaces/${ns}/deployments/${name}`);
    k8s('replicasets', 'replicasets', name, `/apis/apps/v1/namespaces/${ns}/replicasets`);
  }
  if (type === 'PodPending') k8s('nodes', 'nodes', 'all', '/api/v1/nodes');
  if (kind === 'deployment') {
    const sel = `namespace="${ns}",pod=~"${name}-.+"`;
    prom('restarts', `sum(increase(kube_pod_container_status_restarts_total{${sel}}[${LOOKBACK_MIN}m]))`);
    prom('last-terminated', `kube_pod_container_status_last_terminated_reason{${sel}} == 1`);
    prom('waiting', `kube_pod_container_status_waiting_reason{${sel}} == 1`);
    if (type === 'OOMKilled') {
      prom('memory-used', `max by (pod) (container_memory_working_set_bytes{${sel},container!=""})`);
      prom('memory-limit', `max by (pod) (kube_pod_container_resource_limits{${sel},resource="memory"})`);
    }
    loki('app-logs', `{${sel}}`);
  }
} else if (type === 'DeploymentUnavailable') {
  if (kind !== 'deployment') throw new Error('DeploymentUnavailable needs a deployment workload, got ' + inc.workload);
  k8s('deployment', 'deployment', name, `/apis/apps/v1/namespaces/${ns}/deployments/${name}`);
  k8s('replicasets', 'replicasets', name, `/apis/apps/v1/namespaces/${ns}/replicasets`);
  k8s('events:' + name, 'events', name, evq(name));
  k8s('namespace-pods', 'namespace_pods', ns, `/api/v1/namespaces/${ns}/pods`);
  for (const p of pods) k8s('events:' + p, 'events', p, evq(p));
  const sel = `namespace="${ns}",pod=~"${name}-.+"`;
  prom('unavailable', `kube_deployment_status_replicas_unavailable{namespace="${ns}",deployment="${name}"}`);
  prom('restarts', `sum(increase(kube_pod_container_status_restarts_total{${sel}}[${LOOKBACK_MIN}m]))`);
  prom('waiting', `kube_pod_container_status_waiting_reason{${sel}} == 1`);
  loki('app-logs', `{${sel}}`);
} else if (type === 'HighCPU') {
  // CPU saturation: read-only evidence about load, limits, throttling and replica count. Scale is the fix this evidence can support.
  if (kind !== 'deployment') throw new Error('HighCPU needs a deployment workload, got ' + inc.workload);
  k8s('deployment', 'deployment', name, `/apis/apps/v1/namespaces/${ns}/deployments/${name}`);
  k8s('replicasets', 'replicasets', name, `/apis/apps/v1/namespaces/${ns}/replicasets`);
  k8s('events:' + name, 'events', name, evq(name));
  k8s('namespace-pods', 'namespace_pods', ns, `/api/v1/namespaces/${ns}/pods`);
  for (const p of pods) k8s('events:' + p, 'events', p, evq(p));
  const sel = `namespace=\"${ns}\",pod=~\"${name}-.+\"`;
  prom('cpu-used', `sum by (pod) (rate(container_cpu_usage_seconds_total{${sel},container!=\"\"}[2m]))`);
  prom('cpu-limit', `sum by (pod) (kube_pod_container_resource_limits{${sel},resource=\"cpu\"})`);
  prom('cpu-throttled', `sum by (pod) (rate(container_cpu_cfs_throttled_periods_total{${sel},container!=\"\"}[2m])) / sum by (pod) (rate(container_cpu_cfs_periods_total{${sel},container!=\"\"}[2m]))`);
  prom('restarts', `sum(increase(kube_pod_container_status_restarts_total{${sel}}[${LOOKBACK_MIN}m]))`);
  loki('app-logs', `{${sel}}`);
} else if (type === 'PVCPending') {
  if (kind !== 'pvc') throw new Error('PVCPending needs a pvc workload, got ' + inc.workload);
  k8s('pvc', 'pvc', name, `/api/v1/namespaces/${ns}/persistentvolumeclaims/${name}`);
  k8s('events:' + name, 'events', name, evq(name));
  k8s('namespace-pods', 'namespace_pods', ns, `/api/v1/namespaces/${ns}/pods`);
  prom('pvc-phase', `kube_persistentvolumeclaim_status_phase{namespace="${ns}",persistentvolumeclaim="${name}"} == 1`);
} else {
  throw new Error('no diagnose plan for alert type ' + type);
}

// Always: which kube-resolve alerts are firing in this namespace right now (confirms the alert is still active).
prom('alerts-firing', `ALERTS{kube_resolve="true",namespace="${ns}",alertstate="firing"}`);

return reqs.map((r) => ({ json: r }));
