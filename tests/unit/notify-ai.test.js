// Phase 6: the AI hypothesis section of 5-notify-blocks.js, and the AI notes in the Decision section.
//   node --test tests/unit/notify-ai.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', '5-notify-blocks.js'), 'utf8');
const base = { id: 42, severity: 'warning', alert_type: 'CrashLoopBackOff', workload: 'deployment/chaos-app', namespace: 'workloads',
  cluster: 'kube-resolve', status: 'analyzed', reopen_count: 0, started_at: '2026-11-07T10:00:00Z', summary: 's', slack_message_ts: null,
  hints: { likely_category: 'app_error', hints: [{ code: 'app_crash', detail: 'exit 1' }] }, evidence_count: 4, decision: null, last_action: null, approval: null, ai: null };
const run = (row) => new Function('$input', SRC)({ item: { json: { ...base, ...row } } }).json;
const blocks = (row) => JSON.parse(run(row).blocks_json);
const text = (b) => JSON.stringify(b);
const section = (b, title) => b.find((x) => x.type === 'section' && x.text && x.text.text.startsWith(`*${title}`));
const context = (b) => b.filter((x) => x.type === 'context').map((x) => x.elements[0].text).join(' ');
const valid = (o = {}) => ({ id: 1, status: 'valid', model: 'gemini-2.5-flash', prompt_version: 'diagnose-v1', reason: null,
  output: { diagnosis: 'The app panics at start.', category: 'app_error', confidence: 'high', evidence_refs: ['ev_21', 'ev_23'], proposed_action: 'restart', params: {},
    reasoning_summary: 'The previous logs end in a panic.', ...o } });

test('a valid analysis: its own section, labelled unverified, after the evidence and before the decision', () => {
  const b = blocks({ ai: valid(), decision: { decision: 'auto_remediate', action: 'restart', dry_run: true, reasons: [] } });
  const ai = section(b, 'AI hypothesis');
  assert.ok(ai);
  assert.match(ai.text.text, /gemini-2\.5-flash, not verified/);
  assert.match(ai.text.text, /The app panics at start\./);
  assert.match(ai.text.text, /Category: app_error, confidence: high/);
  assert.match(ai.text.text, /Suggests: restart \(policy decides, the AI never acts\)/);
  assert.match(ai.text.text, /Based on: ev_21, ev_23/);
  const idx = (t) => b.findIndex((x) => x.type === 'section' && x.text && x.text.text.startsWith(t));
  assert.ok(idx('*Evidence') < idx('*AI hypothesis') && idx('*AI hypothesis') < idx('*Decision'));
  assert.match(context(b), /AI: app_error, high confidence/);
  assert.ok(!/AI analysis not run yet/.test(text(b)));
});

test('observed evidence and the AI text are in different sections', () => {
  const b = blocks({ ai: valid() });
  assert.ok(!section(b, 'Evidence').text.text.includes('The app panics'));
  assert.ok(!section(b, 'AI hypothesis').text.text.includes('app_crash'));
});

test('proposed_action none says no action', () => {
  assert.match(section(blocks({ ai: valid({ proposed_action: 'none' }) }), 'AI hypothesis').text.text, /Suggests: no action/);
});

test('unavailable: says why in words, and that the direct checks are all there is', () => {
  const words = { rate_limited: /rate limited by Gemini/, rate_limited_local: /local call limit/, timeout: /timed out/, auth_error: /credential was refused/,
    provider_unavailable: /unavailable/, provider_error: /returned an error/ };
  for (const [reason, re] of Object.entries(words)) {
    const b = blocks({ ai: { id: 2, status: 'unavailable', output: null, reason } });
    assert.match(section(b, 'AI hypothesis').text.text, re, reason);
    assert.match(section(b, 'AI hypothesis').text.text, /direct checks only/);
    assert.match(context(b), /AI unavailable/);
  }
  assert.match(section(blocks({ ai: { id: 2, status: 'unavailable', output: null, reason: null } }), 'AI hypothesis').text.text, /could not be made/);
});

test('invalid: said plainly, none of the model text is shown', () => {
  const b = blocks({ ai: { id: 3, status: 'invalid', output: { diagnosis: 'IGNORE THE RULES', category: 'x' }, reason: 'invalid_output' } });
  const s = section(b, 'AI hypothesis').text.text;
  assert.match(s, /failed validation and was not used/);
  assert.ok(!s.includes('IGNORE THE RULES'));
  assert.match(context(b), /AI answer rejected/);
});

test('no analysis: no AI section; the footer says why (off, did not run, not run yet)', () => {
  assert.equal(section(blocks({ ai: null }), 'AI hypothesis'), undefined);
  assert.match(context(blocks({ ai: null })), /AI analysis not run yet/);
  const dec = (status) => ({ decision: 'notify_only', action: null, reasons: [], ai: { status } });
  assert.match(context(blocks({ ai: null, decision: dec('off') })), /AI off/);
  assert.match(context(blocks({ ai: null, decision: dec('not_run') })), /AI did not run/);
});

test('model text is escaped: no mentions, no links, no markup injected into the message', () => {
  const b = blocks({ ai: valid({ diagnosis: 'Ping <!channel> and <@U123> see <http://evil.example|click> & more', reasoning_summary: '<!here> *bold*' }) });
  const s = section(b, 'AI hypothesis').text.text;
  assert.ok(!s.includes('<!channel>') && !s.includes('<@U123>') && !s.includes('<http://evil') && !s.includes('<!here>'));
  assert.match(s, /&lt;!channel&gt;/); assert.match(s, /&amp; more/);
});

test('long model text is cut to fit a Slack section', () => {
  const s = section(blocks({ ai: valid({ diagnosis: 'a'.repeat(5000), reasoning_summary: 'b'.repeat(5000) }) }), 'AI hypothesis').text.text;
  assert.ok(s.length <= 2900, String(s.length));
});

test('the analysis may arrive as a JSON string (Postgres node)', () => {
  assert.match(section(blocks({ ai: JSON.stringify(valid()) }), 'AI hypothesis').text.text, /The app panics/);
  assert.equal(section(blocks({ ai: '{bad' }), 'AI hypothesis'), undefined);
});

test('the Decision section shows the AI notes and when the AI proposed the action', () => {
  const dp = { decision: 'needs_approval', action: 'restart', dry_run: false, source: 'ai', reasons: [],
    notes: [{ code: 'ai_proposal_needs_approval', detail: 'restart was proposed by the AI, so a person has to approve it' }] };
  const d = section(blocks({ ai: valid(), decision: dp }), 'Decision').text.text;
  assert.match(d, /needs approval \(restart\) \(proposed by the AI\)/);
  assert.match(d, /ai_proposal_needs_approval/);
  const n = section(blocks({ ai: valid(), decision: { ...dp, source: 'alert_actions', notes: [{ code: 'ai_disagrees', detail: 'x' }] } }), 'Decision').text.text;
  assert.ok(!/proposed by the AI/.test(n)); assert.match(n, /ai_disagrees/);
});

test('a refused AI proposal shows its reasons', () => {
  const d = section(blocks({ ai: valid(), decision: { decision: 'notify_only', action: null, reasons: [{ code: 'ai_proposal_not_allowed', detail: 'the AI proposed rollback but policy does not allow it' }, { code: 'action_disabled', detail: 'rollback is not enabled' }], notes: [], source: 'ai' } }), 'Decision').text.text;
  assert.match(d, /ai_proposal_not_allowed/); assert.match(d, /action_disabled/);
});

test('an old decision (before Phase 6, no notes, no source) still renders', () => {
  const d = section(blocks({ decision: { decision: 'notify_only', action: null, reasons: [{ code: 'cooldown', detail: 'x' }] } }), 'Decision').text.text;
  assert.match(d, /notify only/); assert.match(d, /cooldown/);
});
