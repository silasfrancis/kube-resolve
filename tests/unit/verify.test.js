// Phase 4: runs 11-verify-init.js and 12-verify-evaluate.js with fake n8n globals.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const code = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', f), 'utf8');

const FINISHED = '2026-10-30T12:00:00.000Z';
const row = { incident_id: 7, action_id: 5, cluster: 'kube-resolve', namespace: 'workloads', workload: 'deployment/chaos-app',
  alert_type: 'CrashLoopBackOff', status: 'verifying', action_type: 'restart', finished_at: FINISHED,
  result: { restarted_at: '2026-10-30T11:59:58.000Z', baseline: { replicas: 2, ready: 1, generation: 3 } } };
function init(r, verify) {
  const $ = (n) => { if (n === 'Config') return { first: () => ({ json: { ok: true, data: { policy: { verify: verify || { deadline_minutes: 5, poll_seconds: 30 } } } } }) }; throw new Error(n); };
  return new Function('$input', '$', code('11-verify-init.js'))({ first: () => ({ json: r }) }, $)[0].json;
}

test('init: deadline counts from when the action finished, polls at the configured interval', () => {
  const i = init(row);
  assert.equal(i.started_at, FINISHED);
  assert.equal(i.deadline_at, '2026-10-30T12:05:00.000Z');
  assert.equal(i.poll_seconds, 30);
  assert.equal(i.restarted_at, '2026-10-30T11:59:58.000Z');
  assert.deepEqual(i.baseline, { replicas: 2, ready: 1, generation: 3 });
  assert.equal(i.name, 'chaos-app');
  assert.equal(i.deployment_url, 'https://kube-resolve-control-plane:6443/apis/apps/v1/namespaces/workloads/deployments/chaos-app');
});

test('init: the Prometheus URLs are scoped to the workload and the alert type', () => {
  const i = init(row);
  const alerts = decodeURIComponent(i.alerts_url);
  assert.ok(i.alerts_url.startsWith('http://kube-resolve-control-plane:30090/api/v1/query?query='));
  assert.match(alerts, /ALERTS\{alertname=~"KR\.\*",alert_type="CrashLoopBackOff",alertstate="firing",namespace="workloads",pod=~"chaos-app-\.\+"\}/);
  assert.match(decodeURIComponent(i.restarts_url), /increase\(kube_pod_container_status_restarts_total\{namespace="workloads",pod=~"chaos-app-\.\+"\}\[3m\]\)/);
});

test('init: policy values and a JSON-string result are handled, bad names refused', () => {
  assert.equal(init(row, { deadline_minutes: 2, poll_seconds: 10 }).deadline_at, '2026-10-30T12:02:00.000Z');
  assert.equal(init({ ...row, result: JSON.stringify(row.result) }).restarted_at, '2026-10-30T11:59:58.000Z');
  assert.equal(init({ ...row, result: null }).baseline, null);
  assert.throws(() => init({ ...row, workload: 'statefulset/db' }), /cannot verify/);
  assert.throws(() => init({ ...row, namespace: 'a/b' }), /cannot verify/);
});

// ---------------------------------------------------------------- evaluate
const initItem = (extra) => ({ ...init(row), now: '2026-10-30T12:01:00.000Z', ...extra });
const goodDeployment = () => ({ statusCode: 200, body: { metadata: { generation: 4 },
  spec: { replicas: 2, template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': '2026-10-30T11:59:58.000Z' } } } },
  status: { observedGeneration: 4, updatedReplicas: 2, readyReplicas: 2, availableReplicas: 2, conditions: [{ type: 'Progressing', status: 'True' }] } } });
const prom = (result) => ({ statusCode: 200, body: { status: 'success', data: { result } } });
const quiet = () => prom([]);
const zero = () => prom([{ metric: {}, value: [1, '0'] }]);

function evaluate({ dep = goodDeployment(), alerts = quiet(), restarts = zero(), init: i = initItem() } = {}) {
  const $ = (n) => ({ 'Init loop': i, 'Get deployment': dep, 'Get alerts': alerts, 'Get restarts': restarts }[n] === undefined
    ? (() => { throw new Error(n); })() : { first: () => ({ json: { 'Init loop': i, 'Get deployment': dep, 'Get alerts': alerts, 'Get restarts': restarts }[n] }) });
  return new Function('$input', '$', code('12-verify-evaluate.js'))({ first: () => ({ json: {} }) }, $)[0].json;
}

test('evaluate: recovered only when every check passes', () => {
  const r = evaluate();
  assert.equal(r.state, 'recovered');
  assert.deepEqual(r.checks, { restart_applied: true, rollout_complete: true, pods_ready: true, restarts_stable: true, alert_cleared: true });
  assert.equal(r.elapsed_seconds, 60);
});

test('evaluate: each failing check alone keeps the state pending (before the deadline)', () => {
  const notReady = goodDeployment(); notReady.body.status.readyReplicas = 1;
  let r = evaluate({ dep: notReady });
  assert.equal(r.state, 'pending'); assert.equal(r.checks.pods_ready, false);

  const unavailable = goodDeployment(); unavailable.body.status.unavailableReplicas = 1;
  assert.equal(evaluate({ dep: unavailable }).checks.pods_ready, false);

  const stale = goodDeployment(); stale.body.spec.template.metadata.annotations['kubectl.kubernetes.io/restartedAt'] = '2026-10-30T11:00:00.000Z';
  r = evaluate({ dep: stale });
  assert.equal(r.state, 'pending'); assert.equal(r.checks.restart_applied, false);

  const noAnnotation = goodDeployment(); noAnnotation.body.spec.template.metadata.annotations = {};
  assert.equal(evaluate({ dep: noAnnotation }).checks.restart_applied, false);

  const rolling = goodDeployment(); rolling.body.status.updatedReplicas = 1;
  assert.equal(evaluate({ dep: rolling }).checks.rollout_complete, false);

  const unseen = goodDeployment(); unseen.body.status.observedGeneration = 3;
  assert.equal(evaluate({ dep: unseen }).checks.rollout_complete, false);

  r = evaluate({ alerts: prom([{ metric: { alertname: 'KRPodCrashLooping' }, value: [1, '1'] }]) });
  assert.equal(r.state, 'pending'); assert.equal(r.checks.alert_cleared, false);

  r = evaluate({ restarts: prom([{ metric: {}, value: [1, '2'] }]) });
  assert.equal(r.state, 'pending'); assert.equal(r.checks.restarts_stable, false);
});

test('evaluate: an empty restart result means no restarts', () => {
  assert.equal(evaluate({ restarts: prom([]) }).checks.restarts_stable, true);
});

test('evaluate: data that cannot be read is "not known", never "recovered"', () => {
  let r = evaluate({ dep: { statusCode: 0, error: { message: 'timeout' } } });
  assert.equal(r.state, 'pending');
  assert.equal(r.checks.pods_ready, null);
  r = evaluate({ alerts: { statusCode: 0 }, restarts: { statusCode: 500, body: {} } });
  assert.equal(r.state, 'pending');
  assert.equal(r.checks.alert_cleared, null);
  assert.equal(r.checks.restarts_stable, null);
  r = evaluate({ alerts: { statusCode: 200, body: { status: 'error' } } });
  assert.equal(r.checks.alert_cleared, null);
  assert.equal(evaluate({ dep: { statusCode: 404, body: {} }, alerts: { statusCode: 0 }, restarts: { statusCode: 0 } }).state, 'pending');
});

test('evaluate: at the deadline a pending state becomes failed', () => {
  const notReady = goodDeployment(); notReady.body.status.readyReplicas = 1;
  const r = evaluate({ dep: notReady, init: initItem({ now: '2026-10-30T12:05:00.000Z' }) });
  assert.equal(r.state, 'failed');
  assert.equal(r.reason, 'deadline_exceeded');
});

test('evaluate: fewer ready replicas than before the restart is reported as worse', () => {
  const worse = goodDeployment(); worse.body.status.readyReplicas = 0; worse.body.status.availableReplicas = 0;
  const r = evaluate({ dep: worse, init: initItem({ now: '2026-10-30T12:05:01.000Z' }) });   // baseline had 1 ready
  assert.equal(r.state, 'failed');
  assert.equal(r.reason, 'worse_than_before');
});

test('evaluate: a deployment that hit its progress deadline fails at once, before the deadline', () => {
  const stuck = goodDeployment();
  stuck.body.status.conditions = [{ type: 'Progressing', status: 'False', reason: 'ProgressDeadlineExceeded' }];
  stuck.body.status.readyReplicas = 1;
  const r = evaluate({ dep: stuck });
  assert.equal(r.state, 'failed');
  assert.equal(r.reason, 'progress_deadline_exceeded');
});

test('evaluate: recovery at the last moment still counts as recovered', () => {
  assert.equal(evaluate({ init: initItem({ now: '2026-10-30T12:05:00.000Z' }) }).state, 'recovered');
});
