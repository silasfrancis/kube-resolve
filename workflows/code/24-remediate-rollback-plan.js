// Code node "Plan rollback"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 08 remediate-rollback, after the two HTTP nodes "Read deployment" and "Read replicasets" (both GET with k8s-diagnose,
// Never Error on, Include Response Headers and Status on, Timeout 8000). Reads the target from "Load target".
// Output: one item { patch_url, patch_body_json, params_json, from_revision, to_revision, age_minutes, target_images, baseline }.
// It does what `kubectl rollout undo` does: take the pod template of the newest ReplicaSet older than the current one, remove the
// pod-template-hash label, and replace /spec/template of the Deployment with it (a JSON patch). Nothing comes from the AI.
// When something cannot be read, params_json is '{}' and the database guard answers bad_params, so the refusal is recorded.
const S = $('Settings').first().json.data;   // workflow 17 settings (the node in this workflow must be named Settings)
const K8S = S.cluster.api_url;
const NAME = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const t = $('Load target').first().json;
const [kind, name] = String(t.workload).split('/');
if (kind !== 'deployment' || !NAME.test(name || '') || !NAME.test(t.namespace || '')) {
  throw new Error('refusing to roll back: not a valid deployment name: ' + t.namespace + '/' + t.workload);
}
const patchUrl = `${K8S}/apis/apps/v1/namespaces/${t.namespace}/deployments/${name}`;
const dResp = $('Read deployment').first().json;
const rResp = $('Read replicasets').first().json;
const dep = dResp && dResp.statusCode === 200 && dResp.body && dResp.body.spec ? dResp.body : null;
const items = rResp && rResp.statusCode === 200 && rResp.body && Array.isArray(rResp.body.items) ? rResp.body.items : null;
const REV = 'deployment.kubernetes.io/revision';
const imagesOf = (tpl) => (((tpl || {}).spec || {}).containers || []).map((c) => c.name + '=' + c.image);

const out = { incident_id: t.incident_id, patch_url: patchUrl, patch_body_json: '', params_json: '{}',
  from_revision: null, to_revision: null, age_minutes: null, target_images: null, baseline: null };

if (dep && items) {
  const fromRev = Number(((dep.metadata || {}).annotations || {})[REV]);
  const owned = items
    .filter((r) => ((r.metadata || {}).ownerReferences || []).some((o) => o.kind === 'Deployment' && o.name === name))
    .map((r) => ({ revision: Number((r.metadata.annotations || {})[REV]), created: Date.parse(r.metadata.creationTimestamp), template: (r.spec || {}).template }))
    .filter((r) => Number.isInteger(r.revision) && r.revision > 0 && r.template);
  const current = owned.find((r) => r.revision === fromRev);
  const older = owned.filter((r) => r.revision < fromRev).sort((a, b) => b.revision - a.revision);
  const curImages = JSON.stringify(imagesOf(current && current.template));
  // the newest older revision whose containers differ from the current ones (a rollback to an identical template would change nothing)
  const target = older.find((r) => JSON.stringify(imagesOf(r.template)) !== curImages) || null;
  out.baseline = { replicas: dep.spec.replicas, ready: (dep.status && dep.status.readyReplicas) || 0,
    generation: dep.metadata && dep.metadata.generation, revision: fromRev };
  if (Number.isInteger(fromRev) && current && Number.isFinite(current.created)) {
    // A ReplicaSet is reused when you go back to an old template, so its creation time can be days old. The Deployment's last progress
    // time says when this revision started rolling out; use the later of the two.
    const progress = ((((dep.status || {}).conditions) || []).find((c) => c.type === 'Progressing') || {}).lastUpdateTime;
    const changedAt = Math.max(current.created, Number.isFinite(Date.parse(progress)) ? Date.parse(progress) : 0);
    const age = Math.max(0, Math.round((Date.now() - changedAt) / 60000));
    out.from_revision = fromRev; out.age_minutes = age;
    out.to_revision = target ? target.revision : null;
    out.params_json = JSON.stringify({ from_revision: fromRev, to_revision: out.to_revision, age_minutes: age });
    if (target) {
      const tpl = JSON.parse(JSON.stringify(target.template));
      if (tpl.metadata && tpl.metadata.labels) delete tpl.metadata.labels['pod-template-hash'];
      out.patch_body_json = JSON.stringify([{ op: 'replace', path: '/spec/template', value: tpl }]);
      out.target_images = imagesOf(tpl);
    }
  }
}
return [{ json: out }];
