// Code node "Build Slack message"  |  Mode: Run Once for Each Item  |  Language: JavaScript
// Input : the incident row from the Postgres "Load incident" node, plus message_type from the workflow trigger.
// Output: channel, text (fallback), blocks_json (a JSON string {"blocks": [...]} for the Slack node's Blocks field), update (bool).
// Builds the Slack message (use it with sql/notify-load.sql). Sections: Observed, Evidence (the deterministic hints
// that 03 diagnose stored), Decision (what 05 policy decided and why) and Action (what 08 remediate did).
// Approval: while an approval is pending the message carries Approve and Reject buttons (action ids kr_approve and
// kr_reject, value `<approval id>:<incident id>`; 07 approval-callback reads them); afterwards it says who decided.
// AI: its own section, separate from the evidence, always labelled as unverified. When the model could not be used the
// message says so and the deterministic findings above are all there is.
const S = $('Settings').first().json.data;   // workflow 17 settings (the node in this workflow must be named Settings)
const SLACK_CHANNEL_ID = S.slack.alerts_channel_id;
const GRAFANA_URL = S.urls.grafana_public;

const i = $input.item.json;
// new_thread (workflow input, optional): 18 thread-sync sets it to start a NEW top-level message for an incident whose thread got old.
const FRESH = $('Execute Workflow Trigger').first().json.new_thread === true;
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
// AI hypothesis: what the model thought, clearly apart from the observed evidence. Never trusted as fact.
let an = i.ai;
if (typeof an === 'string') { try { an = JSON.parse(an); } catch (e) { an = null; } }
const REASONS = { rate_limited: 'rate limited by Gemini', rate_limited_local: 'the local call limit was reached', timeout: 'Gemini timed out',
  auth_error: 'the Gemini credential was refused', provider_unavailable: 'Gemini was unavailable', provider_error: 'Gemini returned an error' };
let aiContext = 'AI analysis not run yet';
if (an && an.status === 'valid' && an.output && typeof an.output === 'object') {
  const o = an.output;
  const refs = Array.isArray(o.evidence_refs) && o.evidence_refs.length ? `\nBased on: ${o.evidence_refs.slice(0, 8).map((r) => esc(r)).join(', ')}` : '';
  const suggest = o.proposed_action && o.proposed_action !== 'none' ? `\nSuggests: ${esc(o.proposed_action)} (policy decides, the AI never acts)` : '\nSuggests: no action';
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: (`*AI hypothesis* (${esc(an.model)}, not verified)\n${esc(o.diagnosis).slice(0, 500)}\n` +
    `Category: ${esc(o.category)}, confidence: ${esc(o.confidence)}${suggest}${refs}\n_${esc(o.reasoning_summary).slice(0, 600)}_`).slice(0, 2900) } });
  aiContext = `AI: ${esc(o.category)}, ${esc(o.confidence)} confidence`;
} else if (an && an.status === 'unavailable') {
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*AI hypothesis*\nNot available (${esc(REASONS[an.reason] || 'the analysis could not be made')}). The findings above come from direct checks only.` } });
  aiContext = 'AI unavailable';
} else if (an && an.status === 'invalid') {
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: '*AI hypothesis*\nThe AI answer failed validation and was not used. The findings above come from direct checks only.' } });
  aiContext = 'AI answer rejected';
}
// Decision: the policy's answer and, when it said no, every reason.
let dp = i.decision;
if (typeof dp === 'string') { try { dp = JSON.parse(dp); } catch (e) { dp = null; } }
if (dp && dp.decision) {
  const WORDS = { auto_remediate: 'automatic action allowed', needs_approval: 'needs approval', notify_only: 'notify only', escalate: 'escalated to a human' };
  const act = dp.action ? ` (${esc(dp.action)}${dp.dry_run ? ', dry run' : ''})` : '';
  const why = Array.isArray(dp.reasons) ? dp.reasons.slice(0, 3).map((r) => `\n\u2022 \`${esc(r.code)}\`: ${esc(r.detail).slice(0, 200)}`).join('') : '';
  const notes = Array.isArray(dp.notes) ? dp.notes.slice(0, 2).map((r) => `\n\u2022 \`${esc(r.code)}\`: ${esc(r.detail).slice(0, 200)}`).join('') : '';
  const from = dp.source === 'ai' && dp.action ? ' (proposed by the AI)' : '';
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Decision*\n${esc(WORDS[dp.decision] || dp.decision)}${act}${from}${why}${notes}`.slice(0, 2900) } });
}
// Approval: buttons while pending, then who decided (or that it expired). The message is rebuilt from the database every time,
// so it always shows the current state, whoever clicked.
let ap = i.approval;
if (typeof ap === 'string') { try { ap = JSON.parse(ap); } catch (e) { ap = null; } }
const when = (x) => (x ? new Date(x).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'unknown');
const user = (id) => (/^[UW][A-Z0-9]+$/.test(String(id)) ? `<@${id}>` : esc(id));
let approvalText = '';
if (ap && ap.id) {
  const what = `${esc(ap.action_type)} on ${esc(i.workload)}${dp && dp.dry_run ? ' (dry run: nothing will be changed)' : ''}`;
  if (ap.status === 'pending' && i.status === 'awaiting_approval') {
    approvalText = `approval needed for ${ap.action_type}`;
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Approval needed*\n${what}\nExpires ${when(ap.expires_at)}. Only people on the approver list can decide.` } });
    const value = `${ap.id}:${i.id}`;
    blocks.push({
      type: 'actions',
      block_id: `kr_approval_${ap.id}`,
      elements: [
        { type: 'button', style: 'primary', action_id: 'kr_approve', value, text: { type: 'plain_text', text: 'Approve' },
          confirm: { title: { type: 'plain_text', text: 'Approve this action?' },
            text: { type: 'mrkdwn', text: `${what} on incident #${i.id}` },
            confirm: { type: 'plain_text', text: 'Approve' }, deny: { type: 'plain_text', text: 'Cancel' } } },
        { type: 'button', style: 'danger', action_id: 'kr_reject', value, text: { type: 'plain_text', text: 'Reject' } },
      ],
    });
  } else if (ap.status === 'approved') {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Approval*\nApproved by ${user(ap.decided_by)} at ${when(ap.decided_at)}: ${what}` } });
  } else if (ap.status === 'rejected') {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Approval*\nRejected by ${user(ap.decided_by)} at ${when(ap.decided_at)}. Nothing was changed.` } });
  } else if (ap.status === 'expired') {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Approval*\nExpired at ${when(ap.expires_at)} without a decision. A person has to look at this incident.` } });
  }
} else if (dp && dp.decision === 'needs_approval' && i.status !== 'awaiting_approval') {
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: '*Approval*\nCould not be requested (see the incident timeline for the reason).' } });
}
// Action: what was actually done.
let la = i.last_action;
if (typeof la === 'string') { try { la = JSON.parse(la); } catch (e) { la = null; } }
if (la && la.action_type) {
  const dry = la.dry_run ? ' (dry run, nothing was changed)' : '';
  const skipped = la.skipped_reason ? `: ${esc(la.skipped_reason)}` : '';
  blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `*Action*\n${esc(la.action_type)} ${esc(la.status)}${skipped}${dry}` } });
}
// without an analysis, the policy decision says why there is none (off in policy, or never run)
if (!an && dp && dp.ai) aiContext = dp.ai.status === 'off' ? 'AI off' : dp.ai.status === 'not_run' ? 'AI did not run' : aiContext;
if (FRESH) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `:arrow_heading_up: New thread for this incident: the earlier history is in the previous thread (threads start fresh every ${S.slack.thread_hours} hours).` }] });
blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `<${GRAFANA_URL}|Grafana> | cluster ${esc(i.cluster)} | ${aiContext}` }] });

return {
  json: {
    incident_id: i.id,
    channel: i.slack_channel || SLACK_CHANNEL_ID,
    text: `${i.severity}: ${i.alert_type} on ${i.workload} (${i.namespace}), incident #${i.id}${approvalText ? ', ' + approvalText : ''}`,
    blocks_json: JSON.stringify({ blocks }),   // the Slack node's Blocks field needs an object with a `blocks` key; a bare array is ignored and only the text is sent
    update: Boolean(i.slack_message_ts) && !FRESH,
    ts: i.slack_message_ts || null,
  },
};
