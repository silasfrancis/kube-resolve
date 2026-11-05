// Phase 5: the Code nodes that deal with Slack requests: signature check (13, 14), button click (15), /investigate (16).
// Runs them with fake n8n globals. The HMAC node of workflow 14 is replaced by node:crypto here, which computes the same value.
//   node --test tests/unit/slack.test.js
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const code = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', f), 'utf8');
const PREPARE = code('13-slack-verify-prepare.js');
const COMPARE = code('14-slack-verify-compare.js');
const CLICK = code('15-slack-approval-parse.js');
const COMMAND = code('16-investigate-parse.js');

const SECRET = '8f742231b10e8888abcdef1234567890';
const NOW = '2026-11-03T12:00:00Z';
const sec = (iso) => String(Math.floor(Date.parse(iso) / 1000));
const sign = (secret, ts, body) => 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex');

const nodes = (map) => (name) => {
  if (!(name in map)) throw new Error('no node ' + name);
  return { first: () => ({ json: map[name] }) };
};
const runAll = (src, map, input) => new Function('$input', '$', src)(input ? { first: () => ({ json: input }) } : undefined, nodes(map));

// the whole of workflow 14 in one helper: Prepare -> HMAC -> Compare
function verify({ body, timestamp, signature, secret = SECRET, now = NOW }) {
  const trig = { raw_body: body, timestamp, signature, now };
  const prep = runAll(PREPARE, { 'Execute Workflow Trigger': trig, 'Secret to text': { data: secret } })[0].json;
  const computed = crypto.createHmac('sha256', prep.secret).update(prep.base).digest('hex');
  const out = runAll(COMPARE, { Prepare: prep }, { computed });
  assert.equal(out.length, 1);
  return out[0].json;
}

const BODY = 'payload=%7B%22type%22%3A%22block_actions%22%7D';
const TS = sec(NOW);

test('verify: a request signed with the secret passes', () => {
  const r = verify({ body: BODY, timestamp: TS, signature: sign(SECRET, TS, BODY) });
  assert.deepEqual(r, { ok: true, data: null, error: null });
});

test('verify: a secret file with a trailing newline still works', () => {
  assert.equal(verify({ body: BODY, timestamp: TS, signature: sign(SECRET, TS, BODY), secret: SECRET + '\n' }).ok, true);
});

test('verify: a tampered body fails', () => {
  const r = verify({ body: BODY + 'x', timestamp: TS, signature: sign(SECRET, TS, BODY) });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'bad_signature');
});

test('verify: a signature made with another secret fails', () => {
  assert.equal(verify({ body: BODY, timestamp: TS, signature: sign('another-secret', TS, BODY) }).error, 'bad_signature');
});

test('verify: a replayed request (timestamp older than 5 minutes) is refused even with a correct signature', () => {
  const old = sec('2026-11-03T11:54:00Z');
  const r = verify({ body: BODY, timestamp: old, signature: sign(SECRET, old, BODY) });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'stale_timestamp');
});

test('verify: 4 minutes old is fine, a timestamp from the future is not', () => {
  const ok = sec('2026-11-03T11:56:00Z');
  assert.equal(verify({ body: BODY, timestamp: ok, signature: sign(SECRET, ok, BODY) }).ok, true);
  const future = sec('2026-11-03T12:10:00Z');
  assert.equal(verify({ body: BODY, timestamp: future, signature: sign(SECRET, future, BODY) }).error, 'stale_timestamp');
});

test('verify: a new timestamp with an old signature fails (the timestamp is part of what is signed)', () => {
  const old = sec('2026-11-03T11:59:00Z');
  assert.equal(verify({ body: BODY, timestamp: TS, signature: sign(SECRET, old, BODY) }).error, 'bad_signature');
});

test('verify: missing or malformed pieces are refused with a reason', () => {
  const good = sign(SECRET, TS, BODY);
  assert.equal(verify({ body: '', timestamp: TS, signature: good }).error, 'empty_body');
  assert.equal(verify({ body: BODY, timestamp: undefined, signature: good }).error, 'bad_timestamp');
  assert.equal(verify({ body: BODY, timestamp: 'abc', signature: good }).error, 'bad_timestamp');
  assert.equal(verify({ body: BODY, timestamp: TS, signature: undefined }).error, 'bad_signature_format');
  assert.equal(verify({ body: BODY, timestamp: TS, signature: 'v0=abc' }).error, 'bad_signature_format');
  assert.equal(verify({ body: BODY, timestamp: TS, signature: good.toUpperCase() }).error, 'bad_signature_format');
  assert.equal(verify({ body: BODY, timestamp: TS, signature: good.replace('v0=', 'v1=') }).error, 'bad_signature_format');
});

test('verify: an empty or placeholder secret never verifies anything, even a request signed with that placeholder', () => {
  const placeholder = 'REPLACE_ME_with_the_slack_signing_secret';
  assert.equal(verify({ body: BODY, timestamp: TS, signature: sign(placeholder, TS, BODY), secret: placeholder }).error, 'secret_not_configured');
  assert.equal(verify({ body: BODY, timestamp: TS, signature: sign('', TS, BODY), secret: '' }).error, 'secret_not_configured');
  assert.equal(verify({ body: BODY, timestamp: TS, signature: sign('x', TS, BODY), secret: '\n' }).error, 'secret_not_configured');
});

test('verify: the secret is not exposed when the check fails before the HMAC (placeholders are passed on instead)', () => {
  const prep = runAll(PREPARE, { 'Execute Workflow Trigger': { raw_body: '', timestamp: TS, signature: 'x', now: NOW }, 'Secret to text': { data: SECRET } })[0].json;
  assert.equal(prep.ok, false);
  assert.equal(prep.secret, 'x');
  assert.equal(prep.base, 'x');
});

test('verify: a computed value that is not 64 hex characters never matches', () => {
  const prep = runAll(PREPARE, { 'Execute Workflow Trigger': { raw_body: BODY, timestamp: TS, signature: sign(SECRET, TS, BODY), now: NOW }, 'Secret to text': { data: SECRET } })[0].json;
  assert.equal(runAll(COMPARE, { Prepare: prep }, { computed: '' })[0].json.ok, false);
  assert.equal(runAll(COMPARE, { Prepare: prep }, {})[0].json.ok, false);
});

// ---------------------------------------------------------------------------------------------------------------------
const enc = (o) => 'payload=' + encodeURIComponent(JSON.stringify(o));
const click = (o) => runAll(CLICK, { 'Raw body to text': { data: typeof o === 'string' ? o : enc(o) } })[0].json;
const payload = (over = {}) => ({
  type: 'block_actions', user: { id: 'U024BE7LH', username: 'francis' },
  channel: { id: 'C0123456789' }, message: { ts: '1730000000.000100' },
  response_url: 'https://hooks.slack.com/actions/T1/2/abc',
  actions: [{ action_id: 'kr_approve', value: '7:42' }], ...over,
});

test('click: Approve is parsed with the approval id, the incident id and who clicked', () => {
  const r = click(payload());
  assert.equal(r.ok, true);
  assert.equal(r.decision, 'approve');
  assert.equal(r.approval_id, 7);
  assert.equal(r.incident_id, 42);
  assert.equal(r.user_id, 'U024BE7LH');
  assert.equal(r.channel_id, 'C0123456789');
  assert.equal(r.message_ts, '1730000000.000100');
  assert.equal(r.response_url, 'https://hooks.slack.com/actions/T1/2/abc');
});

test('click: Reject is parsed too, and the channel falls back to the container', () => {
  const r = click(payload({ actions: [{ action_id: 'kr_reject', value: '9:3' }], channel: undefined, container: { channel_id: 'C9', message_ts: '1.2' }, message: undefined }));
  assert.equal(r.decision, 'reject');
  assert.equal(r.channel_id, 'C9');
  assert.equal(r.message_ts, '1.2');
});

test('click: anything that is not one of our two buttons is refused with a reason', () => {
  assert.equal(click('').error, 'no_payload');
  assert.equal(click('payload=%7Bnot-json').error, 'bad_json');
  assert.equal(click(payload({ type: 'view_submission' })).error, 'not_block_actions');
  assert.equal(click(payload({ actions: [] })).error, 'no_action');
  assert.equal(click(payload({ actions: [{ action_id: 'kr_approve', value: '1:1' }, { action_id: 'kr_reject', value: '1:1' }] })).error, 'no_action');
  assert.equal(click(payload({ actions: [{ action_id: 'delete_everything', value: '1:1' }] })).error, 'unknown_action');
});

test('click: the button value must be two plain numbers', () => {
  for (const value of ['7', '7:', ':42', '7:42:1', 'a:b', '7:42; DROP TABLE approvals', '-1:2', '1234567890123:1', '']) {
    assert.equal(click(payload({ actions: [{ action_id: 'kr_approve', value }] })).error, 'bad_value', value);
  }
});

test('click: the user must look like a Slack member id', () => {
  assert.equal(click(payload({ user: { id: 'bob' } })).error, 'bad_user');
  assert.equal(click(payload({ user: {} })).error, 'bad_user');
  assert.equal(click(payload({ user: undefined })).error, 'bad_user');
});

test('click: a response_url that is not hooks.slack.com is dropped (nothing is ever posted to it)', () => {
  assert.equal(click(payload({ response_url: 'http://169.254.169.254/latest/meta-data' })).response_url, null);
  assert.equal(click(payload({ response_url: 'https://evil.example/hooks.slack.com/' })).response_url, null);
  assert.equal(click(payload({ response_url: undefined })).response_url, null);
});

test('click: + in a form body is a space and a broken % escape does not crash', () => {
  const r = click('payload=' + encodeURIComponent(JSON.stringify(payload({ user: { id: 'U024BE7LH', username: 'a b' } }))).replace(/%20/g, '+'));
  assert.equal(r.ok, true);
  assert.equal(r.user_name, 'a b');
  assert.equal(click('payload=%E0%A4%A').ok, false);
});

// ---------------------------------------------------------------------------------------------------------------------
const slash = (fields, now = NOW) => runAll(COMMAND, {
  'Raw body to text': { data: Object.entries({ command: '/investigate', user_id: 'U024BE7LH', user_name: 'francis', channel_id: 'C0123456789',
    response_url: 'https://hooks.slack.com/commands/T1/2/abc', ...fields }).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&') },
  'Execute Workflow Trigger': { now },
})[0].json;

test('investigate: namespace/deployment becomes the record 01 ingest builds', () => {
  const r = slash({ text: 'workloads/chaos-app' });
  assert.equal(r.ok, true);
  assert.equal(r.fingerprint_input, 'kube-resolve|workloads|deployment/chaos-app|DeploymentUnavailable');
  assert.equal(r.status, 'firing');
  assert.equal(r.cluster, 'kube-resolve');
  assert.equal(r.namespace, 'workloads');
  assert.equal(r.workload, 'deployment/chaos-app');
  assert.equal(r.alert_type, 'DeploymentUnavailable');
  assert.equal(r.severity, 'info');
  assert.equal(r.source, 'slack');
  assert.deepEqual(r.pods, []);
  assert.equal(r.workload_resolved, true);
  assert.equal(r.reopen_window_minutes, 30);
  assert.equal(r.starts_at, '2026-11-03T12:00:00.000Z');
  assert.match(r.summary, /francis \(U024BE7LH\)/);
  assert.equal(r.slack.user_id, 'U024BE7LH');
  assert.equal(r.slack.response_url, 'https://hooks.slack.com/commands/T1/2/abc');
});

test('investigate: the record has the keys ingest-firing.sql reads', () => {
  const r = slash({ text: 'workloads/chaos-app' });
  for (const k of ['severity', 'source', 'cluster', 'namespace', 'workload', 'alert_type', 'group_key', 'starts_at', 'summary', 'pods', 'labels', 'workload_resolved', 'reopen_window_minutes']) {
    assert.ok(k in r, k);
  }
});

test('investigate: an alert type can be named, extra spaces are fine', () => {
  const r = slash({ text: '  workloads/chaos-app   CrashLoopBackOff ' });
  assert.equal(r.ok, true);
  assert.equal(r.alert_type, 'CrashLoopBackOff');
  assert.equal(r.fingerprint_input, 'kube-resolve|workloads|deployment/chaos-app|CrashLoopBackOff');
});

test('investigate: bad input gets a usage message, not a record', () => {
  for (const text of ['', 'workloads', 'workloads/', '/chaos-app', 'Workloads/chaos-app', 'workloads/chaos_app', 'a/b/c', 'workloads/deployment/chaos-app',
    '../etc/passwd', 'workloads/chaos-app NoSuchType', 'workloads/chaos-app PVCPending', 'workloads/chaos-app DeploymentUnavailable extra',
    'workloads/-bad', 'workloads/' + 'x'.repeat(64), '$(rm -rf)/x', "w'; DROP TABLE incidents;--/x"]) {
    const r = slash({ text });
    assert.equal(r.ok, false, text);
    assert.match(r.usage, /\/investigate/, text);
    assert.equal(r.fingerprint_input, undefined, text);
  }
});

test('investigate: a missing or odd user id is refused, and a foreign response_url is dropped', () => {
  assert.equal(slash({ text: 'workloads/chaos-app', user_id: 'bob' }).ok, false);
  assert.equal(slash({ text: 'workloads/chaos-app', user_id: '' }).ok, false);
  assert.equal(slash({ text: 'nope', response_url: 'https://evil.example/x' }).slack.response_url, null);
});
