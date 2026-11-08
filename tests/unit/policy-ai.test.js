// Phase 6: how 8-policy-decide.js uses the AI analysis. The AI can only make a decision safer, never freer.
//   node --test tests/unit/policy-ai.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', '8-policy-decide.js'), 'utf8');
const NOW = '2026-11-07T12:00:00Z';

const basePolicy = () => ({
  dry_run: { enabled: true },
  kill_switch: { enabled: false, reason: '' },
  allowed_workloads: [{ cluster: 'kube-resolve', namespace: 'workloads', workloads: ['deployment/chaos-app'] }],
  actions: {
    restart: { enabled: true, mode: 'auto', cooldown_minutes: 15, max_attempts: 2, blocked_categories: ['config', 'deployment', 'resource', 'storage', 'scheduling'] },
    scale: { enabled: true, mode: 'auto', cooldown_minutes: 15, max_attempts: 2, blocked_categories: [] },
  },
  alert_actions: { CrashLoopBackOff: 'restart', OOMKilled: 'none', DeploymentUnavailable: 'none' },
  ai: { enabled: true, mode: 'advisory', model: 'gemini-2.5-flash', min_confidence: 'medium', max_calls_per_minute: 4, max_calls_per_day: 50, max_evidence_chars: 24000 },
});
const out = (o) => Object.assign({ diagnosis: 'd', category: 'app_error', confidence: 'high', evidence_refs: ['ev_1'], proposed_action: 'restart', params: {}, reasoning_summary: 'r' }, o);
const analysis = (o, status = 'valid') => ({ id: 3, status, output: status === 'valid' ? out(o) : null, prompt_version: 'diagnose-v1', model: 'm', reason: null });
const baseIncident = () => ({
  incident_id: 7, cluster: 'kube-resolve', namespace: 'workloads', workload: 'deployment/chaos-app', alert_type: 'CrashLoopBackOff',
  status: 'analyzed', attempt_count: 0, now: NOW, hints: { likely_category: 'app_error', hints: [{ code: 'app_crash', detail: 'exit 1' }] },
  recent_actions: [], ai: analysis({}),
});
function decide(policyEdit, incEdit) {
  const policy = basePolicy(); if (policyEdit) policyEdit(policy);
  const inc = baseIncident(); if (incEdit) incEdit(inc);
  const $ = (name) => { if (name === 'Config') return { first: () => ({ json: { ok: true, data: { policy } } }) }; throw new Error(name); };
  const r = new Function('$input', '$', SRC)({ first: () => ({ json: inc }) }, $);
  assert.equal(r.length, 1);
  return r[0].json;
}
const codes = (r) => r.reasons.map((x) => x.code);

// ---------------------------------------------------------------- the AI is off, absent or unusable: Phase 5 behaviour exactly
test('no ai heading: the decision is the Phase 5 decision and the AI is "off"', () => {
  const r = decide((p) => { delete p.ai; });
  assert.equal(r.decision, 'auto_remediate'); assert.equal(r.source, 'alert_actions'); assert.deepEqual(r.reasons, []); assert.deepEqual(r.notes, []);
  assert.equal(r.ai.status, 'off'); assert.equal(r.ai.used, false);
});

test('ai.enabled false: an analysis in the database is ignored', () => {
  const r = decide((p) => { p.ai.enabled = false; }, (i) => { i.ai = analysis({ category: 'config' }); });
  assert.equal(r.decision, 'auto_remediate'); assert.equal(r.ai.status, 'off');
});

test('no analysis, unavailable, invalid and low confidence: shown as such, nothing changes', () => {
  for (const [ai, status] of [[null, 'not_run'], [analysis(null, 'unavailable'), 'unavailable'], [analysis(null, 'invalid'), 'invalid'],
    [analysis({ confidence: 'low', category: 'config', proposed_action: 'none' }), 'low_confidence']]) {
    const r = decide(null, (i) => { i.ai = ai; });
    assert.equal(r.decision, 'auto_remediate', status); assert.equal(r.ai.status, status); assert.equal(r.ai.used, false);
    assert.deepEqual(r.notes, []); assert.deepEqual(r.reasons, []);
  }
});

test('a low confidence analysis still reports what it said (for Slack and the eval)', () => {
  const r = decide(null, (i) => { i.ai = analysis({ confidence: 'low', category: 'config' }); });
  assert.equal(r.ai.category, 'config'); assert.equal(r.ai.confidence, 'low');
});

test('min_confidence high ignores a medium analysis; low accepts everything', () => {
  const i = (x) => { x.ai = analysis({ confidence: 'medium', category: 'config' }); };
  assert.equal(decide((p) => { p.ai.min_confidence = 'high'; }, i).ai.status, 'low_confidence');
  assert.equal(decide((p) => { p.ai.min_confidence = 'high'; }, i).decision, 'auto_remediate');
  assert.equal(decide((p) => { p.ai.min_confidence = 'low'; }, i).decision, 'notify_only');
});

test('the analysis may arrive as a JSON string (Postgres node)', () => {
  const r = decide(null, (i) => { i.ai = JSON.stringify(analysis({ category: 'resource' })); });
  assert.equal(r.decision, 'notify_only'); assert.ok(codes(r).includes('cause_not_fixable_by_action'));
  assert.equal(decide(null, (i) => { i.ai = '{not json'; }).ai.status, 'not_run');
});

// ---------------------------------------------------------------- agreement and the AI category as a brake
test('the AI agrees with the policy action: automatic stays automatic', () => {
  const r = decide();
  assert.equal(r.decision, 'auto_remediate'); assert.equal(r.ai.relation, 'agrees'); assert.equal(r.ai.used, true); assert.deepEqual(r.notes, []);
});

test('the AI category can block an action that the hints did not block', () => {
  for (const cat of ['config', 'deployment', 'resource', 'storage', 'scheduling']) {
    const r = decide(null, (i) => { i.ai = analysis({ category: cat, proposed_action: 'none' }); });
    assert.equal(r.decision, 'notify_only', cat); assert.equal(r.action, null);
    const reason = r.reasons.find((x) => x.code === 'cause_not_fixable_by_action');
    assert.ok(reason, cat); assert.match(reason.detail, /AI diagnosis points to/);
  }
});

test('an unknown AI category never blocks; neither does an app_error', () => {
  assert.equal(decide(null, (i) => { i.ai = analysis({ category: 'unknown', proposed_action: 'restart' }); }).decision, 'auto_remediate');
  assert.equal(decide(null, (i) => { i.ai = analysis({ category: 'app_error', proposed_action: 'restart' }); }).decision, 'auto_remediate');
});

test('the hints still block when the AI says app_error (the AI cannot unblock anything)', () => {
  const r = decide(null, (i) => { i.hints = { likely_category: 'resource', hints: [{ code: 'oom_killed', detail: 'x' }] }; i.ai = analysis({ category: 'app_error' }); });
  assert.equal(r.decision, 'notify_only'); assert.ok(codes(r).includes('cause_not_fixable_by_action'));
  assert.match(r.reasons[0].detail, /oom_killed/);
});

test('a blocked-category AI diagnosis of low confidence is ignored (it cannot block either)', () => {
  const r = decide(null, (i) => { i.ai = analysis({ category: 'config', confidence: 'low' }); });
  assert.equal(r.decision, 'auto_remediate');
});

// ---------------------------------------------------------------- disagreement lowers autonomy
test('the AI sees no safe action: automatic becomes approval, with a note', () => {
  const r = decide(null, (i) => { i.ai = analysis({ category: 'app_error', proposed_action: 'none' }); });
  assert.equal(r.decision, 'needs_approval'); assert.equal(r.action, 'restart'); assert.equal(r.ai.relation, 'says_none');
  assert.deepEqual(r.notes.map((n) => n.code), ['ai_disagrees']); assert.deepEqual(r.reasons, []);
  assert.match(r.notes[0].detail, /no safe action/);
});

test('the AI suggests another action: automatic becomes approval for the policy action', () => {
  const r = decide(null, (i) => { i.ai = analysis({ proposed_action: 'rollback' }); });
  assert.equal(r.decision, 'needs_approval'); assert.equal(r.action, 'restart'); assert.equal(r.ai.relation, 'differs');
  assert.match(r.notes[0].detail, /suggests rollback instead of restart/);
});

test('disagreement does not touch approval or notify_only modes, and never makes anything freer', () => {
  assert.equal(decide((p) => { p.actions.restart.mode = 'approval'; }, (i) => { i.ai = analysis({ proposed_action: 'none' }); }).decision, 'needs_approval');
  const n = decide((p) => { p.actions.restart.mode = 'notify_only'; }, (i) => { i.ai = analysis({ proposed_action: 'restart' }); });
  assert.equal(n.decision, 'notify_only'); assert.ok(codes(n).includes('mode_notify_only'));
});

test('an AI that agrees cannot turn an approval-mode action into an automatic one', () => {
  const r = decide((p) => { p.actions.restart.mode = 'approval'; });
  assert.equal(r.decision, 'needs_approval');
});

// ---------------------------------------------------------------- propose mode
test('advisory mode: the AI never proposes an action for an alert type that has none', () => {
  const r = decide(null, (i) => { i.alert_type = 'OOMKilled'; i.ai = analysis({ category: 'app_error', proposed_action: 'restart' }); });
  assert.equal(r.decision, 'notify_only'); assert.equal(r.action, null); assert.ok(codes(r).includes('no_action_for_alert_type'));
  assert.equal(r.source, 'alert_actions');
});

test('propose mode: the AI fills the gap, and its proposal always needs approval, even in auto mode', () => {
  const r = decide((p) => { p.ai.mode = 'propose'; }, (i) => { i.alert_type = 'OOMKilled'; i.ai = analysis({ category: 'app_error', proposed_action: 'restart' }); });
  assert.equal(r.decision, 'needs_approval'); assert.equal(r.action, 'restart'); assert.equal(r.proposed_action, 'restart'); assert.equal(r.source, 'ai');
  assert.deepEqual(r.notes.map((n) => n.code), ['ai_proposal_needs_approval']); assert.deepEqual(r.reasons, []);
  assert.deepEqual(r.params, {}, 'AI params are never used');
});

test('propose mode: every guard still applies to an AI proposal, and the refusal is recorded', () => {
  const base = (p) => { p.ai.mode = 'propose'; };
  const inc = (i) => { i.alert_type = 'OOMKilled'; i.ai = analysis({ category: 'app_error', proposed_action: 'restart' }); };
  let r = decide((p) => { base(p); p.kill_switch = { enabled: true, reason: 'freeze' }; }, inc);
  assert.equal(r.decision, 'notify_only'); assert.ok(codes(r).includes('kill_switch')); assert.ok(!codes(r).includes('ai_proposal_not_allowed'), 'the kill switch is not the AI\'s fault');
  r = decide((p) => { base(p); p.allowed_workloads = []; }, inc);
  assert.deepEqual(codes(r).sort(), ['ai_proposal_not_allowed', 'not_allowlisted']);
  r = decide((p) => { base(p); p.actions.restart.enabled = false; }, inc);
  assert.ok(codes(r).includes('action_disabled') && codes(r).includes('ai_proposal_not_allowed'));
  r = decide(base, (i) => { inc(i); i.workload = 'statefulset/db'; });
  assert.ok(codes(r).includes('not_a_deployment') && codes(r).includes('ai_proposal_not_allowed'));
  r = decide(base, (i) => { inc(i); i.recent_actions = [{ action_type: 'restart', status: 'succeeded', dry_run: false, requested_at: new Date(Date.parse(NOW) - 5 * 60000).toISOString() }]; });
  assert.ok(codes(r).includes('cooldown') && codes(r).includes('ai_proposal_not_allowed'));
  assert.equal(r.decision, 'notify_only');
});

test('propose mode: an action that is not configured (rollback) is refused as not allowed', () => {
  const r = decide((p) => { p.ai.mode = 'propose'; }, (i) => { i.alert_type = 'DeploymentUnavailable'; i.ai = analysis({ category: 'deployment', proposed_action: 'rollback' }); });
  assert.equal(r.decision, 'notify_only'); assert.equal(r.action, null);
  assert.deepEqual(codes(r).sort(), ['action_disabled', 'ai_proposal_not_allowed']);
});

test('propose mode: a blocked category stops the proposal too', () => {
  const r = decide((p) => { p.ai.mode = 'propose'; }, (i) => { i.alert_type = 'OOMKilled'; i.ai = analysis({ category: 'resource', proposed_action: 'restart' }); });
  assert.equal(r.decision, 'notify_only'); assert.ok(codes(r).includes('cause_not_fixable_by_action') && codes(r).includes('ai_proposal_not_allowed'));
});

test('propose mode: "none", low confidence and an invalid analysis propose nothing', () => {
  const set = (p) => { p.ai.mode = 'propose'; };
  for (const ai of [analysis({ proposed_action: 'none' }), analysis({ confidence: 'low' }), analysis(null, 'invalid'), analysis(null, 'unavailable')]) {
    const r = decide(set, (i) => { i.alert_type = 'OOMKilled'; i.ai = ai; });
    assert.equal(r.decision, 'notify_only'); assert.equal(r.action, null); assert.equal(r.source, 'alert_actions'); assert.deepEqual(codes(r), ['no_action_for_alert_type']);
  }
});

test('propose mode: the AI does not replace an action the policy file already maps', () => {
  const r = decide((p) => { p.ai.mode = 'propose'; }, (i) => { i.ai = analysis({ proposed_action: 'scale', params: { replicas: 5 } }); });
  assert.equal(r.proposed_action, 'restart'); assert.equal(r.source, 'alert_actions'); assert.equal(r.decision, 'needs_approval');
  assert.equal(r.action, 'restart'); assert.deepEqual(r.params, {});
});

test('propose mode: an action outside the four never becomes a candidate, whatever the analysis says', () => {
  const r = decide((p) => { p.ai.mode = 'propose'; }, (i) => { i.alert_type = 'OOMKilled'; i.ai = analysis({ proposed_action: 'delete_pvc' }); });
  assert.equal(r.decision, 'notify_only'); assert.equal(r.action, null); assert.equal(r.source, 'alert_actions');
});

// ---------------------------------------------------------------- the old outcomes are untouched
test('max attempts still escalates, with or without the AI', () => {
  for (const ai of [null, analysis({})]) {
    const r = decide(null, (i) => { i.attempt_count = 2; i.ai = ai; });
    assert.equal(r.decision, 'escalate'); assert.ok(codes(r).includes('max_attempts'));
  }
});

test('an AI proposal that hits max attempts is recorded as not allowed and escalates', () => {
  const r = decide((p) => { p.ai.mode = 'propose'; }, (i) => { i.alert_type = 'OOMKilled'; i.attempt_count = 2; i.ai = analysis({ category: 'app_error' }); });
  assert.equal(r.decision, 'escalate'); assert.ok(codes(r).includes('ai_proposal_not_allowed'));
});

test('dry_run and the decision shape are unchanged', () => {
  const r = decide();
  for (const k of ['incident_id', 'decision', 'proposed_action', 'action', 'params', 'dry_run', 'reasons', 'notes', 'source', 'ai']) assert.ok(k in r, k);
  assert.equal(r.dry_run, true);
});
