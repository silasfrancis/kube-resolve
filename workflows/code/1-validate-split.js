// Code node "Validate and split"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Input : the Webhook node item (json.body is the Alertmanager v4 payload), read by node name because the node Settings sits in between.
// Shared values (cluster name) come from workflow 17 settings, node "Settings".
// Output: one item per alert, with what the later nodes need. Throws on a malformed payload
//         (the Error Workflow from Phase 7 will report it; Alertmanager already got its 200).
const S = $('Settings').first().json.data;   // workflow 17 settings (the node in this workflow must be named Settings)
const CLUSTER = S.cluster.name;

const payload = $('Alertmanager webhook').first().json.body;
if (!payload || typeof payload !== 'object') throw new Error('payload is not a JSON object');
if (String(payload.version) !== '4') throw new Error('unsupported Alertmanager payload version: ' + payload.version);
if (!Array.isArray(payload.alerts) || payload.alerts.length === 0) throw new Error('payload has no alerts');

const SEVERITIES = ['critical', 'warning', 'info'];
// Names end up in Kubernetes API URLs, so only accept Kubernetes-style names.
const NAME = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/;
const checkName = (i, what, v) => { if (!NAME.test(v || '')) throw new Error(`alert ${i}: bad ${what} name: ${v}`); };
const out = [];

for (const [i, alert] of payload.alerts.entries()) {
  if (!['firing', 'resolved'].includes(alert.status)) throw new Error(`alert ${i}: bad status ${alert.status}`);
  if (!alert.labels || typeof alert.labels !== 'object') throw new Error(`alert ${i}: labels missing`);
  if (typeof alert.startsAt !== 'string') throw new Error(`alert ${i}: startsAt missing`);
  const l = alert.labels;
  if (l.kube_resolve !== 'true') continue;               // not ours; the route already filters, this is a second guard

  const alertType = l.alert_type || l.alertname;
  if (!alertType) throw new Error(`alert ${i}: no alert_type or alertname label`);

  const base = {
    status: alert.status,
    alert_type: alertType,
    severity: SEVERITIES.includes(l.severity) ? l.severity : 'warning',
    cluster: l.cluster || CLUSTER,
    source: 'alertmanager',
    group_key: null,
    summary: (alert.annotations && alert.annotations.summary) || alertType,
    starts_at: alert.startsAt,
    ends_at: alert.endsAt || null,
    generator_url: alert.generatorURL || null,
    labels: l,
    am_fingerprint: alert.fingerprint || null,
  };

  for (const k of ['namespace', 'pod', 'deployment', 'persistentvolumeclaim', 'node']) {
    if (l[k] !== undefined) checkName(i, k, l[k]);
  }

  if (l.node) {                                         // node alerts are cluster-scoped
    out.push({ ...base, namespace: '_cluster', target_kind: 'node', pod: null, container: null,
               workload: 'node/' + l.node, workload_resolved: true, needs_owner: false, group_key: l.node });
  } else if (!l.namespace) {
    throw new Error(`alert ${i}: no namespace label`);
  } else if (l.deployment) {
    out.push({ ...base, namespace: l.namespace, target_kind: 'deployment', pod: null, container: null,
               workload: 'deployment/' + l.deployment, workload_resolved: true, needs_owner: false });
  } else if (l.persistentvolumeclaim) {
    out.push({ ...base, namespace: l.namespace, target_kind: 'pvc', pod: null, container: null,
               workload: 'pvc/' + l.persistentvolumeclaim, workload_resolved: true, needs_owner: false });
  } else if (l.pod) {                                   // owner (workload) is looked up next
    out.push({ ...base, namespace: l.namespace, target_kind: 'pod', pod: l.pod, container: l.container || null,
               workload: null, workload_resolved: false, needs_owner: true });
  } else {
    throw new Error(`alert ${i}: cannot tell what it is about (no node, deployment, pvc or pod label)`);
  }
}

return out.map((json) => ({ json }));
