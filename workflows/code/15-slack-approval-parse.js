// Code node "Parse click"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 07 approval-callback, after the signature was verified. Slack sends an interactivity request as a form body
// with ONE field, `payload`, holding JSON (a slash command is different: see 16-investigate-parse.js).
// Input : node "Raw body to text" (property `data` = the raw request body).
// Output: one item { ok, error, decision, approval_id, incident_id, user_id, user_name, channel_id, message_ts,
//         response_url }. decision is 'approve' or 'reject'. A request that is signed but not a click on one of our
//         two buttons gets ok false and an error code; 07 then ends quietly.
// The button value is `<approval id>:<incident id>`, both numbers; anything else is refused. response_url is only kept
// when it points at hooks.slack.com (07 posts a private reply there).
const raw = String($('Raw body to text').first().json.data ?? '');
const decode = (x) => { try { return decodeURIComponent(String(x).replace(/\+/g, ' ')); } catch (e) { return ''; } };
const form = {};
for (const pair of raw.split('&')) {
  if (!pair) continue;
  const at = pair.indexOf('=');
  form[decode(at < 0 ? pair : pair.slice(0, at))] = decode(at < 0 ? '' : pair.slice(at + 1));
}
const fail = (error) => [{ json: { ok: false, error } }];

if (!form.payload) return fail('no_payload');
let p;
try { p = JSON.parse(form.payload); } catch (e) { return fail('bad_json'); }
if (!p || p.type !== 'block_actions') return fail('not_block_actions');
const a = Array.isArray(p.actions) && p.actions.length === 1 ? p.actions[0] : null;
if (!a) return fail('no_action');
const decision = { kr_approve: 'approve', kr_reject: 'reject' }[a.action_id];
if (!decision) return fail('unknown_action');
const m = /^(\d{1,12}):(\d{1,12})$/.exec(String(a.value ?? ''));
if (!m) return fail('bad_value');
const user = p.user || {};
if (!/^[UW][A-Z0-9]{2,}$/.test(String(user.id ?? ''))) return fail('bad_user');
const url = String(p.response_url ?? '');

return [{
  json: {
    ok: true,
    error: null,
    decision,
    approval_id: Number(m[1]),
    incident_id: Number(m[2]),
    user_id: user.id,
    user_name: String(user.username || user.name || user.id).slice(0, 80),
    channel_id: (p.channel && p.channel.id) || (p.container && p.container.channel_id) || null,
    message_ts: (p.message && p.message.ts) || (p.container && p.container.message_ts) || null,
    response_url: url.startsWith('https://hooks.slack.com/') ? url : null,
  },
}];
