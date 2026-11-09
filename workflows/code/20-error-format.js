// Code node "Format error"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 10 error-handler, right after the Error Trigger.
// Input : the Error Trigger item. Normal shape { execution: { id, url, error: { message, stack }, lastNodeExecuted, mode }, workflow: { id, name } };
//         when a trigger fails before any execution exists the shape is { trigger: { error: { message, node }, mode }, workflow }.
// Output: ONE item with the eight values the Postgres node "Record error" needs (error-record.sql) and `text` for Slack.
//         The message is redacted and cut, and the Slack text is escaped, so an error message cannot ping anyone or add a link.
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED:private-key]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[REDACTED:jwt]'],
  [/\bBearer\s+[A-Za-z0-9._~+\/=-]{8,}/gi, 'Bearer [REDACTED]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{8,}/g, '[REDACTED:slack-token]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[REDACTED:google-key]'],
  [/(:\/\/[^\s:@\/]+:)[^\s@\/]+@/g, '$1[REDACTED]@'],
  [/(\b[\w.-]*(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential)[\w.-]*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&"']+)/gi, '$1[REDACTED]'],
];
const redact = (s) => { let out = String(s ?? ''); for (const [re, rep] of RULES) out = out.replace(re, rep); return out; };
const clean = (s, n) => redact(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, n);
const slackText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const d = $input.first().json || {};
const wf = d.workflow || {};
const ex = d.execution || {};
const tr = d.trigger || {};
const err = ex.error || tr.error || {};

const workflowName = clean(wf.name || 'unknown workflow', 200);
const message = clean(err.message || err.description || 'no error message', 1000) || 'no error message';
const lastNode = clean(ex.lastNodeExecuted || (tr.error && tr.error.node && tr.error.node.name) || '', 200);
const mode = clean(ex.mode || tr.mode || '', 40);
const url = /^https?:\/\/[^\s]+$/.test(String(ex.url || '')) ? String(ex.url) : '';

const lines = [
  `:rotating_light: *n8n workflow failed:* ${slackText(workflowName)}`,
  lastNode ? `Last node: ${slackText(lastNode)}` : null,
  `Error: ${slackText(message)}`,
  url ? `Execution: ${url}` : (ex.id ? `Execution id: ${slackText(String(ex.id))}` : 'No execution was created (a trigger failed).'),
  'The incident state lives in Postgres; the escalation timer (11) still covers stuck incidents.',
].filter(Boolean);

return [{ json: {
  workflow_id: clean(wf.id || '', 80),
  workflow_name: workflowName,
  execution_id: clean(ex.id || '', 80),
  execution_url: url,
  last_node: lastNode,
  message,
  mode,
  incident_id: '',
  text: lines.join('\n'),
} }];
