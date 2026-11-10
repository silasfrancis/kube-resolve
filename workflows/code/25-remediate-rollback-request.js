// Code node "Build rollback request"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 08 remediate-rollback, after "Request action" (sql/action-request.sql). Reads the plan from "Plan rollback".
// Output: { skip: true, reason } when the guards said no, otherwise { skip: false, action_id, dry_run, patch_url, patch_body_json, from_revision, to_revision, target_images }.
const a = $input.first().json;
const plan = $('Plan rollback').first().json;
if (a.status !== 'executing') {
  return [{ json: { skip: true, action_id: a.action_id, reason: a.skipped_reason || 'not executing' } }];
}
if (!plan.patch_body_json || !Number.isInteger(plan.to_revision) || !Array.isArray(plan.target_images)) {
  throw new Error('refusing to roll back: no valid plan');
}
return [{ json: { skip: false, action_id: a.action_id, dry_run: Boolean(a.dry_run), patch_url: plan.patch_url,
  patch_body_json: plan.patch_body_json, from_revision: plan.from_revision, to_revision: plan.to_revision, target_images: plan.target_images } }];
