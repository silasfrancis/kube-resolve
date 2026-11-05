// Phase 5: the Approval section of 5-notify-blocks.js (buttons while pending, who decided afterwards).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', '5-notify-blocks.js'), 'utf8');
const base = { id: 42, severity: 'warning', alert_type: 'CrashLoopBackOff', workload: 'deployment/chaos-app', namespace: 'workloads',
  cluster: 'kube-resolve', status: 'awaiting_approval', reopen_count: 0, started_at: '2026-10-30T10:00:00Z', summary: 's', slack_message_ts: null,
  hints: null, evidence_count: 0, decision: { decision: 'needs_approval', action: 'restart', dry_run: false, reasons: [] }, last_action: null,
  approval: { id: 7, status: 'pending', action_type: 'restart', expires_at: '2026-11-04T10:30:00Z', decided_by: null, decided_at: null } };
const run = (row) => new Function('$input', SRC)({ item: { json: { ...base, ...row } } }).json;
const blocks = (row) => JSON.parse(run(row).blocks_json);
const text = (b) => JSON.stringify(b);
const buttons = (b) => b.filter((x) => x.type === 'actions').flatMap((x) => x.elements);

test('pending approval: Approve and Reject buttons carry the approval id and the incident id', () => {
  const b = blocks();
  const btn = buttons(b);
  assert.deepEqual(btn.map((x) => x.action_id), ['kr_approve', 'kr_reject']);
  assert.deepEqual(btn.map((x) => x.value), ['7:42', '7:42']);
  assert.match(text(b), /\*Approval needed\*/);
  assert.match(text(b), /Expires 2026-11-04 10:30 UTC/);
  assert.match(run().text, /approval needed for restart/);
});

test('pending approval: Approve asks for confirmation, Reject does not', () => {
  const [approve, reject] = buttons(blocks());
  assert.ok(approve.confirm);
  assert.equal(reject.confirm, undefined);
});

test('pending approval in dry-run mode says nothing will change', () => {
  assert.match(text(blocks({ decision: { decision: 'needs_approval', action: 'restart', dry_run: true, reasons: [] } })), /dry run: nothing will be changed/);
});

test('approved: no buttons, shows who decided as a Slack mention', () => {
  const b = blocks({ approval: { id: 7, status: 'approved', action_type: 'restart', decided_by: 'U024BE7LH', decided_at: '2026-11-04T10:05:00Z', expires_at: '2026-11-04T10:30:00Z' } });
  assert.equal(buttons(b).length, 0);
  assert.match(text(b), /Approved by <@U024BE7LH> at 2026-11-04 10:05 UTC/);
});

test('rejected and expired are worded, with no buttons', () => {
  const rej = blocks({ status: 'analyzed', approval: { id: 7, status: 'rejected', action_type: 'restart', decided_by: 'U024BE7LH', decided_at: '2026-11-04T10:05:00Z' } });
  assert.equal(buttons(rej).length, 0);
  assert.match(text(rej), /Rejected by <@U024BE7LH>.*Nothing was changed/);
  const exp = blocks({ status: 'escalated', approval: { id: 7, status: 'expired', action_type: 'restart', expires_at: '2026-11-04T10:30:00Z' } });
  assert.equal(buttons(exp).length, 0);
  assert.match(text(exp), /Expired at 2026-11-04 10:30 UTC without a decision/);
});

test('a pending approval on an incident that moved on shows no buttons (a click would be refused anyway)', () => {
  for (const status of ['resolved', 'escalated', 'analyzed']) assert.equal(buttons(blocks({ status })).length, 0, status);
});

test('needs_approval but nothing was requested: the message says so', () => {
  const b = blocks({ status: 'analyzed', approval: null });
  assert.equal(buttons(b).length, 0);
  assert.match(text(b), /Could not be requested/);
});

test('no approval and no needs_approval decision: no Approval section at all', () => {
  const b = blocks({ approval: null, decision: { decision: 'notify_only', action: null, reasons: [] }, status: 'analyzed' });
  assert.doesNotMatch(text(b), /\*Approval/);
});

test('an approval that arrives as a JSON string works, and a user id that is not a Slack id is escaped', () => {
  const b = blocks({ approval: JSON.stringify({ id: 7, status: 'approved', action_type: 'restart', decided_by: '<script>', decided_at: '2026-11-04T10:05:00Z' }) });
  assert.match(text(b), /&lt;script&gt;/);
  assert.doesNotMatch(text(b), /<script>/);
});

test('the message stays valid for Slack: at most 50 blocks, button values short', () => {
  const b = blocks();
  assert.ok(b.length <= 50);
  for (const x of buttons(b)) assert.ok(x.value.length <= 2000);
});
