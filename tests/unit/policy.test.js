// Phase 4: runs workflows/code/8-policy-decide.js with fake n8n globals. No n8n, no cluster, no database.
//   node --test tests/unit/policy.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'workflows', 'code', '8-policy-decide.js'), 'utf8');
const NOW = '2026-10-30T12:00:00Z';
const minsAgo = (m) => new Date(Date.parse(NOW) - m * 60000).toISOString();

const basePolicy = () => ({
  dry_run: { enabled: true },
  kill_switch: { enabled: false, reason: '' },
  allowed_workloads: [{ cluster: 'kube-resolve', namespace: 'workloads', workloads: ['deployment/chaos-app'] }],
  actions: { restart: { enabled: true, mode: 'auto', cooldown_minutes: 15, max_attempts: 2,
    blocked_categories: ['config', 'deployment', 'resource', 'storage', 'scheduling'] } },
  alert_actions: { CrashLoopBackOff: 'restart', ImagePullBackOff: 'none', OOMKilled: 'none' },
});
const baseIncident = () => ({
  incident_id: 7, cluster: 'kube-resolve', namespace: 'workloads', workload: 'deployment/chaos-app',
  alert_type: 'CrashLoopBackOff', status: 'analyzed', attempt_count: 0, now: NOW,
  hints: { likely_category: 'app_error', hints: [{ code: 'app_crash', detail: 'exit 1' }] }, recent_actions: [],
});

function decide(policyEdit, incEdit) {
  const policy = basePolicy(); if (policyEdit) policyEdit(policy);
  const inc = baseIncident(); if (incEdit) incEdit(inc);
  const $ = (name) => { if (name === 'Config') return { first: () => ({ json: { ok: true, data: { policy } } }) }; throw new Error(name); };
  const out = new Function('$input', '$', SRC)({ first: () => ({ json: inc }) }, $);
  assert.equal(out.length, 1);
  return out[0].json;
}
const codes = (r) => r.reasons.map((x) => x.code);

test('allowlisted crash loop with an app-level cause: automatic restart (dry run by default)', () => {
  const r = decide();
  assert.equal(r.decision, 'auto_remediate');
  assert.equal(r.action, 'restart');
  assert.equal(r.proposed_action, 'restart');
  assert.deepEqual(r.reasons, []);
  assert.equal(r.dry_run, true);
  assert.equal(r.incident_id, 7);
});

test('an unknown cause (no evidence) is still allowed; the allowlist and cooldown protect the cluster', () => {
  assert.equal(decide(null, (i) => { i.hints = null; }).decision, 'auto_remediate');
  assert.equal(decide(null, (i) => { i.hints = JSON.stringify({ likely_category: 'unknown', hints: [] }); }).decision, 'auto_remediate');
});

test('dry_run follows the policy', () => {
  assert.equal(decide((p) => { p.dry_run.enabled = false; }).dry_run, false);
});

test('kill switch: notify only, with its reason', () => {
  const r = decide((p) => { p.kill_switch = { enabled: true, reason: 'demo freeze' }; });
  assert.equal(r.decision, 'notify_only');
  assert.equal(r.action, null);
  assert.ok(codes(r).includes('kill_switch'));
  assert.match(r.reasons.find((x) => x.code === 'kill_switch').detail, /demo freeze/);
});

test('not in the allowlist: notify only', () => {
  const r = decide(null, (i) => { i.namespace = 'payments'; });
  assert.equal(r.decision, 'notify_only');
  assert.ok(codes(r).includes('not_allowlisted'));
  assert.ok(codes(decide(null, (i) => { i.cluster = 'other'; })).includes('not_allowlisted'));
  assert.ok(codes(decide(null, (i) => { i.workload = 'deployment/other'; })).includes('not_allowlisted'));
});

test('only Deployments: a StatefulSet is refused even if somebody put it in the allowlist', () => {
  const r = decide((p) => { p.allowed_workloads[0].workloads.push('statefulset/db'); },
    (i) => { i.workload = 'statefulset/db'; });
  assert.equal(r.decision, 'notify_only');
  assert.ok(codes(r).includes('not_a_deployment'));
});

test('a diagnosis that a restart cannot fix blocks the restart', () => {
  for (const cat of ['config', 'deployment', 'resource', 'storage', 'scheduling']) {
    const r = decide(null, (i) => { i.hints = { likely_category: cat, hints: [{ code: 'oom_killed', detail: 'container app was OOMKilled' }] }; });
    assert.equal(r.decision, 'notify_only', cat);
    assert.ok(codes(r).includes('cause_not_fixable_by_action'), cat);
  }
  const r = decide(null, (i) => { i.hints = { likely_category: 'resource', hints: [{ code: 'oom_killed', detail: 'container app was OOMKilled' }] }; });
  assert.match(r.reasons[0].detail, /oom_killed/);
});

test('cooldown: a real restart inside the window blocks, an old one, a dry run or a skipped one does not', () => {
  const ago = (m, extra) => ({ action_type: 'restart', status: 'succeeded', dry_run: false, requested_at: minsAgo(m), ...extra });
  assert.ok(codes(decide(null, (i) => { i.recent_actions = [ago(5)]; })).includes('cooldown'));
  assert.ok(codes(decide(null, (i) => { i.recent_actions = [ago(5, { status: 'failed' })]; })).includes('cooldown'));
  assert.ok(codes(decide(null, (i) => { i.recent_actions = [ago(5, { status: 'executing' })]; })).includes('cooldown'));
  assert.equal(decide(null, (i) => { i.recent_actions = [ago(16)]; }).decision, 'auto_remediate');
  assert.equal(decide(null, (i) => { i.recent_actions = [ago(5, { dry_run: true })]; }).decision, 'auto_remediate');
  assert.equal(decide(null, (i) => { i.recent_actions = [ago(5, { status: 'skipped' })]; }).decision, 'auto_remediate');
  assert.equal(decide(null, (i) => { i.recent_actions = [ago(5, { action_type: 'scale' })]; }).decision, 'auto_remediate');
  const r = decide(null, (i) => { i.recent_actions = [ago(5)]; });
  assert.match(r.reasons.find((x) => x.code === 'cooldown').detail, /5 min ago.*15 min/);
});

test('maximum attempts: escalate to a human', () => {
  const r = decide(null, (i) => { i.attempt_count = 2; });
  assert.equal(r.decision, 'escalate');
  assert.equal(r.action, null);
  assert.ok(codes(r).includes('max_attempts'));
  assert.equal(decide(null, (i) => { i.attempt_count = 1; }).decision, 'auto_remediate');
});

test('max attempts does not escalate when something harder already said no', () => {
  assert.equal(decide((p) => { p.kill_switch.enabled = true; }, (i) => { i.attempt_count = 5; }).decision, 'notify_only');
  assert.equal(decide(null, (i) => { i.attempt_count = 5; i.status = 'resolved'; }).decision, 'notify_only');
});

test('an incident that is not open is left alone', () => {
  for (const status of ['resolved', 'escalated', 'remediating', 'verifying', 'awaiting_approval']) {
    const r = decide(null, (i) => { i.status = status; });
    assert.equal(r.decision, 'notify_only', status);
    assert.ok(codes(r).includes('incident_not_open'), status);
  }
  assert.equal(decide(null, (i) => { i.status = 'investigating'; }).decision, 'auto_remediate');
});

test('alert types without an action, and types the policy does not know, are notify only', () => {
  const r = decide(null, (i) => { i.alert_type = 'OOMKilled'; });
  assert.equal(r.decision, 'notify_only');
  assert.equal(r.proposed_action, 'none');
  assert.deepEqual(codes(r), ['no_action_for_alert_type']);
  assert.equal(decide(null, (i) => { i.alert_type = 'SomethingNew'; }).decision, 'notify_only');
});

test('modes: approval waits for a human, notify_only never acts, a disabled action is refused', () => {
  const a = decide((p) => { p.actions.restart.mode = 'approval'; });
  assert.equal(a.decision, 'needs_approval');
  assert.equal(a.action, 'restart');
  const n = decide((p) => { p.actions.restart.mode = 'notify_only'; });
  assert.equal(n.decision, 'notify_only');
  assert.equal(n.action, null);
  assert.ok(codes(n).includes('mode_notify_only'));
  const d = decide((p) => { p.actions.restart.enabled = false; });
  assert.equal(d.decision, 'notify_only');
  assert.ok(codes(d).includes('action_disabled'));
  assert.ok(codes(decide((p) => { delete p.actions.restart; })).includes('action_disabled'));
});

test('every reason that says no is reported, not just the first', () => {
  const r = decide((p) => { p.kill_switch.enabled = true; }, (i) => { i.namespace = 'payments'; i.hints = { likely_category: 'config', hints: [] }; });
  assert.deepEqual(codes(r).sort(), ['cause_not_fixable_by_action', 'kill_switch', 'not_allowlisted']);
});

test('same input, same decision', () => {
  assert.deepEqual(decide(), decide());
  assert.deepEqual(decide(null, (i) => { i.attempt_count = 3; }), decide(null, (i) => { i.attempt_count = 3; }));
});

test('a missing policy section never crashes the workflow: it fails closed', () => {
  const r = decide((p) => { delete p.allowed_workloads; delete p.kill_switch; });
  assert.equal(r.decision, 'notify_only');
  assert.ok(codes(r).includes('not_allowlisted'));
});

test('allowlist: a list of names, and patterns with * inside the name', () => {
  const pol = (...names) => (p) => { p.allowed_workloads[0].workloads = names; };
  const inc = (w) => (i) => { i.workload = w; };
  assert.equal(decide(pol('deployment/api', 'deployment/chaos-app'), inc('deployment/api')).decision, 'auto_remediate');
  assert.equal(decide(pol('deployment/api', 'deployment/chaos-app'), inc('deployment/chaos-app')).decision, 'auto_remediate');
  assert.equal(decide(pol('deployment/chaos-app-*'), inc('deployment/chaos-app-pvc')).decision, 'auto_remediate');
  assert.equal(decide(pol('deployment/*-worker'), inc('deployment/email-worker')).decision, 'auto_remediate');
  assert.equal(decide(pol('deployment/ch*-app'), inc('deployment/chaos-app')).decision, 'auto_remediate');
  // a pattern is anchored at both ends and never matches across a slash
  assert.ok(codes(decide(pol('deployment/chaos-app-*'), inc('deployment/chaos-app'))).includes('not_allowlisted'));
  assert.ok(codes(decide(pol('deployment/chaos-app-*'), inc('deployment/my-chaos-app-1'))).includes('not_allowlisted'));
  assert.ok(codes(decide(pol('deployment/chaos-*'), inc('deployment/chaos-a/../b'))).includes('not_allowlisted'));
  assert.ok(codes(decide(pol('deployment/chaos-app'), inc('deployment/chaos-app-pvc'))).includes('not_allowlisted'));
  assert.ok(codes(decide(pol('deployment/api-*'), inc('statefulset/api-db'))).includes('not_allowlisted'));
});

test('allowlist: cluster and namespace must match exactly, a pattern never widens them', () => {
  assert.ok(codes(decide((p) => { p.allowed_workloads[0].workloads = ['deployment/chaos-*']; }, (i) => { i.namespace = 'workloads2'; })).includes('not_allowlisted'));
  assert.ok(codes(decide((p) => { p.allowed_workloads[0].namespace = 'work*'; })).includes('not_allowlisted'));
  const two = (p) => { p.allowed_workloads.push({ cluster: 'kube-resolve', namespace: 'payments', workloads: ['deployment/api-*'] }); };
  assert.equal(decide(two, (i) => { i.namespace = 'payments'; i.workload = 'deployment/api-gateway'; }).decision, 'auto_remediate');
  assert.ok(codes(decide(two, (i) => { i.namespace = 'payments'; i.workload = 'deployment/chaos-app'; })).includes('not_allowlisted'));
});

test('allowlist: regex characters in a pattern are literal, and malformed entries fail closed', () => {
  assert.ok(codes(decide((p) => { p.allowed_workloads[0].workloads = ['deployment/chaos.app']; }, (i) => { i.workload = 'deployment/chaosXapp'; })).includes('not_allowlisted'));
  assert.ok(codes(decide((p) => { p.allowed_workloads[0].workloads = ['deployment/(a|b)+']; })).includes('not_allowlisted'));
  // the old shape (a single `workload` string), a string instead of a list, and an empty list all allow nothing
  assert.ok(codes(decide((p) => { p.allowed_workloads = [{ cluster: 'kube-resolve', namespace: 'workloads', workload: 'deployment/chaos-app' }]; })).includes('not_allowlisted'));
  assert.ok(codes(decide((p) => { p.allowed_workloads[0].workloads = 'deployment/chaos-app'; })).includes('not_allowlisted'));
  assert.ok(codes(decide((p) => { p.allowed_workloads[0].workloads = []; })).includes('not_allowlisted'));
});
