// Phase 3: runs the exact snippets 6-diagnose-plan.js, 7-diagnose-evidence.js and 5-notify-blocks.js
// with fake n8n globals and recorded Kubernetes / Prometheus / Loki responses (tests/fixtures/kubernetes).
// No n8n, no cluster.   node --test tests/unit/diagnose.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const code = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', f), 'utf8');
const scenario = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'kubernetes', n + '.json'), 'utf8'));

function plan(incident) {
  const fn = new Function('$input', '$', code('6-diagnose-plan.js'));
  return fn({ first: () => ({ json: incident }), all: () => [{ json: incident }] }, () => ({})).map((i) => i.json);
}
// responses: { key: {statusCode, body} }; order is reversed on purpose to prove responses are paired by
// $('Plan requests').itemMatching() and not by position.
function evidence(incident, responses, { missing = { statusCode: 500, body: { message: 'no fixture' } } } = {}) {
  const reqs = plan(incident);
  const order = reqs.slice().reverse();
  const inputs = order.map((r) => ({ json: responses[r.key] || missing }));
  const $ = (name) => {
    if (name === 'Load incident') return { first: () => ({ json: incident }) };
    if (name === 'Plan requests') return { itemMatching: (i) => ({ json: order[i] }) };
    throw new Error('unexpected node ' + name);
  };
  const fn = new Function('$input', '$', code('7-diagnose-evidence.js'));
  const out = fn({ all: () => inputs }, $);
  assert.equal(out.length, 1);
  return out[0].json;
}
const rowsOf = (r, kind) => r.rows.filter((x) => x.kind === kind);
const codes = (r) => r.hints.map((h) => h.code);

// ---------------------------------------------------------------- plan
test('plan: OOM incident plans pod, events, both logs, namespace pods, deployment, metrics and Loki', () => {
  const s = scenario('oom-crashloop');
  const keys = plan(s.incident).map((r) => r.key);
  for (const k of ['pod:chaos-app-7d9f8b6c5d-x2k9q', 'events:chaos-app-7d9f8b6c5d-x2k9q', 'logs:chaos-app-7d9f8b6c5d-x2k9q',
    'logs-previous:chaos-app-7d9f8b6c5d-x2k9q', 'namespace-pods', 'deployment', 'replicasets', 'prom:restarts',
    'prom:memory-used', 'prom:memory-limit', 'loki:app-logs', 'prom:alerts-firing']) assert.ok(keys.includes(k), 'missing ' + k);
});

test('plan: k8s requests carry the API host, metrics requests do not; previous logs use previous=true', () => {
  const reqs = plan(scenario('oom-crashloop').incident);
  for (const r of reqs.filter((x) => x.target === 'k8s')) assert.ok(r.url.startsWith('https://kube-resolve-control-plane:6443/'), r.url);
  assert.ok(reqs.filter((x) => x.target === 'metrics').every((r) => r.url.startsWith('http://kube-resolve-control-plane:30')));
  assert.match(reqs.find((r) => r.kind === 'logs_previous').url, /previous=true/);
  assert.match(reqs.find((r) => r.key === 'prom:restarts').url, /kube_pod_container_status_restarts_total/);
  assert.match(decodeURIComponent(reqs.find((r) => r.kind === 'loki_logs').url), /\{namespace="workloads",pod=~"chaos-app-\.\+"\}/);
});

test('plan: at most 3 pods, names are validated, bad pod names are dropped', () => {
  const inc = { ...scenario('oom-crashloop').incident, pods: ['a1', 'b2', 'c3', 'd4', '../../secrets', 'Bad_Name'] };
  const pods = plan(inc).filter((r) => r.kind === 'pod_status').map((r) => r.ref);
  assert.deepEqual(pods, ['a1', 'b2', 'c3']);
});

test('plan: pods may arrive as a JSON string', () => {
  const inc = { ...scenario('oom-crashloop').incident, pods: '["a1"]' };
  assert.deepEqual(plan(inc).filter((r) => r.kind === 'pod_status').map((r) => r.ref), ['a1']);
});

test('plan: ImagePullBackOff has no log requests; PodPending adds nodes; PVC and rollout plans', () => {
  assert.equal(plan(scenario('imagepull').incident).filter((r) => r.kind.startsWith('logs')).length, 0);
  assert.ok(plan(scenario('pending-unschedulable').incident).some((r) => r.kind === 'nodes'));
  const pvc = plan(scenario('pvc-pending').incident);
  assert.ok(pvc.some((r) => r.kind === 'pvc' && r.url.endsWith('/persistentvolumeclaims/chaos-app-data')));
  const roll = plan(scenario('bad-rollout').incident);
  assert.ok(roll.some((r) => r.key === 'replicasets') && roll.some((r) => r.key === 'prom:unavailable'));
});

test('plan: rejects bad names and unsupported alert types', () => {
  const base = scenario('oom-crashloop').incident;
  assert.throws(() => plan({ ...base, namespace: 'a/b' }), /bad namespace/);
  assert.throws(() => plan({ ...base, workload: 'deployment/Bad.Name' }), /bad workload/);
  assert.throws(() => plan({ ...base, alert_type: 'NodeNotReady', workload: 'node/n1' }), /no diagnose plan/);
  assert.throws(() => plan({ ...base, alert_type: 'PVCPending' }), /needs a pvc workload/);
});

// ---------------------------------------------------------------- evidence: scenarios
test('evidence: OOM crash loop is diagnosed as resource/oom_killed, redacted, with expected row kinds', () => {
  const s = scenario('oom-crashloop');
  const r = evidence(s.incident, s.responses);
  assert.equal(r.incident_id, 42);
  assert.equal(r.likely_category, 'resource');
  assert.equal(r.hints[0].code, 'oom_killed');
  assert.match(r.hints[0].detail, /137/);
  assert.match(r.hints[0].detail, /64Mi/);
  assert.ok(codes(r).includes('memory_near_limit'));
  assert.ok(codes(r).includes('restarts_increasing'));
  assert.equal(r.partial, false);
  assert.equal(r.errors.length, 0);
  for (const kind of ['pod_status', 'events', 'logs_current', 'logs_previous', 'namespace_pods', 'deployment', 'replicasets', 'metric', 'loki_logs', 'hints']) {
    assert.ok(rowsOf(r, kind).length > 0, 'no row of kind ' + kind);
  }
  assert.ok(r.rows.every((x) => x.redacted === true));
  assert.deepEqual([...new Set(r.rows.map((x) => x.source))].sort(), ['kubernetes', 'loki', 'other', 'prometheus']);
});

test('evidence: secrets never reach the rows (pod env, passwords, bearer tokens, token= in Loki lines)', () => {
  const s = scenario('oom-crashloop');
  const all = JSON.stringify(evidence(s.incident, s.responses));
  for (const secret of ['hunter2-super-secret', 'hunter2', 'abcdefghijklmnop1234567890', 'abc123secretvalue']) {
    assert.ok(!all.includes(secret), 'leaked: ' + secret);
  }
  assert.ok(all.includes('[REDACTED]'));
  assert.ok(!all.includes('"env"'), 'pod env must not be copied');
});

test('evidence: missing pod and no previous logs are recorded as facts, not errors', () => {
  const s = scenario('oom-crashloop');
  const r = evidence(s.incident, s.responses);
  assert.ok(rowsOf(r, 'pod_status').some((x) => x.payload.missing === true));
  const prev = rowsOf(r, 'logs_previous').find((x) => x.payload.ref === 'chaos-app-7d9f8b6c5d-x2k9q');
  assert.equal(prev.payload.available, false);
  assert.ok(prev && /previous terminated container/.test(prev.payload.reason));
  assert.equal(r.partial, false);
});

test('evidence: image pull failure is a deployment problem with the image name', () => {
  const s = scenario('imagepull');
  const r = evidence(s.incident, s.responses);
  assert.equal(r.hints[0].code, 'image_pull_failed');
  assert.equal(r.likely_category, 'deployment');
  assert.match(r.hints[0].detail, /9\.9\.9/);
});

test('evidence: missing secret is a config problem, partial because the deployment call failed', () => {
  const s = scenario('config-error');
  const r = evidence(s.incident, s.responses);
  assert.equal(r.hints[0].code, 'container_config_error');
  assert.equal(r.likely_category, 'config');
  assert.match(r.hints[0].detail, /db-creds/);
  assert.equal(r.partial, true);
  assert.ok(r.errors.some((e) => e.key === 'deployment' && e.status === 500));
  assert.ok(rowsOf(r, 'collection_error').some((x) => x.payload.request === 'deployment'));
  // 400 from the log endpoint (container never started) is not an error
  assert.ok(rowsOf(r, 'logs_current').every((x) => x.payload.available === false));
});

test('evidence: unschedulable pod names the missing resource and the NotReady node', () => {
  const s = scenario('pending-unschedulable');
  const r = evidence(s.incident, s.responses);
  assert.ok(codes(r).includes('unschedulable'));
  assert.ok(codes(r).includes('insufficient_resources'));
  assert.ok(codes(r).includes('node_not_ready'));
  assert.equal(r.likely_category, 'scheduling');
});

test('evidence: PVC pending with a missing storage class is a storage problem', () => {
  const s = scenario('pvc-pending');
  const r = evidence(s.incident, s.responses);
  assert.equal(r.likely_category, 'storage');
  assert.ok(codes(r).includes('pvc_pending') && codes(r).includes('storageclass_missing'));
});

test('evidence: bad rollout finds the deadline, the new revision and the changed image; ignores other deployments', () => {
  const s = scenario('bad-rollout');
  const r = evidence(s.incident, s.responses);
  assert.ok(codes(r).includes('progress_deadline_exceeded'));
  const rollout = r.hints.find((h) => h.code === 'recent_rollout');
  assert.ok(rollout, 'recent_rollout missing');
  assert.match(rollout.detail, /revision 2/);
  assert.match(rollout.detail, /1\.0\.0.*1\.1\.0-faulty/);
  const rs = rowsOf(r, 'replicasets')[0].payload.replicasets;
  assert.deepEqual(rs.map((x) => x.revision), [2, 1]);
  assert.ok(codes(r).includes('multiple_workloads_unhealthy'));
  assert.ok(codes(r).includes('log_config_signal'));
  assert.equal(r.likely_category, 'deployment');   // strong hints come before the weak log signal
});

test('evidence: a request that fails becomes a collection_error row and the run is partial', () => {
  const s = scenario('oom-crashloop');
  const responses = { ...s.responses, 'prom:restarts': { statusCode: 0, error: { message: 'connect ETIMEDOUT' } } };
  const r = evidence(s.incident, responses);
  assert.equal(r.partial, true);
  assert.deepEqual(r.errors.map((e) => e.key), ['prom:restarts']);
  const row = rowsOf(r, 'collection_error')[0];
  assert.equal(row.source, 'prometheus');
  assert.match(row.payload.message, /ETIMEDOUT/);
  assert.equal(r.event_detail.partial, true);
});

test('evidence: nothing reachable still returns a hints row (likely_category unknown)', () => {
  const s = scenario('oom-crashloop');
  const r = evidence(s.incident, {}, { missing: { statusCode: 0, error: { message: 'getaddrinfo ENOTFOUND' } } });
  assert.equal(r.partial, true);
  assert.equal(r.likely_category, 'unknown');
  assert.equal(rowsOf(r, 'hints').length, 1);
  assert.equal(r.event_detail.error_count, r.errors.length);
});

test('evidence: oversized payloads are cut, long logs keep the newest lines', () => {
  const s = scenario('oom-crashloop');
  const big = Array.from({ length: 500 }, (_, i) => `line ${i} ` + 'x'.repeat(100)).join('\n');
  const r = evidence(s.incident, { ...s.responses, [`logs:chaos-app-7d9f8b6c5d-x2k9q`]: { statusCode: 200, body: big } });
  const logs = rowsOf(r, 'logs_current').find((x) => x.payload.available).payload;
  assert.equal(logs.truncated, true);
  assert.match(logs.text, /line 499 /);
  assert.ok(!/line 0 /.test(logs.text));
  assert.ok(logs.text.length <= 8000);
  assert.ok(r.rows.every((x) => JSON.stringify(x.payload).length <= 16000));
});

test('evidence: event_detail is small and ready to merge into the timeline event', () => {
  const s = scenario('oom-crashloop');
  const d = evidence(s.incident, s.responses).event_detail;
  assert.deepEqual(Object.keys(d).sort(), ['alert_type', 'error_count', 'hint_codes', 'likely_category', 'partial']);
  assert.equal(d.alert_type, 'OOMKilled');
});

// ---------------------------------------------------------------- redaction rules (through the evidence snippet)
test('redaction: common secret shapes are removed from log text; ordinary lines are untouched', () => {
  const s = scenario('oom-crashloop');
  const lines = [
    'password=hunter2', '"api_key": "sk-live-12345678"', 'db: postgres://app:s3cr3t@db:5432/x',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk', 'slack xoxb-1234567890-abcdefghij',
    'aws AKIAABCDEFGHIJKLMNOP', 'ghp_abcdefghijklmnopqrstuvwxyz0123', 'normal line: listening on :8080',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----',
  ].join('\n');
  const r = evidence(s.incident, { ...s.responses, [`logs:chaos-app-7d9f8b6c5d-x2k9q`]: { statusCode: 200, body: lines } });
  const text = rowsOf(r, 'logs_current').find((x) => x.payload.available).payload.text;
  for (const leak of ['hunter2', 'sk-live-12345678', 's3cr3t', 'eyJhbGciOiJIUzI1NiJ9', 'xoxb-1234567890', 'AKIAABCDEFGHIJKLMNOP', 'ghp_abcdefghij', 'MIIEabc']) {
    assert.ok(!text.includes(leak), 'leaked ' + leak);
  }
  assert.ok(text.includes('normal line: listening on :8080'));
});

// ---------------------------------------------------------------- notify
function slack(row) {
  const fn = new Function('$input', code('5-notify-blocks.js'));
  return fn({ item: { json: row } }).json;
}
const base = { id: 42, severity: 'warning', alert_type: 'OOMKilled', workload: 'deployment/chaos-app', namespace: 'workloads',
  cluster: 'kube-resolve', status: 'investigating', reopen_count: 0, started_at: '2026-10-26T10:00:00Z', summary: 's', slack_message_ts: null };

test('notify: shows evidence hints and keeps the AI line as a placeholder', () => {
  const s = scenario('oom-crashloop');
  const ev = evidence(s.incident, s.responses);
  const out = slack({ ...base, hints: { likely_category: ev.likely_category, hints: ev.hints }, evidence_count: 12 });
  const blocks = JSON.parse(out.blocks_json);
  const text = JSON.stringify(blocks);
  assert.match(text, /\*Evidence\* \(likely category: resource\)/);
  assert.match(text, /oom_killed/);
  assert.match(text, /AI analysis not run yet/);
  assert.equal(out.update, false);
});

test('notify: states are readable without hints; update flag follows the stored timestamp', () => {
  assert.match(slack({ ...base, hints: null, evidence_count: 0 }).blocks_json, /Investigating/);
  assert.match(slack({ ...base, status: 'new', hints: null, evidence_count: 0 }).blocks_json, /AI analysis not run yet/);
  assert.match(slack({ ...base, hints: { likely_category: 'unknown', hints: [] }, evidence_count: 5 }).blocks_json, /nothing conclusive/);
  const u = slack({ ...base, hints: null, evidence_count: 0, slack_message_ts: '1700000000.000100' });
  assert.equal(u.update, true);
  assert.equal(u.ts, '1700000000.000100');
});

test('notify: HTML-ish characters in hints are escaped and the section stays under Slack\'s limit', () => {
  const hints = Array.from({ length: 8 }, (_, i) => ({ code: 'c' + i, detail: '<b>' + 'y'.repeat(400) + '</b>' }));
  const out = slack({ ...base, hints: { likely_category: 'unknown', hints }, evidence_count: 8 });
  const section = JSON.parse(out.blocks_json).find((b) => b.text && /Evidence/.test(b.text.text));
  assert.ok(!section.text.text.includes('<b>'));
  assert.ok(section.text.text.length <= 3000);
  assert.match(section.text.text, /and 3 more/);
});
