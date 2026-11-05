-- 11 escalation-timer, node "Expire approvals". No parameters.
-- Every pending approval whose expiry has passed becomes 'expired', and its incident (still awaiting_approval) is
-- escalated: nobody decided, so a human has to look. Two runs overlapping change nothing twice.
-- Returns one row per expired approval: approval_id, incident_id, escalated (false when the incident had moved on).
WITH due AS (
  UPDATE approvals
  SET status = 'expired', decided_at = now(), decision_note = 'expired without a decision'
  WHERE status = 'pending' AND expires_at <= now()
  RETURNING id, incident_id
),
inc AS (
  UPDATE incidents i SET status = 'escalated'
  FROM due
  WHERE i.id = due.incident_id AND i.status = 'awaiting_approval'
  RETURNING i.id
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT due.incident_id, 'state_change', 'system', '11-escalation-timer', 'awaiting_approval', 'escalated',
         jsonb_build_object('reason', 'approval expired without a decision', 'approval_id', due.id)
  FROM due JOIN inc ON inc.id = due.incident_id
  RETURNING incident_id
)
SELECT due.id AS approval_id, due.incident_id, (inc.id IS NOT NULL) AS escalated
FROM due LEFT JOIN inc ON inc.id = due.incident_id;
