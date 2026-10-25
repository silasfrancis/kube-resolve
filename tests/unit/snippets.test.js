// Runs the exact Code-node snippets (workflows/code) with fake n8n globals. No n8n, no cluster.
// Run from the repo root:  node --test tests/unit/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const code = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', f), 'utf8');
const sample = (f) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'alertmanager', f), 'utf8'));

// "Run Once for All Items" snippet
function runAll(file, items) {
  const fn = new Function('$input', '$', code(file));
  return fn({ first: () => items[0], all: () => items }, () => ({})).map((i) => i.json);
}
// "Run Once for Each Item" snippet; upstream = { 'Node name': json }
function runEach(file, item, upstream) {
  const fn = new Function('$input', '$', code(file));
  const $ = (name) => ({ item: { json: upstream[name] } });
  return fn({ item }, $).json;
}
const webhook = (body) => ({ json: { body } });

const alert = (labels, status = 'firing') => ({
  status, labels: { kube_resolve: 'true', severity: 'warning', ...labels },
  annotations: { summary: 's' }, startsAt: '2026-10-24T10:00:00Z', endsAt: '0001-01-01T00:00:00Z',
});
const payload = (...alerts) => ({ version: '4', alerts });

// ---------------- 1 validate-split ----------------
test('validate-split: crashloop sample gives two pod alerts needing owner lookup', () => {
  const out = runAll('1-validate-split.js', [webhook(sample('crashloop-firing.json'))]);
  assert.equal(out.length, 2);
  assert.equal(out[0].target_kind, 'pod');
  assert.equal(out[0].needs_owner, true);
  assert.equal(out[0].alert_type, 'CrashLoopBackOff');
  assert.equal(out[0].cluster, 'kube-resolve');
});

test('validate-split: deployment, pvc and node alerts get a workload straight away', () => {
  const out = runAll('1-validate-split.js', [webhook(payload(
    alert({ alertname: 'KRDeploymentUnavailable', alert_type: 'DeploymentUnavailable', namespace: 'workloads', deployment: 'chaos-app' }),
    alert({ alertname: 'KRPVCPending', alert_type: 'PVCPending', namespace: 'workloads', persistentvolumeclaim: 'chaos-app-data' }),
    alert({ alertname: 'KRNodeNotReady', alert_type: 'NodeNotReady', node: 'kube-resolve-control-plane', severity: 'critical' }),
  ))]);
  assert.deepEqual(out.map((a) => a.workload), ['deployment/chaos-app', 'pvc/chaos-app-data', 'node/kube-resolve-control-plane']);
  assert.ok(out.every((a) => a.needs_owner === false && a.workload_resolved === true));
  assert.equal(out[2].namespace, '_cluster');
  assert.equal(out[2].group_key, 'kube-resolve-control-plane');
  assert.equal(out[2].severity, 'critical');
});

test('validate-split: alerts without kube_resolve=true are skipped; unknown severity becomes warning', () => {
  const stock = alert({ alertname: 'KubeSomething', namespace: 'x', pod: 'p' });
  stock.labels.kube_resolve = undefined;
  const odd = alert({ alertname: 'A', alert_type: 'PodPending', namespace: 'workloads', pod: 'p', severity: 'page' });
  const out = runAll('1-validate-split.js', [webhook(payload(stock, odd))]);
  assert.equal(out.length, 1);
  assert.equal(out[0].severity, 'warning');
});

test('validate-split: malformed payloads throw', () => {
  const bad = (body, re) => assert.throws(() => runAll('1-validate-split.js', [webhook(body)]), re);
  bad(undefined, /not a JSON object/);
  bad({ version: '3', alerts: [alert({})] }, /version/);
  bad({ version: '4', alerts: [] }, /no alerts/);
  bad(payload({ ...alert({ alertname: 'A', namespace: 'n', pod: 'p' }), status: 'weird' }), /bad status/);
  bad(payload(alert({ alert_type: 'PodPending', pod: 'p' })), /no namespace/);
  bad(payload(alert({ alert_type: 'PodPending', namespace: 'n' })), /cannot tell/);
  bad(payload(alert({ alert_type: 'PodPending', namespace: 'workloads', pod: '../../secrets' })), /bad pod name/);
  bad(payload(alert({ alert_type: 'PodPending', namespace: 'a/b', pod: 'p' })), /bad namespace name/);
});

// ---------------- 2 owner-step-1 ----------------
const podAlert = { pod: 'chaos-app-7d9f8b6c5d-x2k9q', namespace: 'workloads', alert_type: 'CrashLoopBackOff', status: 'firing' };
const step1 = (resp) => runEach('2-owner-step-1.js', { json: resp }, { 'Validate and split': podAlert });
const podBody = (owners) => ({ statusCode: 200, body: { metadata: { ownerReferences: owners } } });

test('owner-step-1: ReplicaSet owner asks for the ReplicaSet lookup', () => {
  const r = step1(podBody([{ kind: 'ReplicaSet', name: 'chaos-app-7d9f8b6c5d', controller: true }]));
  assert.equal(r.needs_rs, true);
  assert.equal(r.rs_name, 'chaos-app-7d9f8b6c5d');
  assert.equal(r.workload, null);
});
test('owner-step-1: other owners and bare pods resolve directly', () => {
  assert.equal(step1(podBody([{ kind: 'StatefulSet', name: 'db', controller: true }])).workload, 'statefulset/db');
  assert.equal(step1(podBody([{ kind: 'Job', name: 'k6-run', controller: true }])).workload, 'job/k6-run');
  assert.equal(step1(podBody([])).workload, 'pod/' + podAlert.pod);
  assert.equal(step1(podBody([])).workload_resolved, true);
});
test('owner-step-1: missing pod falls back to a name guess and says so', () => {
  const r = step1({ statusCode: 404, body: {} });
  assert.equal(r.workload, 'deployment/chaos-app');
  assert.equal(r.workload_resolved, false);
  assert.equal(step1({ error: { message: 'timeout' } }).workload, 'deployment/chaos-app');
});
test('owner-step-1: name guesses for other shapes', () => {
  const g = (pod) => runEach('2-owner-step-1.js', { json: { statusCode: 404 } }, { 'Validate and split': { ...podAlert, pod } }).workload;
  assert.equal(g('db-0'), 'statefulset/db');
  assert.equal(g('my-app-v2-5c4b9d7f6-abcde'), 'deployment/my-app-v2');
  assert.equal(g('standalone'), 'pod/standalone');
});

// ---------------- 3 owner-step-2 ----------------
const withRs = { ...podAlert, rs_name: 'chaos-app-7d9f8b6c5d', needs_rs: true };
const step2 = (resp) => runEach('3-owner-step-2.js', { json: resp }, { 'Owner step 1': withRs });
test('owner-step-2: Deployment owner, bare ReplicaSet, and gone ReplicaSet', () => {
  const dep = step2({ statusCode: 200, body: { metadata: { ownerReferences: [{ kind: 'Deployment', name: 'chaos-app', controller: true }] } } });
  assert.equal(dep.workload, 'deployment/chaos-app');
  assert.equal(dep.workload_resolved, true);
  assert.equal(step2({ statusCode: 200, body: { metadata: {} } }).workload, 'replicaset/chaos-app-7d9f8b6c5d');
  const gone = step2({ statusCode: 404 });
  assert.equal(gone.workload, 'deployment/chaos-app');
  assert.equal(gone.workload_resolved, false);
});

// ---------------- 4 build-record ----------------
const rec = (o) => ({ json: { cluster: 'kube-resolve', namespace: 'workloads', workload: 'deployment/chaos-app',
  alert_type: 'CrashLoopBackOff', severity: 'warning', source: 'alertmanager', group_key: null, summary: 's',
  starts_at: '2026-10-24T10:00:00Z', labels: {}, workload_resolved: true, status: 'firing', pod: 'p1', ...o } });

test('build-record: pods of one workload collapse into one firing record', () => {
  const out = runAll('4-build-record.js', [rec({ pod: 'p1' }), rec({ pod: 'p2' })]);
  assert.equal(out.length, 1);
  assert.equal(out[0].status, 'firing');
  assert.deepEqual(out[0].pods, ['p1', 'p2']);
  assert.equal(out[0].fingerprint_input, 'kube-resolve|workloads|deployment/chaos-app|CrashLoopBackOff');
  assert.equal(out[0].reopen_window_minutes, 30);
});
test('build-record: one pod cleared while another still fails stays firing', () => {
  const out = runAll('4-build-record.js', [rec({ pod: 'p1', status: 'resolved' }), rec({ pod: 'p2' })]);
  assert.equal(out[0].status, 'firing');
});
test('build-record: all cleared resolves; different workloads stay separate; worst severity wins', () => {
  assert.equal(runAll('4-build-record.js', [rec({ status: 'resolved' }), rec({ pod: 'p2', status: 'resolved' })])[0].status, 'resolved');
  const out = runAll('4-build-record.js', [rec({}), rec({ workload: 'deployment/other', severity: 'critical' }), rec({ pod: 'p2', severity: 'critical' })]);
  assert.equal(out.length, 2);
  assert.equal(out.find((r) => r.workload === 'deployment/chaos-app').severity, 'critical');
});

// ---------------- end to end on the sample payloads ----------------
test('chain on the samples: two crashing pods become one incident with the documented fingerprint', () => {
  const alerts = runAll('1-validate-split.js', [webhook(sample('crashloop-firing.json'))]);
  const owned = alerts.map((a) => {
    const s1 = runEach('2-owner-step-1.js', { json: podBody([{ kind: 'ReplicaSet', name: 'kr-test-app-7d9f8b6c5d', controller: true }]) }, { 'Validate and split': a });
    return runEach('3-owner-step-2.js', { json: { statusCode: 200, body: { metadata: { ownerReferences: [{ kind: 'Deployment', name: 'kr-test-app', controller: true }] } } } }, { 'Owner step 1': s1 });
  });
  const records = runAll('4-build-record.js', owned.map((json) => ({ json })));
  assert.equal(records.length, 1);
  const hash = crypto.createHash('sha256').update(records[0].fingerprint_input).digest('hex');
  assert.equal(hash, 'f2b805691db6ebe891dd32980d27a497992b3eaba97245c2b609dd8b1dcfeac7');
});

// ---------------- 5 notify-blocks ----------------
const incidentRow = { id: 7, status: 'new', severity: 'warning', cluster: 'kube-resolve', namespace: 'workloads',
  workload: 'deployment/chaos-app', alert_type: 'CrashLoopBackOff', started_at: '2026-10-24T10:00:00Z',
  reopen_count: 0, slack_channel: null, slack_message_ts: null, summary: 'pod <x> & y is crashing' };
const notify = (row) => runEach('5-notify-blocks.js', { json: row }, {});

test('notify: first message posts, escapes Slack characters, stays valid JSON', () => {
  const r = notify(incidentRow);
  assert.equal(r.update, false);
  assert.equal(r.ts, null);
  const blocks = JSON.parse(r.blocks_json);
  assert.equal(blocks[0].type, 'header');
  assert.match(blocks[0].text.text, /CrashLoopBackOff: deployment\/chaos-app/);
  assert.match(JSON.stringify(blocks), /pod &lt;x&gt; &amp; y is crashing/);
  assert.equal(blocks[1].fields.length, 6);
});
test('notify: an existing Slack message is updated in place; reopen is shown; header is capped', () => {
  const r = notify({ ...incidentRow, slack_channel: 'C123', slack_message_ts: '1700000000.000100', reopen_count: 2,
                     workload: 'deployment/' + 'x'.repeat(300) });
  assert.equal(r.update, true);
  assert.equal(r.channel, 'C123');
  assert.equal(r.ts, '1700000000.000100');
  const blocks = JSON.parse(r.blocks_json);
  assert.ok(blocks[0].text.text.length <= 150);
  assert.match(JSON.stringify(blocks[1]), /reopened 2x/);
});
