// Code node "Evaluate patch"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 08 remediate-rollback, after the HTTP node "Rollback" (PATCH, Never Error on, Include Response Headers and Status on).
// Output: { action_id, outcome ('succeeded' | 'failed'), result_json } for sql/action-finish.sql.
// A 200 whose Deployment now carries the target images means the API accepted the change. Recovery is decided by 09 verify.
const req = $('Build rollback request').first().json;
const plan = $('Plan rollback').first().json;
const resp = $input.first().json;
const status = typeof resp.statusCode === 'number' ? resp.statusCode : 0;
const body = resp.body || {};
const now = ((((body.spec || {}).template || {}).spec || {}).containers || []).map((c) => c.name + '=' + c.image);
const ok = status === 200 && JSON.stringify(now) === JSON.stringify(req.target_images);
const result = {
  http_status: status, from_revision: req.from_revision, to_revision: req.to_revision, target_images: req.target_images,
  baseline: plan.baseline,
  message: ok ? `rollback accepted by the API server (revision ${req.from_revision} -> template of revision ${req.to_revision})`
              : String((body && body.message) || (resp.error && resp.error.message) || 'the Deployment does not show the target images').slice(0, 300),
};
return [{ json: { action_id: req.action_id, outcome: ok ? 'succeeded' : 'failed', result_json: JSON.stringify(result) } }];
