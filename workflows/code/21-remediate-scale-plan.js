// Code node "Plan scale"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 08 remediate-scale, after the HTTP node "Read deployment" (GET the Deployment with k8s-diagnose; Never Error on,
// Include Response Headers and Status on, Timeout 8000). That read is also the before-state (the baseline) for 09 verify.
// Input : the GET response. Reads the target from "Load target" (sql/incident-target.sql) and the policy from "Config".
// Output: one item { namespace, name, deployment_url, scale_url, from, ready, generation, to, params_json }.
//   params_json is the second-to-last value of sql/action-request.sql ({"from": n, "to": n}); when the Deployment cannot be read it is
//   '{}' and the database guard answers bad_params, so the refusal is recorded instead of nothing happening.
//   to = from + step, raised to min_replicas and cut at max_replicas. Scaling down is never planned. The AI never supplies a number.
const S = $('Settings').first().json.data;   // workflow 17 settings (the node in this workflow must be named Settings)
const K8S = S.cluster.api_url;
const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const t = $('Load target').first().json;
const cfg = $('Config').first().json.data.policy;
const act = (cfg.actions || {}).scale || {};
const resp = $input.first().json;

const [kind, name] = String(t.workload).split('/');
if (kind !== 'deployment' || !NAME.test(name || '') || !NAME.test(t.namespace || '')) {
  throw new Error('refusing to scale: not a valid deployment name: ' + t.namespace + '/' + t.workload);
}
const base = `${K8S}/apis/apps/v1/namespaces/${t.namespace}/deployments/${name}`;
const d = resp && resp.statusCode === 200 && resp.body && resp.body.spec ? resp.body : null;
const from = d && Number.isInteger(d.spec.replicas) ? d.spec.replicas : null;

let to = null;
if (from !== null) {
  const min = Number.isInteger(act.min_replicas) ? act.min_replicas : 1;
  const max = Number.isInteger(act.max_replicas) ? act.max_replicas : 0;
  const step = Number.isInteger(act.step) ? act.step : 1;
  to = Math.min(max, Math.max(from + step, min));
}
return [{
  json: {
    incident_id: t.incident_id,
    namespace: t.namespace,
    name,
    deployment_url: base,
    scale_url: `${base}/scale`,
    from,
    ready: d ? ((d.status && d.status.readyReplicas) || 0) : null,
    generation: d && d.metadata ? d.metadata.generation : null,
    to,
    params_json: from === null ? '{}' : JSON.stringify({ from, to }),
  },
}];
