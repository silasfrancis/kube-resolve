// Code node "Build evidence"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Used by 03 diagnose. Sits after "Merge" (append of "K8s requests" and "Metrics requests").
// Input : one item per response from the two HTTP nodes (Never Error ON, Include Response Headers and Status ON,
//         On Error = Continue (regular output)). The request that produced each response is found with
//         $('Plan requests').itemMatching(index).
// Output: ONE item: { incident_id, rows, hints, likely_category, partial, errors, event_detail }
//   rows  = evidence rows for the Postgres node "Save evidence" ({ source, kind, payload, redacted })
//   hints = deterministic findings read from the evidence (no AI), most specific first
// Everything is redacted before it leaves this node. Pod specs are summarised, never copied (no env vars).
// Tuning values come from the `diagnosis` group of workflow 17 settings (node `Settings` of this workflow); the numbers here are
// only the defaults, used when the node or a value is missing or invalid.
let D = {};
try { D = $('Settings').first().json.data.diagnosis || {}; } catch (e) { D = {}; }
const tune = (v, def, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : def);   // a missing or invalid setting keeps the default
const MAX_LOG_LINES = tune(D.max_log_lines, 100, 10, 1000);
const MAX_LOG_BYTES = tune(D.max_log_bytes, 8000, 1000, 100000);
const MAX_EVENTS = tune(D.max_events, 15, 1, 100);
const MAX_PAYLOAD_CHARS = 16000;
const RECENT_ROLLOUT_MIN = tune(D.recent_rollout_minutes, 30, 1, 1440);   // a revision this young counts as a recent rollout
const CPU_NEAR_LIMIT = tune(D.cpu_near_limit_ratio, 0.8, 0.1, 1);        // a pod at or above this share of its CPU limit is saturated
const MEMORY_NEAR_LIMIT = tune(D.memory_near_limit_ratio, 0.9, 0.1, 1);  // a pod above this share of its memory limit is near it

const incident = $('Load incident').first().json;
const inputs = $input.all();

// ------------------------------------------------------------------ redaction
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED:private-key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED:jwt]'],
  [/\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi, 'Bearer [REDACTED]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{8,}/g, '[REDACTED:slack-token]'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[REDACTED:aws-key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED:github-token]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[REDACTED:google-key]'],
  [/(:\/\/[^\s:@\/]+:)[^\s@\/]+@/g, '$1[REDACTED]@'],
  [/(\b[\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)[\w.-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&"']+)/gi, '$1[REDACTED]'],
];
function redactText(s) {
  let out = String(s);
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out;
}
function redactDeep(v, depth = 0) {
  if (depth > 8) return '[TRUNCATED:depth]';
  if (typeof v === 'string') return redactText(v);
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, depth + 1));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = redactDeep(v[k], depth + 1);
    return o;
  }
  return v;
}

// ------------------------------------------------------------------ summarisers (Kubernetes objects -> small facts)
const stateOf = (s) => {
  if (!s) return null;
  if (s.waiting) return { phase: 'waiting', reason: s.waiting.reason, message: s.waiting.message };
  if (s.running) return { phase: 'running', startedAt: s.running.startedAt };
  if (s.terminated) {
    const t = s.terminated;
    return { phase: 'terminated', reason: t.reason, exitCode: t.exitCode, signal: t.signal, message: t.message,
             startedAt: t.startedAt, finishedAt: t.finishedAt };
  }
  return null;
};
const conds = (list) => (list || []).map((c) => ({ type: c.type, status: c.status, reason: c.reason, message: c.message }));
const images = (spec) => ((spec && spec.containers) || []).map((c) => c.image);

function podSummary(p) {
  const spec = p.spec || {}, st = p.status || {};
  return {
    name: p.metadata && p.metadata.name,
    phase: st.phase, node: spec.nodeName || null, startTime: st.startTime, qos: st.qosClass,
    owners: ((p.metadata && p.metadata.ownerReferences) || []).map((o) => `${o.kind}/${o.name}`),
    conditions: conds(st.conditions),
    containers: (spec.containers || []).map((c) => ({ name: c.name, image: c.image, resources: c.resources || {} })),
    containerStatuses: (st.containerStatuses || []).concat(st.initContainerStatuses || []).map((c) => ({
      name: c.name, image: c.image, ready: c.ready, restartCount: c.restartCount,
      state: stateOf(c.state), lastState: stateOf(c.lastState),
    })),
    volumes: (spec.volumes || []).map((v) => ({
      name: v.name,
      claim: v.persistentVolumeClaim && v.persistentVolumeClaim.claimName,
      secret: v.secret && v.secret.secretName,           // names only, never contents
      configMap: v.configMap && v.configMap.name,
    })),
  };
}
function eventsSummary(body) {
  const items = (body && body.items) || [];
  return items.map((e) => ({
    type: e.type, reason: e.reason, message: e.message, count: e.count || 1,
    last: e.lastTimestamp || e.eventTime || (e.metadata && e.metadata.creationTimestamp),
    from: (e.source && e.source.component) || e.reportingComponent,
    object: e.involvedObject ? `${e.involvedObject.kind}/${e.involvedObject.name}` : null,
  })).sort((a, b) => String(a.last).localeCompare(String(b.last))).slice(-MAX_EVENTS);
}
function logsSummary(body) {
  const lines = String(body || '').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let kept = lines.slice(-MAX_LOG_LINES);
  let text = kept.join('\n');
  let truncated = lines.length > kept.length;
  if (text.length > MAX_LOG_BYTES) { text = text.slice(-MAX_LOG_BYTES); truncated = true; }
  return { available: true, truncated, lines: text === '' ? 0 : text.split('\n').length, text, untrusted: true };
}
function deploymentSummary(d) {
  const spec = d.spec || {}, st = d.status || {};
  return {
    name: d.metadata && d.metadata.name, generation: d.metadata && d.metadata.generation, observedGeneration: st.observedGeneration,
    replicas: spec.replicas, updated: st.updatedReplicas || 0, ready: st.readyReplicas || 0,
    available: st.availableReplicas || 0, unavailable: st.unavailableReplicas || 0,
    strategy: spec.strategy && spec.strategy.type, progressDeadlineSeconds: spec.progressDeadlineSeconds,
    images: images(spec.template && spec.template.spec), conditions: conds(st.conditions),
    // when the Deployment controller last made progress on a rollout (a rollout back to an old template reuses its ReplicaSet, whose creation time is then old)
    progressUpdated: ((st.conditions || []).find((c) => c.type === 'Progressing') || {}).lastUpdateTime || null,
  };
}
function replicaSetsSummary(body, deployment) {
  const items = ((body && body.items) || []).filter((r) =>
    ((r.metadata && r.metadata.ownerReferences) || []).some((o) => o.kind === 'Deployment' && o.name === deployment));
  return items.map((r) => ({
    name: r.metadata.name, revision: Number((r.metadata.annotations || {})['deployment.kubernetes.io/revision'] || 0),
    created: r.metadata.creationTimestamp, images: images(r.spec && r.spec.template && r.spec.template.spec),
    replicas: (r.spec && r.spec.replicas) || 0, ready: (r.status && r.status.readyReplicas) || 0,
  })).sort((a, b) => b.revision - a.revision).slice(0, 5);
}
function workloadOf(p) {
  const o = ((p.metadata && p.metadata.ownerReferences) || [])[0];
  if (!o) return 'pod/' + p.metadata.name;
  if (o.kind === 'ReplicaSet') return 'deployment/' + o.name.replace(/-[a-z0-9]{8,10}$/, '');
  return o.kind.toLowerCase() + '/' + o.name;
}
function namespacePodsSummary(body) {
  const items = (body && body.items) || [];
  const pods = items.slice(0, 40).map((p) => {
    const cs = (p.status && p.status.containerStatuses) || [];
    const waiting = cs.map((c) => c.state && c.state.waiting && c.state.waiting.reason).filter(Boolean);
    const ready = cs.length > 0 && cs.every((c) => c.ready);
    return { name: p.metadata.name, workload: workloadOf(p), phase: p.status && p.status.phase, ready,
             restarts: cs.reduce((n, c) => n + (c.restartCount || 0), 0), waiting, node: p.spec && p.spec.nodeName };
  });
  const bad = {};
  for (const p of pods) if (!(p.phase === 'Succeeded') && !p.ready) bad[p.workload] = (bad[p.workload] || 0) + 1;
  return { total: items.length, shown: pods.length, unhealthy_workloads: bad, pods };
}
function nodesSummary(body) {
  return ((body && body.items) || []).map((n) => {
    const c = conds((n.status && n.status.conditions) || []);
    const ready = c.find((x) => x.type === 'Ready');
    return {
      name: n.metadata.name, ready: ready ? ready.status : 'Unknown',
      pressure: c.filter((x) => /Pressure$/.test(x.type) && x.status === 'True').map((x) => x.type),
      allocatable: n.status && n.status.allocatable && { cpu: n.status.allocatable.cpu, memory: n.status.allocatable.memory },
    };
  });
}
function pvcSummary(p) {
  return {
    name: p.metadata && p.metadata.name, phase: p.status && p.status.phase,
    storageClassName: p.spec && p.spec.storageClassName, volumeName: p.spec && p.spec.volumeName,
    requested: p.spec && p.spec.resources && p.spec.resources.requests && p.spec.resources.requests.storage,
    accessModes: p.spec && p.spec.accessModes,
  };
}
function promSummary(body) {
  const r = (body && body.data && body.data.result) || [];
  return r.slice(0, 20).map((s) => {
    const m = s.metric || {};
    const keep = {};
    for (const k of ['pod', 'container', 'reason', 'alertname', 'alert_type', 'namespace', 'deployment', 'persistentvolumeclaim', 'phase']) if (m[k] !== undefined) keep[k] = m[k];
    return { metric: keep, value: s.value && s.value[1] };
  });
}
function lokiSummary(body) {
  const streams = (body && body.data && body.data.result) || [];
  const rows = [];
  for (const s of streams) for (const v of s.values || []) rows.push({ ts: Number(String(v[0]).slice(0, 13)), pod: s.stream && s.stream.pod, line: String(v[1]).slice(0, 400) });
  rows.sort((a, b) => a.ts - b.ts);
  const kept = rows.slice(-MAX_LOG_LINES).map((r) => ({ ts: new Date(r.ts).toISOString(), pod: r.pod, line: r.line }));
  return { lines: kept.length, entries: kept, untrusted: true };
}

// ------------------------------------------------------------------ collect
const rows = [];
const errors = [];
const added = {};   // key -> built value, for the hint rules
const add = (source, kind, ref, payload) => {
  rows.push({ source, kind, payload: Object.assign({ ref }, payload), redacted: true });
};

inputs.forEach((it, idx) => {
  let req;
  try { req = $('Plan requests').itemMatching(idx).json; } catch (e) { req = null; }
  if (!req) { errors.push({ key: 'unknown#' + idx, status: 0, message: 'could not match response to request' }); return; }
  const r = it.json || {};
  const status = typeof r.statusCode === 'number' ? r.statusCode : 0;
  const body = r.body !== undefined ? r.body : r.data;
  const msg = (body && body.message) || (r.error && r.error.message) || r.statusMessage || '';

  if (req.kind === 'pod_status' && status === 404) { added[req.key] = { missing: true }; add('kubernetes', 'pod_status', req.ref, { missing: true }); return; }
  if ((req.kind === 'logs_current' || req.kind === 'logs_previous') && status >= 400 && status < 500) {
    const v = { available: false, reason: String(msg).slice(0, 200) };
    added[req.key] = v; add('kubernetes', req.kind, req.ref, v); return;
  }
  if (status < 200 || status >= 300) {
    errors.push({ key: req.key, status, message: String(msg).slice(0, 200) });
    add(req.source, 'collection_error', req.ref, { request: req.key, status, message: String(msg).slice(0, 200) });
    return;
  }

  let v;
  switch (req.kind) {
    case 'pod_status': v = podSummary(body); break;
    case 'events': v = { events: eventsSummary(body) }; break;
    case 'logs_current': case 'logs_previous': v = logsSummary(body); break;
    case 'deployment': v = deploymentSummary(body); break;
    case 'replicasets': v = { replicasets: replicaSetsSummary(body, req.ref) }; break;
    case 'namespace_pods':
      v = namespacePodsSummary(body);
      // DeploymentUnavailable names no pod, so no pod status was requested. Take the status of this Deployment's own pods from the
      // namespace list (matched through their ReplicaSet, never by name prefix), so the container exit codes reach the hint rules.
      if (incident.alert_type === 'DeploymentUnavailable') {
        ((body && body.items) || []).filter((p) => workloadOf(p) === incident.workload).slice(0, 5).forEach((p) => {
          const ps = podSummary(p);
          added['pod:' + ps.name] = ps;
          add('kubernetes', 'pod_status', ps.name, ps);
        });
      }
      break;
    case 'nodes': v = { nodes: nodesSummary(body) }; break;
    case 'pvc': v = pvcSummary(body); break;
    case 'metric':
      if (!body || body.status !== 'success') {
        errors.push({ key: req.key, status, message: 'prometheus status ' + (body && body.status) });
        add(req.source, 'collection_error', req.ref, { request: req.key, status, message: 'prometheus status ' + (body && body.status) });
        return;
      }
      v = { query: req.ref, series: promSummary(body) }; break;
    case 'loki_logs': v = lokiSummary(body); break;
    default: v = { note: 'unknown request kind' };
  }
  added[req.key] = v;
  add(req.source, req.kind, req.ref, v);
});

// ------------------------------------------------------------------ hints (deterministic findings, no AI)
const hints = [];
const hint = (code, category, strength, detail, refs) => hints.push({ code, category, strength, detail: String(detail).slice(0, 300), refs: refs || [] });

const podKeys = Object.keys(added).filter((k) => k.startsWith('pod:') && !added[k].missing);
for (const key of podKeys) {
  const p = added[key];
  const ref = 'pod_status:' + p.name;
  for (const c of p.containerStatuses || []) {
    const waiting = c.state && c.state.phase === 'waiting' ? c.state : null;
    const term = (c.lastState && c.lastState.phase === 'terminated' ? c.lastState : null) || (c.state && c.state.phase === 'terminated' ? c.state : null);
    const lim = (p.containers.find((x) => x.name === c.name) || {}).resources;
    if (term && term.reason === 'OOMKilled') {
      const ml = lim && lim.limits && lim.limits.memory;
      hint('oom_killed', 'memory', 'strong', `container ${c.name} was OOMKilled (exit ${term.exitCode})${ml ? ', memory limit ' + ml : ''}`, [ref]);
    } else if (waiting && /^(ErrImagePull|ImagePullBackOff|InvalidImageName)$/.test(waiting.reason || '')) {
      hint('image_pull_failed', 'deployment', 'strong', `container ${c.name} image ${c.image}: ${waiting.reason}: ${waiting.message || ''}`, [ref]);
    } else if (waiting && /^CreateContainer(Config)?Error$/.test(waiting.reason || '')) {
      hint('container_config_error', 'config', 'strong', `container ${c.name}: ${waiting.reason}: ${waiting.message || ''}`, [ref]);
    } else if (term && term.exitCode && term.exitCode !== 0) {
      hint('app_crash', 'app_error', 'strong', `container ${c.name} exited with code ${term.exitCode}${term.reason ? ' (' + term.reason + ')' : ''}, ${c.restartCount} restarts`, [ref]);
    } else if (term && term.exitCode === 0 && c.restartCount > 0 && waiting) {
      hint('exited_cleanly_but_restarting', 'app_error', 'weak', `container ${c.name} exits with code 0 and is restarted (${c.restartCount} restarts)`, [ref]);
    }
  }
  const sched = (p.conditions || []).find((c) => c.type === 'PodScheduled' && c.status === 'False');
  if (sched) {
    const m = sched.message || '';
    hint('unschedulable', 'scheduling', 'strong', `${sched.reason}: ${m}`, [ref]);
    if (/Insufficient (cpu|memory)/i.test(m)) hint('insufficient_resources', 'scheduling', 'strong', m.match(/Insufficient (cpu|memory)/i)[0] + ' on the nodes', [ref]);
    if (/untolerated taint/i.test(m)) hint('taint_not_tolerated', 'scheduling', 'strong', m, [ref]);
    if (/node affinity|node selector/i.test(m)) hint('node_selector_mismatch', 'scheduling', 'strong', m, [ref]);
    if (/unbound immediate PersistentVolumeClaims|persistentvolumeclaim ".*" not found/i.test(m)) hint('pvc_unbound', 'storage', 'strong', m, [ref]);
  }
}
for (const key of Object.keys(added).filter((k) => k.startsWith('events:'))) {
  for (const e of added[key].events || []) {
    const m = e.message || '';
    if (e.reason === 'FailedMount' || e.reason === 'FailedAttachVolume') hint('mount_failed', 'storage', 'strong', m, ['events:' + key.slice(7)]);
    if (e.reason === 'Unhealthy' && /probe failed/i.test(m)) hint('probe_failing', 'app_error', 'strong', m, ['events:' + key.slice(7)]);
    if (/FailedBinding|ProvisioningFailed/.test(e.reason || '')) {
      hint('pvc_pending', 'storage', 'strong', m, ['events:' + key.slice(7)]);
      if (/storageclass.*not found/i.test(m)) hint('storageclass_missing', 'storage', 'strong', m, ['events:' + key.slice(7)]);
    }
  }
}
if (added.pvc && added.pvc.phase && added.pvc.phase !== 'Bound') {
  hint('pvc_pending', 'storage', 'strong', `PVC ${added.pvc.name} is ${added.pvc.phase}${added.pvc.storageClassName ? ', storage class ' + added.pvc.storageClassName : ''}`, ['pvc:' + added.pvc.name]);
}
const dep = added.deployment;
if (dep && dep.name) {
  const pd = (dep.conditions || []).find((c) => c.type === 'Progressing' && c.status === 'False');
  if (pd) hint('progress_deadline_exceeded', 'deployment', 'strong', `${pd.reason}: ${pd.message || ''}`, ['deployment:' + dep.name]);
  if (dep.unavailable > 0) hint('replicas_unavailable', 'deployment', 'weak', `${dep.unavailable} of ${dep.replicas} replicas unavailable (${dep.updated} updated, ${dep.ready} ready)`, ['deployment:' + dep.name]);
}
const rs = added.replicasets && added.replicasets.replicasets;
let rolloutChanged = false;   // a recent revision with a different image than the one before it
let rollback = { available: false, from_revision: null, to_revision: null, age_minutes: null };   // is there something to roll back to
if (rs && rs.length) {
  const cur = rs[0];
  const target = rs.slice(1).find((r) => JSON.stringify(r.images) !== JSON.stringify(cur.images));
  // When did the current revision start rolling out? A ReplicaSet is reused when you go back to an old template, so its creation time can be days
  // old; the Deployment's last progress time is then the better answer. Use the later of the two.
  const progressAt = Date.parse(dep && dep.progressUpdated);
  const changedAt = Math.max(Date.parse(cur.created), Number.isFinite(progressAt) ? progressAt : 0);
  rollback = { available: Boolean(target), from_revision: cur.revision, to_revision: target ? target.revision : null,
               age_minutes: Math.max(0, Math.round((Date.now() - changedAt) / 60000)) };
  const newest = rs[0], prev = rs[1];
  const ref = Date.parse(incident.started_at) || Date.now();
  const age = (ref - changedAt) / 60000;
  // The first revision of a Deployment is not a change that can break anything: with no earlier revision there is no rollout to blame
  // (a brand-new workload would otherwise always look like a bad rollout). A new revision with the same image is only weak evidence.
  if (prev && age >= -15 && age <= RECENT_ROLLOUT_MIN) {
    const changed = JSON.stringify(prev.images) !== JSON.stringify(newest.images);
    rolloutChanged = Boolean(changed);
    hint('recent_rollout', 'deployment', changed ? 'strong' : 'weak',
      `revision ${newest.revision} started rolling out ${Math.max(0, Math.round(age))} min before the incident` +
      (changed ? `; image changed from ${prev.images.join(',')} to ${newest.images.join(',')}` : ''), ['replicasets:' + incident.workload.split('/')[1]]);
  }
}
const restarts = added['prom:restarts'];
if (restarts && restarts.series[0] && Number(restarts.series[0].value) > 0) {
  hint('restarts_increasing', 'app_error', 'weak', `${Math.round(Number(restarts.series[0].value))} container restarts in the last 30 minutes`, ['metric:restarts']);
}
const used = added['prom:memory-used'], limit = added['prom:memory-limit'];
if (used && limit) {
  for (const u of used.series) {
    const l = limit.series.find((x) => x.metric.pod === u.metric.pod);
    if (l && Number(l.value) > 0 && Number(u.value) / Number(l.value) > MEMORY_NEAR_LIMIT) {
      hint('memory_near_limit', 'memory', 'weak', `pod ${u.metric.pod} uses ${Math.round(100 * Number(u.value) / Number(l.value))}% of its memory limit`, ['metric:memory-used', 'metric:memory-limit']);
    }
  }
}
// CPU saturation (HighCPU): a pod at or above CPU_NEAR_LIMIT (default 80%) of its CPU limit is the finding; throttling and the replica count are context.
const cpuUsed = added['prom:cpu-used'], cpuLimit = added['prom:cpu-limit'], cpuThrottle = added['prom:cpu-throttled'];
if (cpuUsed && cpuLimit) {
  for (const u of cpuUsed.series) {
    const l = cpuLimit.series.find((x) => x.metric.pod === u.metric.pod);
    if (l && Number(l.value) > 0 && Number(u.value) / Number(l.value) >= CPU_NEAR_LIMIT) {
      const t = cpuThrottle && cpuThrottle.series.find((x) => x.metric.pod === u.metric.pod);
      hint('cpu_near_limit', 'cpu', 'strong',
        `pod ${u.metric.pod} uses ${Math.round(100 * Number(u.value) / Number(l.value))}% of its CPU limit` +
        (t && Number.isFinite(Number(t.value)) ? `, throttled in ${Math.round(100 * Number(t.value))}% of periods` : '') +
        (added.deployment && added.deployment.replicas !== undefined ? `; deployment has ${added.deployment.replicas} replicas` : ''),
        ['metric:cpu-used', 'metric:cpu-limit']);
    }
  }
}
const nodes = added.nodes && added.nodes.nodes;
if (nodes) {
  const notReady = nodes.filter((n) => n.ready !== 'True').map((n) => n.name);
  if (notReady.length) hint('node_not_ready', 'scheduling', 'strong', 'nodes not Ready: ' + notReady.join(', '), ['nodes:all']);
}
const nsp = added['namespace-pods'];
if (nsp && Object.keys(nsp.unhealthy_workloads).length >= 2) {
  hint('multiple_workloads_unhealthy', 'unknown', 'weak', 'unhealthy pods in several workloads: ' + Object.keys(nsp.unhealthy_workloads).join(', '), ['namespace_pods:' + incident.namespace]);
}
// Log signals: logs are untrusted text, so only a short matched line is kept and the finding is marked weak.
const LOG_SIGNALS = [
  [/(is not set|missing required|required .{0,40}(not set|missing)|no such file or directory|permission denied)/i, 'log_config_signal', 'config'],
  [/(panic:|fatal error|segmentation fault|unhandled exception)/i, 'log_crash_signal', 'app_error'],
  [/(connection refused|no such host|i\/o timeout|dial tcp)/i, 'log_dependency_signal', 'app_error'],
];
const logSources = [];   // [ref, lines]
for (const key of Object.keys(added)) {
  if (key.startsWith('logs:')) logSources.push(['logs_current:' + key.slice(5), String(added[key].text || '').split('\n')]);
  else if (key.startsWith('logs-previous:')) logSources.push(['logs_previous:' + key.slice(14), String(added[key].text || '').split('\n')]);
  else if (key === 'loki:app-logs') logSources.push(['loki_logs:app-logs', (added[key].entries || []).map((e) => e.line)]);
}
for (const [ref, lines] of logSources) {
  for (const [re, code, cat] of LOG_SIGNALS) {
    const line = lines.slice().reverse().find((l) => re.test(l));
    if (line) { hint(code, cat, 'weak', redactText(line).slice(0, 200), [ref]); break; }
  }
}

// most specific first: strong before weak, then in the order found; drop exact duplicates
const seen = new Set();
const ordered = hints.filter((h) => { const k = h.code + '|' + h.detail; if (seen.has(k)) return false; seen.add(k); return true; })
  .sort((a, b) => (a.strength === b.strength ? 0 : a.strength === 'strong' ? -1 : 1));
// A recent rollout that changed the image (or a rollout that never finished), with an earlier revision to go back to, is the cause
// worth acting on, ahead of the crash it produced: rolling back fixes it, a restart only brings the same broken revision back.
const stalledRollout = hints.some((h) => h.code === 'progress_deadline_exceeded');
if (rollback.available && (rolloutChanged || stalledRollout) && ordered.length && ordered[0].category === 'app_error') {
  const i = ordered.findIndex((h) => h.category === 'deployment' && h.strength === 'strong');
  if (i > 0) ordered.unshift(ordered.splice(i, 1)[0]);
}
const likely = ordered.length ? ordered[0].category : 'unknown';

// ------------------------------------------------------------------ finish: redact, cap size, add the hints row
const out = [];
for (const row of rows) {
  let payload = redactDeep(row.payload);
  const size = JSON.stringify(payload).length;
  if (size > MAX_PAYLOAD_CHARS) payload = { ref: payload.ref, truncated: true, original_chars: size, preview: JSON.stringify(payload).slice(0, 4000) };
  out.push({ source: row.source, kind: row.kind, payload, redacted: true });
}
out.push({ source: 'other', kind: 'hints', payload: redactDeep({ likely_category: likely, hints: ordered, rollback }), redacted: true });

return [{
  json: {
    incident_id: incident.incident_id,
    rows: out,
    hints: ordered,
    likely_category: likely,
    partial: errors.length > 0,
    errors,
    event_detail: { alert_type: incident.alert_type, partial: errors.length > 0, likely_category: likely,
                    hint_codes: ordered.map((h) => h.code), error_count: errors.length },
  },
}];
