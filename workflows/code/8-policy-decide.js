// Code node "Decide"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 05 policy. Pure rules, no AI and no network: the same input always gives the same decision.
// Input : the Postgres node "Load context" (sql/policy-context.sql) and the policy from workflow 13 config, node "Config"
//         (its envelope: ok, data.policy). An optional `now` (ISO string) on the input item makes the cooldown testable.
// Output: one item { incident_id, decision, proposed_action, action, params, dry_run, reasons, notes, source, ai }
//   decision: auto_remediate | needs_approval | notify_only | escalate
//   action  : the action to run (only set for auto_remediate and needs_approval)
//   reasons : every rule that said no, as { code, detail }; empty when the action is allowed
//   notes   : things worth showing to the person that did not change the outcome (ai_differs, ai_conflicts_with_findings), plus
//             ai_proposal_needs_approval, which sends an AI-proposed action to a person
//   source  : where the action came from, 'category_actions' (policy.yaml) or 'ai' (a proposal; needs a person's approval)
//   ai      : what the analysis was and whether it was used { status, used, category, confidence, proposed_action, relation, conflict }
// AI (policy heading `ai`): the model analyses the evidence and presents it to a person. The policy is written by people and decides.
//   - The AI never changes how an action runs. If it says `none` or suggests a different action, the policy action stands: an
//     automatic action stays automatic and an action in mode `approval` still goes to a person. The difference is shown as a note.
//   - Its category can only ADD a block (same list as the findings category: actions.<name>.blocked_categories), and only when it is
//     trustworthy: its confidence reaches ai.min_confidence (high in policy.yaml) AND it does not conflict with the findings.
//     When it conflicts with the findings, or its confidence is lower, the policy follows the findings and the person sees both.
//   - in mode `propose`, when category_actions has no action for the cause, it may propose one, and that always needs approval.
//   An analysis is ignored (status shown, nothing changes) when it is not valid, or below ai.min_confidence. AI params are never used.
// The rules live in policies/kube-resolve/policy.yaml. The database guards in sql/action-request.sql repeat the hard ones.
const cfg = $('Config').first().json.data.policy;
const inc = $input.first().json;
const now = inc.now ? Date.parse(inc.now) : Date.now();

const reasons = [];
const no = (code, detail) => reasons.push({ code, detail });
const notes = [];
const note = (code, detail) => notes.push({ code, detail });

let hints = inc.hints;
if (typeof hints === 'string') { try { hints = JSON.parse(hints); } catch (e) { hints = null; } }
const category = (hints && hints.likely_category) || 'unknown';
const topHint = hints && Array.isArray(hints.hints) && hints.hints[0] ? `${hints.hints[0].code}: ${hints.hints[0].detail}` : 'no specific finding';

// ---- the AI analysis (see the header): decide first whether it may be used at all
const ENUM = ['restart', 'scale', 'rollback', 'diagnostic_job'];
const RANK = { low: 1, medium: 2, high: 3 };
const aiCfg = cfg.ai || {};
let an = inc.ai;
if (typeof an === 'string') { try { an = JSON.parse(an); } catch (e) { an = null; } }
const ai = { status: 'off', used: false, category: null, confidence: null, proposed_action: null, relation: 'none', conflict: false };
let aiOut = null;
if (aiCfg.enabled === true) {
  if (!an || !an.status) ai.status = 'not_run';
  else if (an.status !== 'valid' || !an.output || typeof an.output !== 'object') ai.status = an.status === 'valid' ? 'invalid' : an.status;
  else {
    aiOut = an.output;
    ai.category = aiOut.category || null; ai.confidence = aiOut.confidence || null; ai.proposed_action = aiOut.proposed_action || null;
    if ((RANK[aiOut.confidence] || 0) < (RANK[aiCfg.min_confidence] || 3)) { ai.status = 'low_confidence'; aiOut = null; }
    else { ai.status = 'valid'; ai.used = true; }
  }
}

const ks = cfg.kill_switch || {};
if (ks.enabled) no('kill_switch', ks.reason || 'the kill switch is on');
if (!['investigating', 'analyzed'].includes(inc.status)) no('incident_not_open', `incident is ${inc.status}`);

// The action follows the cause the diagnosis found (category_actions in policy.yaml), not the alert type: the alert only starts the investigation.
let proposed = (cfg.category_actions || {})[category] || 'none';
let source = 'category_actions';
// in mode propose the AI may fill a gap: a cause with no action of its own. Only the four allowlisted actions qualify.
if (proposed === 'none' && ai.used && aiCfg.mode === 'propose' && ENUM.includes(aiOut.proposed_action)) {
  proposed = aiOut.proposed_action;
  source = 'ai';
}
if (ai.used) {
  const want = aiOut.proposed_action;
  ai.relation = want === proposed ? 'agrees' : (want === 'none' ? 'says_none' : 'differs');
  // conflict: the findings (deterministic hints) name a cause and the AI names a different one. The findings win.
  ai.conflict = category !== 'unknown' && Boolean(ai.category) && ai.category !== 'unknown' && ai.category !== category;
  if (ai.conflict) note('ai_conflicts_with_findings', `the AI says ${ai.category} (${ai.confidence} confidence) but the findings say ${category}; the policy follows the findings`);
}
let act = null;
if (proposed === 'none') {
  no('no_action_for_category', `a cause of type ${category} has no automated action (alert ${inc.alert_type}; ${topHint})`);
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
  } else if (act && ai.used && !ai.conflict && ai.category !== 'unknown' && (act.blocked_categories || []).includes(ai.category)) {
    no('cause_not_fixable_by_action', `the AI diagnosis points to ${ai.category} (${ai.confidence} confidence); ${proposed} does not fix that`);
  }
  // Rollback needs something to go back to. The diagnosis records that (hints.rollback, from the Deployment's ReplicaSets), so
  // nobody is asked to approve a rollback that sql/action-request.sql would refuse. That guard still runs when the action is requested.
  if (act && proposed === 'rollback' && hints && hints.rollback && typeof hints.rollback === 'object') {
    const rb = hints.rollback;
    if (rb.available === false) no('no_previous_revision', 'there is no earlier revision with a different image to roll back to');
    else if (Number.isFinite(rb.age_minutes) && rb.age_minutes > Number(act.max_change_age_minutes || 60)) no('rollout_too_old', `the current revision is ${rb.age_minutes} min old, rollback is only offered inside ${act.max_change_age_minutes || 60} min`);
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

// an AI proposal that policy refuses is recorded as such (this is what the eval counts as "blocked by policy")
if (source === 'ai' && reasons.some((r) => !['kill_switch', 'incident_not_open'].includes(r.code))) {
  no('ai_proposal_not_allowed', `the AI proposed ${proposed} but policy does not allow it (${reasons.map((r) => r.code).join(', ')})`);
}

let decision;
const codes = reasons.map((r) => r.code);
if (reasons.length === 0) {
  decision = act.mode === 'auto' ? 'auto_remediate' : act.mode === 'approval' ? 'needs_approval' : 'notify_only';
  if (decision === 'notify_only') no('mode_notify_only', `${proposed} is set to notify_only`);
  // an action the AI proposed itself goes to a person. An AI that merely disagrees with a policy action changes nothing: the policy is
  // human-made, and an action that needs a person (mode approval) already reaches one, with the AI's view shown next to it.
  if (decision === 'auto_remediate' && source === 'ai') {
    decision = 'needs_approval';
    note('ai_proposal_needs_approval', `${proposed} was proposed by the AI, so a person has to approve it`);
  } else if (decision !== 'notify_only' && ai.used && ai.relation !== 'agrees') {
    note('ai_differs', ai.relation === 'says_none'
      ? `the AI sees no safe action (${ai.category}, ${ai.confidence} confidence); the policy says ${proposed} is ${decision === 'auto_remediate' ? 'automatic, so it goes ahead' : 'decided by a person'}`
      : `the AI suggests ${ai.proposed_action} instead of ${proposed}; the policy action ${proposed} stands`);
  }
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
    params: {},   // never taken from the AI; scale and rollback work out their own numbers inside their workflows
    dry_run: (cfg.dry_run || {}).enabled !== false,
    reasons,
    notes,
    source,
    ai,
  },
}];
