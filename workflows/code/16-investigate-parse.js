// Code node "Parse command"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 15 slack-investigate, after the signature was verified. A slash command arrives as a normal form body
// (command, text, user_id, user_name, channel_id, response_url ...).
// Usage: /investigate <namespace>/<deployment> [alert type]
// Input : node "Raw body to text" (property `data`). Tests may add a node "Execute Workflow Trigger" with a `now` ISO string.
// Output: one item. ok true: the same record shape 01 ingest builds (fingerprint_input, status 'firing', cluster,
//         namespace, workload, alert_type, severity 'info', source 'slack', group_key, summary, starts_at, pods [],
//         labels, workload_resolved, reopen_window_minutes) plus `slack` { user_id, user_name, channel_id,
//         response_url }. The Crypto node after this one hashes fingerprint_input (SHA256, hex) into "fingerprint",
//         exactly like 01 ingest. ok false: `usage` is the text to show the person.
// The alert type is optional and defaults to DeploymentUnavailable, the type whose diagnosis needs no pod names.
// PVCPending is not offered: it needs a pvc workload, and this command takes Deployments only.
const S = $('Settings').first().json.data;   // workflow 17 settings (the node in this workflow must be named Settings)
const CLUSTER = S.cluster.name;
const REOPEN_WINDOW_MINUTES = S.incident.reopen_window_minutes;
const TYPES = ['DeploymentUnavailable', 'CrashLoopBackOff', 'ImagePullBackOff', 'OOMKilled', 'PodPending', 'HighCPU'];
const USAGE = 'Usage: `/investigate <namespace>/<deployment> [alert type]`, for example `/investigate workloads/chaos-app`. ' +
  `Alert type is one of ${TYPES.join(', ')} (default ${TYPES[0]}).`;

const raw = String($('Raw body to text').first().json.data ?? '');
const decode = (x) => { try { return decodeURIComponent(String(x).replace(/\+/g, ' ')); } catch (e) { return ''; } };
const form = {};
for (const pair of raw.split('&')) {
  if (!pair) continue;
  const at = pair.indexOf('=');
  form[decode(at < 0 ? pair : pair.slice(0, at))] = decode(at < 0 ? '' : pair.slice(at + 1));
}
const slack = {
  user_id: form.user_id || '',
  user_name: String(form.user_name || form.user_id || 'unknown').slice(0, 80),
  channel_id: form.channel_id || null,
  response_url: String(form.response_url || '').startsWith('https://hooks.slack.com/') ? form.response_url : null,
};
const refuse = (usage) => [{ json: { ok: false, usage, slack } }];

if (!/^[UW][A-Z0-9]{2,}$/.test(slack.user_id)) return refuse('Could not tell who sent this command.');
const parts = String(form.text || '').trim().split(/\s+/).filter(Boolean);
if (parts.length < 1 || parts.length > 2) return refuse(USAGE);
const m = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)$/.exec(parts[0]);
if (!m) return refuse(`\`${parts[0].slice(0, 80)}\` is not <namespace>/<deployment> (lowercase letters, digits and dashes). ${USAGE}`);
const type = parts[1] || TYPES[0];
if (!TYPES.includes(type)) return refuse(`Unknown alert type \`${type.slice(0, 40)}\`. ${USAGE}`);

const namespace = m[1];
const workload = `deployment/${m[3]}`;
let now;   // only tests pass a clock; this workflow starts from a Webhook, so the trigger node may not exist
try { now = $('Execute Workflow Trigger').first().json.now; } catch (e) { now = undefined; }
return [{
  json: {
    ok: true,
    fingerprint_input: [CLUSTER, namespace, workload, type].join('|'),
    status: 'firing',
    cluster: CLUSTER,
    namespace,
    workload,
    alert_type: type,
    severity: 'info',
    source: 'slack',
    group_key: null,
    summary: `Manual investigation requested by ${slack.user_name} (${slack.user_id}) with /investigate`,
    starts_at: now ? new Date(Date.parse(now)).toISOString() : new Date().toISOString(),
    pods: [],
    labels: { requested_by: slack.user_id, command: '/investigate' },
    workload_resolved: true,
    reopen_window_minutes: REOPEN_WINDOW_MINUTES,
    slack,
  },
}];
