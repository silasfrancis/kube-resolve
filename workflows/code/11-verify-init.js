// Code node "Init loop"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 09 verify, once before the Wait loop.
// Input : the Postgres node "Load verify context" (sql/verify-load.sql) and the policy from workflow 13 config, node "Config".
// Output: one item with everything the loop needs: the three request URLs, the deadline and the before-state, and the action type and, for scale, the target replica count.
//   The deadline counts from when the action finished, so a slow restart does not eat into the check window.
const S = $('Settings').first().json.data;   // workflow 17 settings (the node in this workflow must be named Settings)
const PROM = S.prometheus.url;
const K8S = S.cluster.api_url;
const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;

const row = $input.first().json;
const cfg = $('Config').first().json.data.policy;
const verify = cfg.verify || {};
const WINDOW_MIN = Number.isInteger(verify.stable_minutes) && verify.stable_minutes >= 1 && verify.stable_minutes <= 30 ? verify.stable_minutes : 3;   // policy verify.stable_minutes: "no restarts in the last N minutes" counts as stable
const [kind, name] = String(row.workload).split('/');
if (kind !== 'deployment' || !NAME.test(name || '') || !NAME.test(row.namespace || '')) {
  throw new Error('cannot verify: not a valid deployment: ' + row.namespace + '/' + row.workload);
}
let result = row.result;
if (typeof result === 'string') { try { result = JSON.parse(result); } catch (e) { result = {}; } }
result = result || {};

const finished = Date.parse(row.finished_at) || Date.now();
const sel = `namespace="${row.namespace}",pod=~"${name}-.+"`;
const q = (expr) => `${PROM}/api/v1/query?query=${encodeURIComponent(expr)}`;
return [{
  json: {
    incident_id: row.incident_id,
    action_id: row.action_id,
    namespace: row.namespace,
    name,
    alert_type: row.alert_type,
    started_at: new Date(finished).toISOString(),
    deadline_at: new Date(finished + Number(verify.deadline_minutes || 5) * 60000).toISOString(),
    poll_seconds: Number(verify.poll_seconds || 30),
    restarted_at: result.restarted_at || null,
    action_type: row.action_type || 'restart',
    target_replicas: Number.isInteger(result.to_replicas) ? result.to_replicas : null,   // scale only
    target_images: Array.isArray(result.target_images) ? result.target_images : null,     // rollback only
    baseline: result.baseline || null,
    deployment_url: `${K8S}/apis/apps/v1/namespaces/${row.namespace}/deployments/${name}`,
    alerts_url: q(`ALERTS{alertname=~"KR.*",alert_type="${row.alert_type}",alertstate="firing",${sel}}`),
    restarts_url: q(`sum(increase(kube_pod_container_status_restarts_total{${sel}}[${WINDOW_MIN}m]))`),
  },
}];
