// Phase 4: runs 9-remediate-restart-request.js and 10-remediate-restart-result.js with fake n8n globals.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const code = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', f), 'utf8');

function build(row) {
  return new Function('$input', '$', code('9-remediate-restart-request.js'))({ first: () => ({ json: row }) }, () => ({}))[0].json;
}
const executing = { action_id: 5, status: 'executing', skipped_reason: null, dry_run: false, namespace: 'workloads', workload: 'deployment/chaos-app' };

test('request: an action the guards skipped is passed on as a skip with its reason', () => {
  const r = build({ action_id: 5, status: 'skipped', skipped_reason: 'cooldown' });
  assert.deepEqual(r, { skip: true, action_id: 5, reason: 'cooldown' });
});

test('request: builds the deployment URL and a restartedAt patch', () => {
  const r = build(executing);
  assert.equal(r.skip, false);
  assert.equal(r.deployment_url, 'https://kube-resolve-control-plane:6443/apis/apps/v1/namespaces/workloads/deployments/chaos-app');
  const body = JSON.parse(r.patch_body_json);
  const ts = body.spec.template.metadata.annotations['kubectl.kubernetes.io/restartedAt'];
  assert.equal(ts, r.restarted_at);
  assert.ok(!Number.isNaN(Date.parse(ts)));
  assert.deepEqual(Object.keys(body), ['spec']);          // nothing but the annotation is patched
  assert.equal(r.namespace, 'workloads');
  assert.equal(r.name, 'chaos-app');
  assert.equal(r.action_id, 5);
});

test('request: dry_run is carried through', () => {
  assert.equal(build({ ...executing, dry_run: true }).dry_run, true);
  assert.equal(build(executing).dry_run, false);
});

test('request: refuses anything that is not a plain Deployment name', () => {
  for (const bad of [{ workload: 'statefulset/db' }, { workload: 'deployment/Bad_Name' }, { workload: 'deployment/' },
    { workload: 'deployment/../secrets' }, { namespace: 'a/b' }, { namespace: '' }, { workload: 'chaos-app' }]) {
    assert.throws(() => build({ ...executing, ...bad }), /refusing to restart/, JSON.stringify(bad));
  }
});

function evaluate(resp, { baseline, req } = {}) {
  const request = req || { action_id: 5, restarted_at: '2026-10-30T12:00:00.000Z' };
  const $ = (name) => {
    if (name === 'Build restart request') return { first: () => ({ json: request }) };
    if (name === 'Baseline') {
      if (baseline === undefined) throw new Error('node did not run');
      return { first: () => ({ json: baseline }) };
    }
    throw new Error(name);
  };
  return new Function('$input', '$', code('10-remediate-restart-result.js'))({ first: () => ({ json: resp }) }, $)[0].json;
}
const baselineOk = { statusCode: 200, body: { metadata: { generation: 3 }, spec: { replicas: 2 }, status: { readyReplicas: 1 } } };

test('result: 200 is a success and stores the before-state for verify', () => {
  const r = evaluate({ statusCode: 200, body: {} }, { baseline: baselineOk });
  assert.equal(r.outcome, 'succeeded');
  assert.equal(r.action_id, 5);
  const res = JSON.parse(r.result_json);
  assert.equal(res.http_status, 200);
  assert.equal(res.restarted_at, '2026-10-30T12:00:00.000Z');
  assert.deepEqual(res.baseline, { replicas: 2, ready: 1, generation: 3 });
});

test('result: Forbidden, NotFound and network errors are failures with the message', () => {
  const f = evaluate({ statusCode: 403, body: { message: 'deployments.apps "x" is forbidden' } }, { baseline: baselineOk });
  assert.equal(f.outcome, 'failed');
  assert.match(JSON.parse(f.result_json).message, /forbidden/);
  const n = evaluate({ error: { message: 'connect ETIMEDOUT' } }, { baseline: baselineOk });
  assert.equal(n.outcome, 'failed');
  assert.equal(JSON.parse(n.result_json).http_status, 0);
  assert.match(JSON.parse(n.result_json).message, /ETIMEDOUT/);
});

test('result: a missing or failed baseline does not stop the result being recorded', () => {
  assert.equal(JSON.parse(evaluate({ statusCode: 200 }).result_json).baseline, null);
  assert.equal(JSON.parse(evaluate({ statusCode: 200 }, { baseline: { statusCode: 500, body: {} } }).result_json).baseline, null);
});
