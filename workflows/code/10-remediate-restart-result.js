// Code node "Evaluate patch"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 08 remediate-restart, after the HTTP node "Restart" (Never Error on, Include Response Headers and Status on).
// Input : the PATCH response. Reads the request from "Build restart request" and the before-state from "Baseline".
// Output: { action_id, outcome ('succeeded' | 'failed'), result_json } for sql/action-finish.sql.
// A 200 only means the API accepted the change. It does not mean the service recovered: 09 verify decides that.
const req = $('Build restart request').first().json;
const resp = $input.first().json;
const status = typeof resp.statusCode === 'number' ? resp.statusCode : 0;
const body = resp.body || {};

let baseline = null;
try {
  const b = $('Baseline').first().json;
  const d = b.body || {};
  if (b.statusCode === 200 && d.spec) {
    baseline = { replicas: d.spec.replicas, ready: (d.status && d.status.readyReplicas) || 0,
                 generation: d.metadata && d.metadata.generation };
  }
} catch (e) { baseline = null; }

const ok = status === 200;
const result = {
  http_status: status,
  restarted_at: req.restarted_at,
  baseline,
  message: ok ? 'restart accepted by the API server' : String((body && body.message) || (resp.error && resp.error.message) || 'request failed').slice(0, 300),
};
return [{ json: { action_id: req.action_id, outcome: ok ? 'succeeded' : 'failed', result_json: JSON.stringify(result) } }];
