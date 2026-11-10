// Code node "Evaluate patch"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 08 remediate-scale, after the HTTP node "Scale" (PATCH, Never Error on, Include Response Headers and Status on).
// Input : the PATCH response. Reads the request from "Build scale request" and the before-state from "Plan scale".
// Output: { action_id, outcome ('succeeded' | 'failed'), result_json } for sql/action-finish.sql.
// A 200 whose body shows the new replica count means the API accepted the change. It does not mean the service recovered: 09 verify decides that.
const req = $('Build scale request').first().json;
const plan = $('Plan scale').first().json;
const resp = $input.first().json;
const status = typeof resp.statusCode === 'number' ? resp.statusCode : 0;
const body = resp.body || {};
const reported = body.spec && body.spec.replicas;
const ok = status === 200 && reported === req.to;
const result = {
  http_status: status,
  from_replicas: req.from,
  to_replicas: req.to,
  reported_replicas: typeof reported === 'number' ? reported : null,
  baseline: { replicas: plan.from, ready: plan.ready, generation: plan.generation },
  message: ok ? `scale accepted by the API server (${req.from} -> ${req.to})`
              : String((body && body.message) || (resp.error && resp.error.message) || 'request failed').slice(0, 300),
};
return [{ json: { action_id: req.action_id, outcome: ok ? 'succeeded' : 'failed', result_json: JSON.stringify(result) } }];
