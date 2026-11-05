-- 07 approval-callback, node "Decide". Four parameters: approval id, incident id, Slack user id, decision ('approve' or 'reject').
-- One statement, so two clicks cannot both win: the approval row is locked, a second caller waits and then sees it decided.
-- Checks, in this order (the first that fails is the reason): unknown_approval (no such approval for that incident),
-- bad_decision, not_authorized (the user is not in policy approvals.approvers), already_decided, expired, incident_not_waiting.
--   approve : approval -> approved (who and when stored); the incident stays awaiting_approval until 08 remediate moves it.
--   reject  : approval -> rejected; the incident goes back to 'analyzed' (a human declined the automatic fix).
--   expired but still pending: approval -> expired and the incident -> 'escalated' (the same thing 11 escalation-timer does).
-- Every attempt on a known approval is written to the timeline as a 'decision' event by the human, refused ones too.
-- Policy is read for this application only (policy_config.app = 'kube-resolve').
-- Returns one row: approval_id, outcome ('approved', 'rejected' or 'refused'), reason (NULL unless refused), incident_id,
-- action_type, params, namespace, workload. NULL approval_id when the approval does not exist.
WITH ap AS (
  SELECT a.id, a.incident_id, a.proposed_action, a.params, a.status, a.expires_at
  FROM approvals a
  WHERE a.id = $1 AND a.incident_id = $2
  FOR UPDATE
),
pol AS (
  SELECT value->'approvers' AS approvers FROM policy_config WHERE app = 'kube-resolve' AND key = 'approvals'
),
chk AS (
  SELECT ap.id, ap.incident_id, ap.proposed_action, ap.params, ap.status, ap.expires_at, i.status AS inc_status,
         i.namespace, i.workload,
         CASE
           WHEN ap.id IS NULL THEN 'unknown_approval'
           WHEN $4::text NOT IN ('approve', 'reject') THEN 'bad_decision'
           WHEN NOT coalesce((SELECT approvers FROM pol) @> to_jsonb($3::text), false) THEN 'not_authorized'
           WHEN ap.status <> 'pending' THEN 'already_decided'
           WHEN ap.expires_at <= now() THEN 'expired'
           WHEN i.status <> 'awaiting_approval' THEN 'incident_not_waiting'
         END AS reason
  FROM (SELECT 1) one
  LEFT JOIN ap ON true
  LEFT JOIN incidents i ON i.id = ap.incident_id
),
upd AS (
  UPDATE approvals a
  SET status = CASE WHEN chk.reason IS NULL AND $4::text = 'approve' THEN 'approved'
                    WHEN chk.reason IS NULL THEN 'rejected'
                    ELSE 'expired' END,
      decided_at = now(),
      decided_by = CASE WHEN chk.reason IS NULL THEN $3::text END,
      decision_note = CASE WHEN chk.reason IS NULL THEN NULL ELSE 'expired before a decision' END
  FROM chk
  WHERE a.id = chk.id AND (chk.reason IS NULL OR chk.reason = 'expired')
  RETURNING a.id, a.status
),
inc AS (
  UPDATE incidents i
  SET status = CASE WHEN upd.status = 'rejected' THEN 'analyzed' ELSE 'escalated' END
  FROM upd
  WHERE i.id = (SELECT incident_id FROM chk) AND upd.status IN ('rejected', 'expired') AND i.status = 'awaiting_approval'
  RETURNING i.id, i.status
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT chk.incident_id, 'decision',
         CASE WHEN chk.reason = 'expired' THEN 'system' ELSE 'human' END,
         CASE WHEN chk.reason = 'expired' THEN '07-approval-callback' ELSE $3::text END,
         chk.inc_status,
         coalesce((SELECT status FROM inc), chk.inc_status),
         jsonb_build_object('approval_id', chk.id, 'action_type', chk.proposed_action, 'attempted', $4::text,
                            'user', $3::text, 'result', coalesce((SELECT status FROM upd), 'refused'),
                            'refused_reason', chk.reason)
  FROM chk
  WHERE chk.id IS NOT NULL
  RETURNING incident_id
)
SELECT chk.id AS approval_id,
       CASE WHEN chk.reason IS NULL AND $4::text = 'approve' THEN 'approved'
            WHEN chk.reason IS NULL THEN 'rejected'
            ELSE 'refused' END AS outcome,
       chk.reason,
       chk.incident_id, chk.proposed_action AS action_type, chk.params, chk.namespace, chk.workload
FROM chk;
