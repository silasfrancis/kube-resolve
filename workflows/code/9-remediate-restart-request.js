// Code node "Build restart request"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 08 remediate-restart, after "Request action" (sql/action-request.sql).
// Input : the action row (action_id, status, skipped_reason, dry_run, namespace, workload).
// Output: { skip: true, reason } when the guards said no, otherwise everything the next nodes need:
//   action_id, dry_run, namespace, name, deployment_url, patch_body_json, restarted_at.
// The restart is the same thing `kubectl rollout restart` does: a new timestamp annotation on the pod template.
const S = $('Settings').first().json.data;   // workflow 17 settings (the node in this workflow must be named Settings)
const K8S = S.cluster.api_url;
const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const a = $input.first().json;

if (a.status !== 'executing') {
  return [{ json: { skip: true, action_id: a.action_id, reason: a.skipped_reason || 'not executing' } }];
}
const [kind, name] = String(a.workload).split('/');
if (kind !== 'deployment' || !NAME.test(name || '') || !NAME.test(a.namespace || '')) {
  throw new Error('refusing to restart: not a valid deployment name: ' + a.namespace + '/' + a.workload);
}
const restartedAt = new Date().toISOString();
const body = { spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': restartedAt } } } } };
return [{
  json: {
    skip: false,
    action_id: a.action_id,
    dry_run: Boolean(a.dry_run),
    namespace: a.namespace,
    name,
    deployment_url: `${K8S}/apis/apps/v1/namespaces/${a.namespace}/deployments/${name}`,
    patch_body_json: JSON.stringify(body),
    restarted_at: restartedAt,
  },
}];
