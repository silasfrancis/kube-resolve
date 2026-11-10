// Code node "Build scale request"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 08 remediate-scale, after "Request action" (sql/action-request.sql).
// Input : the action row (action_id, status, skipped_reason, dry_run, namespace, workload). Reads the plan from "Plan scale".
// Output: { skip: true, reason } when the guards said no, otherwise { skip: false, action_id, dry_run, scale_url, patch_body_json, from, to }.
// The change is the same thing `kubectl scale` does: a merge patch of spec.replicas on the scale subresource.
const a = $input.first().json;
const plan = $('Plan scale').first().json;
if (a.status !== 'executing') {
  return [{ json: { skip: true, action_id: a.action_id, reason: a.skipped_reason || 'not executing' } }];
}
if (!Number.isInteger(plan.to) || !Number.isInteger(plan.from) || plan.to <= plan.from) {
  throw new Error('refusing to scale: no valid plan (' + plan.from + ' -> ' + plan.to + ')');
}
return [{
  json: {
    skip: false,
    action_id: a.action_id,
    dry_run: Boolean(a.dry_run),
    scale_url: plan.scale_url,
    patch_body_json: JSON.stringify({ spec: { replicas: plan.to } }),
    from: plan.from,
    to: plan.to,
  },
}];
