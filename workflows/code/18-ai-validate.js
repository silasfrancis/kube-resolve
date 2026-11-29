// Code node "Validate"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 04 ai-analyze, after the node "Gemini chain". Turns the model's text into a checked analysis, or says why not.
// Input : the chain's output (the text is in `text`, or `output`, or `response.text`) and the node "Build prompt".
// Output: ONE item { incident_id, run, status, reason, row }. status is 'valid' or 'invalid'; `row` is the ai_analyses row for
//         the Postgres node "Save analysis" (one JSON parameter). An answer that fails any check is stored as 'invalid' and
//         ignored by policy. It checks the answer against the analysis structure (diagnosis, category, confidence, evidence_refs, proposed_action, params, reasoning_summary) and that every evidence ref was in the prompt.
const CATEGORIES = ['app_error', 'config', 'scheduling', 'storage', 'cpu', 'memory', 'deployment', 'unknown'];
const CONFIDENCES = ['high', 'medium', 'low'];
const ACTIONS = ['none', 'restart', 'scale', 'rollback', 'diagnostic_job'];
const FIELDS = ['diagnosis', 'category', 'confidence', 'evidence_refs', 'proposed_action', 'params', 'reasoning_summary'];
const MAX_DIAGNOSIS = 500;
const MAX_SUMMARY = 800;
const MAX_REFS = 12;

const base = $('Build prompt').first().json;
const resp = $input.first().json;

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
const clean = (s) => redact(String(s)).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');   // control characters out
function redactDeep(v, depth = 0) {
  if (depth > 6) return null;
  if (typeof v === 'string') return redact(v);
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, depth + 1));
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = redactDeep(v[k], depth + 1); return o; }
  return v;
}

// ------------------------------------------------------------------ find the JSON in the model's answer
function textOf(r) {
  if (r === null || r === undefined) return null;
  if (typeof r === 'string') return r;
  if (typeof r.text === 'string') return r.text;
  if (typeof r.output === 'string') return r.output;
  if (r.output && typeof r.output === 'object') return JSON.stringify(r.output);
  if (r.response && typeof r.response.text === 'string') return r.response.text;
  if (typeof r.content === 'string') return r.content;
  return null;
}
function parse(text) {
  let t = String(text).trim();
  const fence = /^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?```$/.exec(t);
  if (fence) t = fence[1].trim();
  try { return JSON.parse(t); } catch (e) { /* try the outermost braces */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* fall through */ } }
  return undefined;
}

// ------------------------------------------------------------------ checks
const errors = [];
const bad = (code, field, detail) => errors.push({ code, field, detail });
const allowed = new Set(base.allowed_refs || []);
const raw = textOf(resp);
const doc = raw === null ? undefined : parse(raw);
let output = null;

if (doc === undefined) {
  bad('invalid_json', null, raw === null ? 'the chain returned no text' : 'the answer is not a JSON object');
} else if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
  bad('not_an_object', null, 'the answer must be one JSON object');
} else {
  output = doc;
  for (const k of Object.keys(doc)) if (!FIELDS.includes(k)) bad('unexpected_field', k, `${k} is not part of the schema`);
  for (const k of FIELDS) if (!(k in doc)) bad('missing_field', k, `${k} is required`);

  const text = (k, max) => {
    if (!(k in doc)) return;
    if (typeof doc[k] !== 'string') return bad('bad_type', k, `${k} must be a string`);
    if (doc[k].trim() === '') return bad('empty', k, `${k} must not be empty`);
    if (doc[k].length > max) bad('too_long', k, `${k} has ${doc[k].length} characters, the limit is ${max}`);
  };
  text('diagnosis', MAX_DIAGNOSIS);
  text('reasoning_summary', MAX_SUMMARY);
  const choice = (k, list) => { if (k in doc && !list.includes(doc[k])) bad('bad_enum', k, `${k} must be one of ${list.join(', ')}`); };
  choice('category', CATEGORIES);
  choice('confidence', CONFIDENCES);
  choice('proposed_action', ACTIONS);

  const refs = doc.evidence_refs;
  if ('evidence_refs' in doc) {
    if (!Array.isArray(refs)) bad('bad_type', 'evidence_refs', 'evidence_refs must be an array');
    else {
      if (refs.length > MAX_REFS) bad('too_many', 'evidence_refs', `at most ${MAX_REFS} refs`);
      if (new Set(refs).size !== refs.length) bad('duplicate_ref', 'evidence_refs', 'refs must be unique');
      for (const r of refs) {
        if (typeof r !== 'string' || !/^ev_[0-9]{1,18}$/.test(r)) bad('bad_ref', 'evidence_refs', 'a ref must look like ev_12');
        else if (!allowed.has(r)) bad('unknown_evidence_ref', 'evidence_refs', `${r} was not in the evidence that was sent`);
      }
      if (refs.length === 0 && (doc.category !== 'unknown' || doc.confidence !== 'low')) {
        bad('unsupported_claim', 'evidence_refs', 'without any evidence ref the category must be unknown and the confidence low');
      }
    }
  }

  if ('params' in doc) {
    const p = doc.params;
    if (p === null || typeof p !== 'object' || Array.isArray(p)) bad('bad_type', 'params', 'params must be an object');
    else {
      for (const k of Object.keys(p)) if (k !== 'replicas') bad('bad_params', 'params', `${k} is not an allowed parameter`);
      if (doc.proposed_action === 'scale') {
        if (!Number.isInteger(p.replicas) || p.replicas < 1 || p.replicas > 50) bad('bad_params', 'params', 'scale needs params.replicas, a whole number from 1 to 50');
      } else if (Object.keys(p).length) bad('bad_params', 'params', `params must be {} for ${doc.proposed_action}`);
    }
  }
}

const status = errors.length ? 'invalid' : 'valid';
let stored = null;
if (output) stored = redactDeep(output);
if (stored && typeof stored.diagnosis === 'string') stored.diagnosis = clean(stored.diagnosis);
if (stored && typeof stored.reasoning_summary === 'string') stored.reasoning_summary = clean(stored.reasoning_summary);
const keep = (status === 'invalid' && doc === undefined) ? { errors, raw: redact(String(raw ?? '')).slice(0, 1500) } : errors;

return [{
  json: {
    incident_id: base.incident_id, run: true, status, reason: status === 'valid' ? null : 'invalid_output',
    row: {
      incident_id: base.incident_id, prompt_version: base.prompt_version, model: base.model, evidence_ids: base.evidence_ids,
      output: stored, validation_status: status, validation_errors: status === 'valid' ? null : keep,
      latency_ms: Math.max(0, Date.now() - Number(base.started_ms || Date.now())),
    },
  },
}];
