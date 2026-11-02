// Code node "Decide"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 05 policy. Pure rules, no AI and no network: the same input always gives the same decision.
// Input : the Postgres node "Load context" (sql/policy-context.sql) and the policy from workflow 13 config, node "Config"
//         (its envelope: ok, data.policy). An optional `now` (ISO string) on the input item makes the cooldown testable.
// Output: one item { incident_id, decision, proposed_action, action, params, dry_run, reasons }
//   decision: auto_remediate | needs_approval | notify_only | escalate
//   action  : the action to run (only set for auto_remediate and needs_approval)
//   reasons : every rule that said no, as { code, detail }; empty when the action is allowed
// The rules live in policies/kube-resolve/policy.yaml. The database guards in sql/action-request.sql repeat the hard ones.
const cfg = $('Config').first().json.data.policy;
const inc = $input.first().json;
const now = inc.now ? Date.parse(inc.now) : Date.now();

const reasons = [];
const no = (code, detail) => reasons.push({ code, detail });

let hints = inc.hints;
if (typeof hints === 'string') { try { hints = JSON.parse(hints); } catch (e) { hints = null; } }
const category = (hints && hints.likely_category) || 'unknown';
const topHint = hints && Array.isArray(hints.hints) && hints.hints[0] ? `${hints.hints[0].code}: ${hints.hints[0].detail}` : 'no specific finding';

const ks = cfg.kill_switch || {};
if (ks.enabled) no('kill_switch', ks.reason || 'the kill switch is on');
if (!['investigating', 'analyzed'].includes(inc.status)) no('incident_not_open', `incident is ${inc.status}`);

const proposed = (cfg.alert_actions || {})[inc.alert_type] || 'none';
let act = null;
if (proposed === 'none') {
  no('no_action_for_alert_type', `${inc.alert_type} has no automated action`);
} else {
  act = (cfg.actions || {})[proposed];
  if (!act || !act.enabled) no('action_disabled', `${proposed} is not enabled`);
  // allowed_workloads: per cluster and namespace, a list of exact names or patterns with `*` (the same rule as sql/action-request.sql)
  const matches = (pattern, name) => new RegExp('^' + String(pattern).replace(/[^a-z0-9*\/-]/g, '\\$&').replace(/\*/g, '[a-z0-9-]*') + '$').test(name);
  const allowed = (cfg.allowed_workloads || []).some((w) => w.cluster === inc.cluster && w.namespace === inc.namespace &&
    Array.isArray(w.workloads) && w.workloads.some((pat) => matches(pat, inc.workload)));
  if (!allowed) no('not_allowlisted', `${inc.cluster}/${inc.namespace}/${inc.workload} is not in allowed_workloads`);
  if (!String(inc.workload).startsWith('deployment/')) no('not_a_deployment', `${inc.workload} is not a Deployment`);
  if (act && (act.blocked_categories || []).includes(category)) {
    no('cause_not_fixable_by_action', `the diagnosis points to ${category} (${topHint}); ${proposed} does not fix that`);
  }
  if (act) {
    const cooldownMs = Number(act.cooldown_minutes || 0) * 60000;
    const recent = (inc.recent_actions || []).filter((a) =>
      a.action_type === proposed && !a.dry_run && ['executing', 'succeeded', 'failed'].includes(a.status) &&
      now - Date.parse(a.requested_at) < cooldownMs);
    if (recent.length) {
      const mins = Math.max(0, Math.round((now - Date.parse(recent[0].requested_at)) / 60000));
      no('cooldown', `${proposed} ran ${mins} min ago, cooldown is ${act.cooldown_minutes} min`);
    }
    if (Number(inc.attempt_count) >= Number(act.max_attempts || 1)) {
      no('max_attempts', `${inc.attempt_count} attempts already made, maximum is ${act.max_attempts}`);
    }
  }
}

let decision;
const codes = reasons.map((r) => r.code);
if (reasons.length === 0) {
  decision = act.mode === 'auto' ? 'auto_remediate' : act.mode === 'approval' ? 'needs_approval' : 'notify_only';
  if (decision === 'notify_only') no('mode_notify_only', `${proposed} is set to notify_only`);
} else if (codes.includes('max_attempts') && !codes.some((c) => c === 'kill_switch' || c === 'incident_not_open')) {
  decision = 'escalate';
} else {
  decision = 'notify_only';
}
const acting = decision === 'auto_remediate' || decision === 'needs_approval';

return [{
  json: {
    incident_id: inc.incident_id,
    decision,
    proposed_action: proposed,
    action: acting ? proposed : null,
    params: {},
    dry_run: (cfg.dry_run || {}).enabled !== false,
    reasons,
  },
}];
