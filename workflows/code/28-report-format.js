// Code node "Build report"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Workflow 12 reporting. Input: the one row from `Load summary` (workflows/sql/report-summary.sql), read by node name
// because the node `Settings` (workflow 17) sits in between. Output: one item { text } for the Slack node.
// Plain Slack mrkdwn, no Gemini: the report spends no AI quota.
const r = $('Load summary').first().json;
const S = $('Settings').first().json.data;

const n = (v) => Number(v || 0);
const dur = (v) => {
  if (v === null || v === undefined || v === '') return 'n/a';
  const s = Math.round(Number(v));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};
const days = n(r.days);
const title = days === 1 ? 'daily summary (last 24 hours)' : days === 7 ? 'weekly summary (last 7 days)' : `summary (last ${days} days)`;

let top = r.top_alerts;
if (typeof top === 'string') { try { top = JSON.parse(top); } catch (e) { top = []; } }
top = Array.isArray(top) ? top : [];

const lines = [
  `*KubeResolve ${title}*`,
  `Incidents: ${n(r.incidents)} (${n(r.resolved)} resolved, ${n(r.escalated)} escalated). Open now: ${n(r.open_now)}, waiting for approval now: ${n(r.awaiting_approval_now)}`,
  `Average time to notify: ${dur(r.mtta_seconds)}. Average time to resolve: ${dur(r.mttr_seconds)}`,
  `Actions (real): ${n(r.actions_succeeded)} succeeded, ${n(r.actions_failed)} failed. Dry runs: ${n(r.actions_dry_run)}. Stopped by a guard: ${n(r.actions_skipped)}`,
  `AI: ${n(r.ai_attempts)} attempts, ${n(r.ai_failures)} failed`,
  `Workflow errors: ${n(r.workflow_errors)}`,
];
if (top.length) lines.push(`Most frequent alerts: ${top.map((t) => `${t.alert_type} ${n(t.n)}`).join(', ')}`);
lines.push(`<${S.urls.grafana_public}|Grafana>`);

return [{ json: { text: lines.join('\n') } }];
