// Code node "Format thread replies"  |  Mode: Run Once for All Items  |  Language: JavaScript
// Input : the rows from the Postgres "Claim events" node (sql/thread-claim.sql), one item per timeline event.
// Output: one item per incident: { incident_id, channel, thread_ts, text, event_ids, broadcast }.
// Turns the timeline of each incident into plain sentences for its Slack thread. Several new events of one incident
// become one reply. Nothing here decides anything: every sentence is a rewording of a row that already exists.
// `broadcast` is true when a reply is something a person must act on (escalated, action failed); the Slack node
// ignores it unless you wire it to "also send to the channel".

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cut = (v, n) => { const s = String(v ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const words = (code) => String(code || '').replace(/_/g, ' ');
const at = (iso) => {
  const t = new Date(iso);
  const unix = Math.floor(t.getTime() / 1000);
  return `<!date^${unix}^{time_secs}|${t.toISOString().slice(11, 19)} UTC>`;
};
const mins = (secs) => (secs == null || isNaN(secs) ? null : Math.max(1, Math.round(Number(secs) / 60)));
const mention = (id) => (/^[UW][A-Z0-9]+$/.test(String(id || '')) ? `<@${id}>` : esc(id || 'someone'));

// why an action was refused, in words (action-request.sql skipped_reason)
const SKIP = {
  not_allowlisted: 'this workload is not on the allowlist',
  action_disabled: 'this action is switched off in the policy',
  kill_switch: 'the kill switch is on',
  max_attempts: 'the maximum number of attempts was reached',
  cooldown: 'the cooldown after the last action has not passed',
  incident_not_open: 'the incident is no longer open',
  approval_invalid: 'the approval is missing, expired or already used',
  bad_params: 'the action parameters are not valid',
  no_previous_revision: 'there is no earlier revision to roll back to',
  rollout_too_old: 'the current revision is older than the policy allows, so it is probably not a bad rollout',
  no_scale_change: 'the replica count would not change',
  replicas_out_of_bounds: 'the new replica count is outside the allowed range',
  step_too_large: 'the change is larger than one step',
};
// why a person's click was refused (approval-decide.sql refused_reason)
const REFUSED = {
  not_authorized: 'is not on the approver list',
  already_decided: 'clicked, but the approval was already decided',
  expired: 'clicked, but the approval had expired',
  incident_not_waiting: 'clicked, but the incident is not waiting for approval',
  unknown_approval: 'clicked an approval that does not exist',
  bad_decision: 'sent a decision that is not valid',
};
const checkNames = (checks) => {
  if (!checks || typeof checks !== 'object') return [];
  return Object.entries(checks).filter(([, v]) => v === false).map(([k]) => words(k));
};

// one timeline event -> { icon, text, broadcast? } or null (nothing to say)
function describe(e) {
  const d = e.detail || {};
  const act = d.action_type ? esc(d.action_type) : 'action';

  if (e.event_type === 'alert_update') {
    if (d.alert_status === 'resolved') return { icon: ':white_check_mark:', text: 'Alertmanager reports the alert has cleared.' };
    return { icon: ':bell:', text: `The alert is still firing${d.summary ? `: ${esc(cut(d.summary, 160))}` : ''}.` };
  }

  if (e.event_type === 'state_change') {
    const to = e.to_status;
    if (to === 'investigating') return { icon: ':mag:', text: 'Investigation started: collecting evidence from Kubernetes, Prometheus and Loki.' };
    if (to === 'awaiting_approval') {
      const until = d.expires_at ? ` Approval is open until ${at(d.expires_at)}.` : '';
      return { icon: ':hourglass_flowing_sand:', text: `Approval requested for *${act}*.${until} Use the buttons on the first message.` };
    }
    if (to === 'escalated') return { icon: ':rotating_light:', text: `*Escalated*: ${esc(SKIP[d.reason] || d.reason || 'no reason recorded')}. A person must act.`, broadcast: true };
    if (to === 'resolved') return { icon: ':white_check_mark:', text: `*Resolved*: ${esc(d.reason || 'recovered')}.` };
    if (to === 'new' && e.from_status === 'resolved') return { icon: ':repeat:', text: `*Reopened*: ${esc(d.reason || 'the problem came back')}.` };
    if (to === 'new' && !e.from_status) return { icon: ':bell:', text: `Incident opened${d.summary ? `: ${esc(cut(d.summary, 160))}` : ''}.` };
    return { icon: ':arrow_right:', text: `Status changed: ${esc(e.from_status || '-')} → ${esc(to || '-')}${d.reason ? ` (${esc(d.reason)})` : ''}.` };
  }

  if (e.event_type === 'outcome') {
    if (d.step === 'diagnose') {
      const kinds = Array.isArray(d.kinds) ? [...new Set(d.kinds)] : [];
      const errs = [].concat(d.collection_errors || d.errors || []).filter(Boolean);
      let t = `Evidence collected${kinds.length ? ` (${esc(kinds.join(', '))})` : ''}.`;
      if (errs.length) t += ` :warning: Could not collect: ${esc(cut(errs.map((x) => (typeof x === 'string' ? x : x.source || x.kind || JSON.stringify(x))).join('; '), 200))}.`;
      return { icon: ':microscope:', text: t };
    }
    if (d.step === 'ai-analyze') {
      if (d.status === 'valid') {
        const prop = d.proposed_action && d.proposed_action !== 'none' ? `suggests *${esc(d.proposed_action)}*` : 'suggests no action';
        let t = `AI analysis (a hypothesis, not a fact): category *${esc(d.category || 'unknown')}*, ${esc(d.confidence || '?')} confidence, ${prop}.`;
        // the AI's own explanation, so the hypothesis can be judged: quoted, shortened, and marked as the AI's words
        const o = e.ai_output && typeof e.ai_output === 'object' ? e.ai_output : null;
        const one = (v, n) => esc(cut(String(v || '').replace(/\s+/g, ' ').trim(), n));
        if (o && o.diagnosis) t += `\n> *What the AI thinks is wrong:* ${one(o.diagnosis, 500)}`;
        if (o && o.reasoning_summary) t += `\n> *Why it thinks so:* ${one(o.reasoning_summary, 700)}`;
        if (o && Array.isArray(o.evidence_refs) && o.evidence_refs.length) t += `\n> _Evidence it cites: ${esc(o.evidence_refs.slice(0, 12).join(', '))}_`;
        return { icon: ':brain:', text: t };
      }
      // the validator's own errors: an array of {code, field, detail}, or {errors: [...], raw} when the answer was not JSON
      const errs = Array.isArray(e.ai_errors) ? e.ai_errors : (e.ai_errors && Array.isArray(e.ai_errors.errors) ? e.ai_errors.errors : []);
      const why = errs.slice(0, 3).map((x) => `${x.field || 'answer'}: ${x.detail || words(x.code)}`).join('; ');
      return { icon: ':warning:', text: `The AI answer could not be used (${esc(d.status || 'invalid')}${why ? `: ${esc(cut(why, 220))}` : ''}). The decision that follows rests on the deterministic findings only.` };
    }
    if (d.step === 'verify') {
      const m = mins(d.elapsed_seconds);
      const took = m ? ` after ${m} min` : '';
      if (e.to_status === 'resolved') return { icon: ':white_check_mark:', text: `*Recovered*${took}: the action took effect, pods are Ready and the alert cleared. Incident resolved.` };
      const bad = checkNames(d.checks);
      return { icon: ':x:', text: `*Not recovered*${took}${d.reason ? ` (${esc(words(d.reason))})` : ''}${bad.length ? `; failed checks: ${esc(bad.join(', '))}` : ''}. Escalated: a person must act.`, broadcast: true };
    }
    return null;
  }

  if (e.event_type === 'decision') {
    // 07 approval-callback: a person clicked
    if (e.actor_type === 'human' || d.attempted || d.refused_reason) {
      const who = mention(d.user || e.actor);
      if (d.refused_reason) return { icon: ':no_entry:', text: `${who} ${esc(REFUSED[d.refused_reason] || words(d.refused_reason))} (tried to ${esc(d.attempted || 'decide')} *${act}*). Nothing was changed.` };
      if (d.result === 'approved') return { icon: ':ok_hand:', text: `${who} *approved* ${act}.` };
      if (d.result === 'rejected') return { icon: ':raised_hand:', text: `${who} *rejected* ${act}. No automatic action will run; a person decides what to do.` };
    }
    if (d.refused_reason === 'expired' || d.result === 'expired') return { icon: ':alarm_clock:', text: `The approval for *${act}* expired without a decision.` };
    // 05 policy
    if (d.decision) {
      const reasons = [].concat(d.reasons || []).map((r) => r.detail || words(r.code)).filter(Boolean);
      const why = reasons.length ? ` Why: ${esc(cut(reasons.join('; '), 300))}.` : '';
      const dry = d.dry_run ? ' (dry run: nothing will be changed)' : '';
      if (d.decision === 'auto_remediate') return { icon: ':gear:', text: `Policy decision: run *${esc(d.action || d.proposed_action)}* automatically${dry}.` };
      if (d.decision === 'needs_approval') return { icon: ':raising_hand:', text: `Policy decision: *${esc(d.action || d.proposed_action)}* needs a person's approval${dry}.${why}` };
      if (d.decision === 'escalate') return { icon: ':rotating_light:', text: `Policy decision: *escalate*.${why} A person must act.`, broadcast: true };
      return { icon: ':information_source:', text: `Policy decision: *no automatic action*.${why} Next: a person investigates (see the runbook for this alert type).` };
    }
    return null;
  }

  if (e.event_type === 'action') {
    const dry = d.dry_run ? ' (dry run: nothing was changed)' : '';
    if (d.status === 'skipped') return { icon: ':no_entry_sign:', text: `*${act}* was refused: ${esc(SKIP[d.skipped_reason] || words(d.skipped_reason))}. Nothing was changed.` };
    if (d.status === 'executing') return { icon: ':hammer_and_wrench:', text: d.dry_run ? `*${act}* requested${dry}.` : `*${act}* started. Verifying next.` };
    if (d.status === 'succeeded') return { icon: ':white_check_mark:', text: d.dry_run ? `*${act}* finished${dry}.` : `*${act}* was sent to Kubernetes. Waiting to see if it worked.` };
    if (d.status === 'failed') {
      const r = d.result || {};
      return { icon: ':x:', text: `*${act}* failed${dry}: ${esc(cut(r.error || r.message || JSON.stringify(r), 200))}. A person must act.`, broadcast: !d.dry_run };
    }
    return null;
  }

  if (e.event_type === 'error') {
    const where = d.step || d.workflow || e.actor;
    const exec = d.execution_id ? ` (execution ${esc(d.execution_id)})` : '';
    return { icon: ':warning:', text: `Error in *${esc(where)}*${exec}: ${esc(cut(d.message || 'no message', 300))}. Check the execution in n8n.` };
  }
  return null;
}

const byIncident = new Map();
for (const it of $input.all()) {
  const e = it.json;
  if (!byIncident.has(e.incident_id)) byIncident.set(e.incident_id, []);
  byIncident.get(e.incident_id).push(e);
}

const out = [];
for (const [incident_id, events] of byIncident) {
  events.sort((a, b) => Number(a.id) - Number(b.id));
  const lines = [];
  let broadcast = false;
  for (const e of events) {
    const x = describe(e);
    if (!x) continue;                     // a row with nothing to say is still marked as posted
    lines.push(`${at(e.occurred_at)}  ${x.icon} ${x.text}`);
    if (x.broadcast) broadcast = true;
  }
  const event_ids = events.map((e) => Number(e.id));
  if (!lines.length) { out.push({ json: { incident_id, skip: true, event_ids } }); continue; }
  out.push({
    json: {
      incident_id,
      skip: false,
      channel: events[0].slack_channel,
      thread_ts: events[0].slack_message_ts,
      text: cut(lines.join('\n'), 3500),
      event_ids,
      broadcast,
    },
  });
}
return out;
