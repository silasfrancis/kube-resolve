// Code node "Evaluate"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 09 verify, inside the loop. A successful API response is not recovery, so everything is checked again:
//   restart_applied  (restart) the pod template carries the restart timestamp of this action
//   scale_applied    (scale) spec.replicas equals the target of this action
//   rollback_applied (rollback) the containers' images equal those of the revision rolled back to
//   rollout_complete the controller has seen the change and every replica is on the new template
//   pods_ready       all desired replicas are ready and available
//   restarts_stable  no container restarted in the last few minutes (Prometheus)
//   alert_cleared    the original alert is no longer firing (Prometheus)
// Input : the HTTP nodes "Get deployment", "Get alerts", "Get restarts" and the node "Init loop" (deadline, baseline).
// Output: { state: 'recovered' | 'pending' | 'failed', reason, checks }.
//   A check that could not be read stays null, which counts as not recovered yet. At the deadline a pending
//   state becomes failed, and the incident is escalated.
const init = $('Init loop').first().json;
const now = init.now ? Date.parse(init.now) : Date.now();
const dep = $('Get deployment').first().json;
const alerts = $('Get alerts').first().json;
const restarts = $('Get restarts').first().json;

// The first check depends on the action: restart_applied (restart) or scale_applied (scale). An action type with no check here
// stays null, which counts as not recovered, so an unfinished action type can never be reported as recovered by mistake.
const actionType = init.action_type || 'restart';
const appliedKey = actionType === 'scale' ? 'scale_applied' : actionType === 'rollback' ? 'rollback_applied' : 'restart_applied';
const checks = { [appliedKey]: null, rollout_complete: null, pods_ready: null, restarts_stable: null, alert_cleared: null };
let progressDeadline = false;
let readyNow = null;

const d = dep && dep.statusCode === 200 ? dep.body : null;
if (d) {
  const spec = d.spec || {}, st = d.status || {};
  const annotations = (spec.template && spec.template.metadata && spec.template.metadata.annotations) || {};
  const ann = annotations['kubectl.kubernetes.io/restartedAt'];
  if (actionType === 'scale') {
    checks.scale_applied = Number.isInteger(init.target_replicas) && spec.replicas === init.target_replicas;
  } else if (actionType === 'rollback') {
    const now = (((spec.template || {}).spec || {}).containers || []).map((c) => c.name + '=' + c.image);
    checks.rollback_applied = Array.isArray(init.target_images) && JSON.stringify(now) === JSON.stringify(init.target_images);
  } else if (actionType === 'restart') {
    checks.restart_applied = Boolean(init.restarted_at) && Boolean(ann) && Date.parse(ann) >= Date.parse(init.restarted_at);
  }
  const want = spec.replicas;
  checks.rollout_complete = (st.observedGeneration || 0) >= ((d.metadata && d.metadata.generation) || 0) && (st.updatedReplicas || 0) === want;
  checks.pods_ready = want > 0 && (st.readyReplicas || 0) === want && (st.availableReplicas || 0) === want && !(st.unavailableReplicas > 0);
  progressDeadline = (st.conditions || []).some((c) => c.type === 'Progressing' && c.status === 'False' && c.reason === 'ProgressDeadlineExceeded');
  readyNow = st.readyReplicas || 0;
}
const promOk = (r) => r && r.statusCode === 200 && r.body && r.body.status === 'success';
if (promOk(restarts)) {
  const res = (restarts.body.data && restarts.body.data.result) || [];
  checks.restarts_stable = res.length === 0 || Number(res[0].value[1]) === 0;
}
if (promOk(alerts)) {
  checks.alert_cleared = ((alerts.body.data && alerts.body.data.result) || []).length === 0;
}

const recovered = Object.values(checks).every((v) => v === true);
let state = 'pending', reason = 'waiting for recovery';
if (recovered) {
  state = 'recovered'; reason = 'all checks passed';
} else if (progressDeadline) {
  state = 'failed'; reason = 'progress_deadline_exceeded';
} else if (now >= Date.parse(init.deadline_at)) {
  state = 'failed';
  const base = init.baseline && init.baseline.ready;
  reason = (d && typeof base === 'number' && readyNow !== null && readyNow < base) ? 'worse_than_before' : 'deadline_exceeded';
}
const started = Date.parse(init.started_at);
return [{ json: { state, reason, checks, elapsed_seconds: Math.round((now - started) / 1000) } }];
