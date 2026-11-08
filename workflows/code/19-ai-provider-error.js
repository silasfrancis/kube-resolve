// Code node "Provider error"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 04 ai-analyze. Reached from the ERROR output of the node "Gemini chain" (timeout, rate limit, bad key, outage).
// Input : the error item (the message may be in `error`, `error.message` or `message`) and the node "Build prompt".
// Output: ONE item { incident_id, run, status: 'unavailable', reason, row }. The analysis is stored as 'unavailable' so the
//         incident timeline and Slack can say so; the deterministic path (policy, approval, remediation) carries on without it.
const base = $('Build prompt').first().json;
const e = $input.first().json || {};
let msg = e.error;
if (msg && typeof msg === 'object') msg = msg.message || msg.description || JSON.stringify(msg);
msg = String(msg || e.message || 'unknown error');

const RULES = [
  [/\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi, 'Bearer [REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[REDACTED:google-key]'],
  [/([?&](?:key|api_key|apikey)=)[^&\s"']+/gi, '$1[REDACTED]'],
  [/(\b[\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|credential)[\w.-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&"']+)/gi, '$1[REDACTED]'],
];
let text = msg;
for (const [re, rep] of RULES) text = text.replace(re, rep);
text = text.replace(/[\u0000-\u001f]/g, ' ').slice(0, 300);

// order matters: a 429 message often also contains the word "limit"
let reason = 'provider_error';
if (/\b429\b|quota|rate.?limit|RESOURCE_EXHAUSTED|too many requests/i.test(msg)) reason = 'rate_limited';
else if (/timed? ?out|timeout|ETIMEDOUT|ESOCKETTIMEDOUT|ECONNRESET|aborted/i.test(msg)) reason = 'timeout';
else if (/\b40[13]\b|api key|API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED|permission/i.test(msg)) reason = 'auth_error';
else if (/\b5\d\d\b|UNAVAILABLE|overloaded|INTERNAL|bad gateway/i.test(msg)) reason = 'provider_unavailable';

return [{
  json: {
    incident_id: base.incident_id, run: true, status: 'unavailable', reason,
    row: {
      incident_id: base.incident_id, prompt_version: base.prompt_version, model: base.model, evidence_ids: base.evidence_ids,
      output: null, validation_status: 'unavailable', validation_errors: { reason, message: text },
      latency_ms: Math.max(0, Date.now() - Number(base.started_ms || Date.now())),
    },
  },
}];
