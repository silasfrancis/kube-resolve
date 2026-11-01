// Phase 4: the Decision and Action sections of 5-notify-blocks.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', '5-notify-blocks.js'), 'utf8');
const base = { id: 42, severity: 'warning', alert_type: 'CrashLoopBackOff', workload: 'deployment/chaos-app', namespace: 'workloads',
  cluster: 'kube-resolve', status: 'analyzed', reopen_count: 0, started_at: '2026-10-30T10:00:00Z', summary: 's', slack_message_ts: null,
  hints: null, evidence_count: 0, decision: null, last_action: null };
const render = (row) => JSON.parse(new Function('$input', SRC)({ item: { json: { ...base, ...row } } }).json.blocks_json);
const text = (blocks) => JSON.stringify(blocks);

test('no decision, no action: neither section is shown', () => {
  assert.doesNotMatch(text(render({})), /\*Decision\*|\*Action\*/);
});

test('automatic action allowed: shows the action and that it is a dry run', () => {
  const t = text(render({ decision: { decision: 'auto_remediate', action: 'restart', dry_run: true, reasons: [] } }));
  assert.match(t, /\*Decision\*\\nautomatic action allowed \(restart, dry run\)/);
});

test('notify only: every reason is listed (at most three) with its code', () => {
  const reasons = [{ code: 'kill_switch', detail: 'demo freeze' }, { code: 'not_allowlisted', detail: 'x' },
    { code: 'cooldown', detail: 'y' }, { code: 'max_attempts', detail: 'z' }];
  const t = text(render({ decision: { decision: 'notify_only', action: null, reasons } }));
  assert.match(t, /notify only/);
  assert.match(t, /kill_switch/);
  assert.match(t, /demo freeze/);
  assert.match(t, /cooldown/);
  assert.doesNotMatch(t, /max_attempts/);
});

test('needs approval and escalated are worded for people', () => {
  assert.match(text(render({ decision: { decision: 'needs_approval', action: 'restart', reasons: [] } })), /needs approval \(restart\)/);
  assert.match(text(render({ decision: { decision: 'escalate', action: null, reasons: [{ code: 'max_attempts', detail: '2 attempts' }] } })), /escalated to a human/);
});

test('action section: status, skip reason, dry run', () => {
  assert.match(text(render({ last_action: { action_type: 'restart', status: 'succeeded', dry_run: false } })), /\*Action\*\\nrestart succeeded/);
  assert.match(text(render({ last_action: { action_type: 'restart', status: 'skipped', skipped_reason: 'cooldown', dry_run: false } })), /restart skipped: cooldown/);
  assert.match(text(render({ last_action: { action_type: 'restart', status: 'succeeded', dry_run: true } })), /dry run, nothing was changed/);
});

test('decision and action can arrive as JSON strings and are escaped', () => {
  const t = text(render({ decision: JSON.stringify({ decision: 'notify_only', reasons: [{ code: 'x', detail: '<b>bold</b>' }] }),
    last_action: JSON.stringify({ action_type: 'restart', status: 'failed' }) }));
  assert.doesNotMatch(t, /<b>/);
  assert.match(t, /&lt;b&gt;/);
  assert.match(t, /restart failed/);
});

test('sections come after the evidence and before the footer', () => {
  const blocks = render({ hints: { likely_category: 'app_error', hints: [{ code: 'app_crash', detail: 'exit 1' }] }, evidence_count: 3,
    decision: { decision: 'auto_remediate', action: 'restart', reasons: [] }, last_action: { action_type: 'restart', status: 'succeeded' } });
  const order = blocks.map((b) => (b.text && b.text.text.match(/^\*(\w+)\*/) || [])[1] || b.type);
  assert.deepEqual(order.filter((x) => ['Evidence', 'Decision', 'Action', 'context'].includes(x)), ['Evidence', 'Decision', 'Action', 'context']);
});
