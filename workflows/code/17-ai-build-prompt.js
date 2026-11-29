// Code node "Build prompt"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 04 ai-analyze. Decides whether the model is called at all, and builds what it is sent.
// Input : node "Load context" (sql/ai-context.sql: the incident, its evidence rows from the newest diagnose run,
//         recent call counts, the newest valid analysis) and the policy from node "Config" (workflow 13).
// Output: ONE item. Always { incident_id, run, status, reason, row }.
//   run true : also system, user, evidence_ids, allowed_refs, omitted, prompt_version, model, started_ms (the model is called next)
//   run false: nothing is sent to Gemini. `row` is the ai_analyses row to store (a call limit was reached) or null (nothing to store).
// Safety: the evidence was redacted by 03 diagnose already; it is redacted AGAIN here with the same rules (keep the two lists identical). Log text is untrusted: it is wrapped in <untrusted_logs> tags with every "<" escaped, so a
// log line cannot close the tag. Nothing here talks to the network.
// The system prompt is not in this snippet: it is the field `diagnose` of the Edit Fields node "Prompt" in front of this node, so it
// can be changed in n8n without touching the code. The prompt version below must be changed together with it.
const MIN_EVIDENCE_CHARS = 3000;

const PROMPT_VERSION = 'diagnose-v1';
const SYSTEM_PROMPT = String((($('Prompt').first() || {}).json || {}).diagnose || '').trim();

const ctx = $('Load context').first().json;
let cfg = {};
try { cfg = (($('Config').first().json || {}).data || {}).policy || {}; } catch (e) { cfg = {}; }
const ai = cfg.ai;
const incidentId = Number(ctx.incident_id);

// ------------------------------------------------------------------ redaction (same list as 7-diagnose-evidence.js)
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
const redact = (s) => { let out = String(s); for (const [re, rep] of RULES) out = out.replace(re, rep); return out; };
const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const safe = (s) => String(s ?? '').replace(/[^A-Za-z0-9._\-\/: ]/g, '?').slice(0, 120);   // incident labels come from alerts

// ------------------------------------------------------------------ results that do not call the model
const stop = (status, reason, row, extra) => [{ json: Object.assign({ incident_id: incidentId, run: false, status, reason, row: row || null }, extra || {}) }];

if (!ai || ai.enabled !== true) return stop('skipped', 'disabled');

let rows = ctx.evidence;
if (typeof rows === 'string') { try { rows = JSON.parse(rows); } catch (e) { rows = []; } }
rows = Array.isArray(rows) ? rows : [];
if (rows.length === 0) return stop('skipped', 'no_evidence');

// ------------------------------------------------------------------ choose and render the evidence (most useful first, logs last)
const PRIORITY = { hints: 0, pod_status: 1, collection_error: 2, events: 3, deployment: 4, replicasets: 5, pvc: 6, nodes: 7,
  namespace_pods: 8, metric: 9, logs_previous: 10, logs_current: 11, loki_logs: 12 };
const prio = (k) => (PRIORITY[k] !== undefined ? PRIORITY[k] : 13);
const isLog = (k) => k === 'logs_previous' || k === 'logs_current' || k === 'loki_logs';
const budget = Math.max(MIN_EVIDENCE_CHARS, Number(ai.max_evidence_chars) || 24000);

function renderLogText(r) {
  const p = r.payload || {};
  if (r.kind === 'loki_logs') return (p.entries || []).map((e) => `${e.ts} ${e.pod || ''} ${e.line}`).join('\n');
  return String(p.text || '');
}
function renderHead(r) { return `id="ev_${r.id}" kind="${safe(r.kind)}" source="${safe(r.source)}" ref="${safe((r.payload || {}).ref)}"`; }
function renderPlain(r) {
  const body = redact(JSON.stringify(r.payload ?? {})).replace(/</g, '\\u003c');
  return `<evidence ${renderHead(r)}>\n${body}\n</evidence>`;
}
function renderLog(r, maxChars) {
  let text = redact(renderLogText(r));
  let note = '';
  const overhead = 120;
  if (text.length > maxChars - overhead) { text = text.slice(text.length - Math.max(0, maxChars - overhead)); note = ' (older lines cut)'; }
  return `<untrusted_logs ${renderHead(r)}>${note}\n${escapeText(text)}\n</untrusted_logs>`;
}

const ordered = rows.slice().sort((a, b) => prio(a.kind) - prio(b.kind) || Number(a.id) - Number(b.id));
const parts = [];
const included = [];
const omitted = [];
let used = 0;
for (const r of ordered) {
  let text = isLog(r.kind) ? renderLog(r, Number.MAX_SAFE_INTEGER) : renderPlain(r);
  if (used + text.length > budget) {
    const room = budget - used;
    if (isLog(r.kind) && room >= 600) text = renderLog(r, room);
    else { omitted.push(`ev_${r.id}`); continue; }
  }
  parts.push(text);
  included.push(Number(r.id));
  used += text.length;
}
if (included.length === 0) return stop('skipped', 'no_evidence');
included.sort((a, b) => a - b);
const allowedRefs = included.map((id) => `ev_${id}`);

// ------------------------------------------------------------------ do not ask twice for the same evidence
let last = ctx.last_valid;
if (typeof last === 'string') { try { last = JSON.parse(last); } catch (e) { last = null; } }
if (last && Array.isArray(last.evidence_ids) &&
    last.evidence_ids.length === included.length && last.evidence_ids.map(Number).sort((a, b) => a - b).every((v, i) => v === included[i])) {
  return stop('skipped', 'already_analyzed', null, { existing_analysis_id: last.id });
}

// ------------------------------------------------------------------ call limits (counted in the database, so they hold across incidents)
const limited = (why) => stop('unavailable', 'rate_limited_local', {
  incident_id: incidentId, prompt_version: PROMPT_VERSION, model: ai.model, evidence_ids: included, output: null,
  validation_status: 'unavailable', validation_errors: { reason: 'rate_limited_local', message: why }, latency_ms: null,
});
if (Number(ctx.calls_last_minute) >= Number(ai.max_calls_per_minute)) return limited(`${ctx.calls_last_minute} calls in the last minute, limit ${ai.max_calls_per_minute}`);
if (Number(ctx.calls_last_day) >= Number(ai.max_calls_per_day)) return limited(`${ctx.calls_last_day} calls in the last 24 hours, limit ${ai.max_calls_per_day}`);

// ------------------------------------------------------------------ the message
const started = ctx.started_at ? new Date(ctx.started_at).toISOString() : 'unknown';
const header = [
  'INCIDENT',
  `id: ${incidentId}`,
  `alert type: ${safe(ctx.alert_type)}`,
  `workload: ${safe(ctx.workload)} (namespace ${safe(ctx.namespace)}, cluster ${safe(ctx.cluster)})`,
  `severity: ${safe(ctx.severity)}`,
  `started: ${started}`,
];
if (omitted.length) header.push(`note: ${omitted.length} evidence item(s) were left out because of the size limit (${omitted.join(', ')})`);
const user = `${header.join('\n')}\n\nEVIDENCE\n${parts.join('\n')}\n\nAnswer now with the JSON object only.`;

if (!SYSTEM_PROMPT) throw new Error('the Prompt node has no `diagnose` text');

return [{
  json: {
    incident_id: incidentId, run: true, status: 'pending', reason: null, row: null,
    prompt_version: PROMPT_VERSION, model: ai.model, system: SYSTEM_PROMPT, user,
    evidence_ids: included, allowed_refs: allowedRefs, omitted, started_ms: Date.now(),
  },
}];
