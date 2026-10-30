// Code node "Build Slack message"  |  Mode: Run Once for Each Item  |  Language: JavaScript
// Input : the incident row from the Postgres "Load incident" node, plus message_type from the workflow trigger.
// Output: channel, text (fallback), blocks_json (a string for the Slack node's Blocks field), update (bool).
// Builds the Slack message (use it with sql/notify-load.sql). Includes an "Evidence" section built from
// the deterministic hints that 03 diagnose-* stored. The AI section stays a placeholder until Phase 6.
// Approval and result messages are added in Phases 4-5.
const SLACK_CHANNEL_ID = 'C0000000000';        // REPLACE with the channel ID (not the name); later from workflow 13
const GRAFANA_URL = 'http://localhost:3000';   // REPLACE; reach Grafana by port-forward unless you expose it

const i = $input.item.json;
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const EMOJI = { critical: ':red_circle:', warning: ':large_orange_circle:', info: ':large_blue_circle:' };

const prefix = EMOJI[i.severity] ? EMOJI[i.severity] + ' ' : '';
const title = `${prefix}${i.alert_type}: ${i.workload}`.slice(0, 150);   // header text limit is 150 characters
const started = i.started_at ? new Date(i.started_at).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : 'unknown';
const reopened = Number(i.reopen_count) > 0 ? ` (reopened ${i.reopen_count}x)` : '';

const blocks = [
  { type: 'header', text: { type: 'plain_text', text: title, emoji: true } },
  {
    type: 'section',
    fields: [
      { type: 'mrkdwn', text: `*Namespace*\n${esc(i.namespace)}` },
      { type: 'mrkdwn', text: `*Workload*\n${esc(i.workload)}` },
      { type: 'mrkdwn', text: `*Severity*\n${esc(i.severity)}` },
      { type: 'mrkdwn', text: `*Status*\n${esc(i.status)}${reopened}` },
      { type: 'mrkdwn', text: `*Started*\n${started}` },
      { type: 'mrkdwn', text: `*Incident*\n#${esc(i.id)}` },
    ],
  },
  { type: 'section', text: { type: 'mrkdwn', text: `*Observed*\n${esc(i.summary || 'No summary on the alert')}` } },
];

// Evidence: what the diagnose step found, read from the cluster (not from a model).
let hp = i.hints;
if (typeof hp === 'string') { try { hp = JSON.parse(hp); } catch (e) { hp = null; } }
const hints = (hp && Array.isArray(hp.hints)) ? hp.hints : [];
if (hints.length) {
  const lines = hints.slice(0, 5).map((h) => `\u2022 \`${esc(h.code)}\`: ${esc(h.detail).slice(0, 220)}`);
  const more = hints.length > 5 ? `\n_and ${hints.length - 5} more in the incident record_` : '';
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Evidence* (likely category: ${esc(hp.likely_category)})\n${lines.join('\n')}${more}`.slice(0, 2900) } });
} else if (Number(i.evidence_count) > 0) {
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Evidence*\nCollected (${esc(i.evidence_count)} items), but nothing conclusive was found.` } });
} else if (i.status === 'investigating') {
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: '*Evidence*\nInvestigating...' } });
}
blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `<${GRAFANA_URL}|Grafana> | cluster ${esc(i.cluster)} | AI analysis not run yet` }] });

return {
  json: {
    incident_id: i.id,
    channel: i.slack_channel || SLACK_CHANNEL_ID,
    text: `${i.severity}: ${i.alert_type} on ${i.workload} (${i.namespace}), incident #${i.id}`,
    blocks_json: JSON.stringify(blocks),
    update: Boolean(i.slack_message_ts),
    ts: i.slack_message_ts || null,
  },
};
