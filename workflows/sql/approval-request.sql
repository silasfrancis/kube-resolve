-- 02 orchestrator, node "Request approval". Three parameters: incident id, action type, params (JSON string).
-- Runs after 05 policy answered needs_approval. Opens ONE approval and moves the incident analyzed -> awaiting_approval.
-- Guards (in the database, so a workflow bug cannot skip them): kill switch, incident is analyzed, the action is enabled
-- and set to mode 'approval' or 'auto' (never 'notify_only'), and at least one approver is configured (an approval nobody may
-- decide would only expire). Mode 'auto' is accepted because an action the AI proposed goes to a person even when the policy
-- would run that action on its own; a rule with mode 'auto' that the AI did not propose never gets here (05 policy runs it).
-- The incident row is the gate and the unique index approvals_one_pending_uq allows one pending approval per incident,
-- so two callers cannot both open one. The expiry comes from policy approvals.expiry_minutes (default 30).
-- Policy is read for this application only (policy_config.app = 'kube-resolve').
-- Returns one row: approval_id (NULL when skipped), status ('requested' or 'skipped'), skipped_reason, expires_at.
WITH c AS (
  SELECT i.id, i.status,
         coalesce((SELECT (value->>'enabled')::boolean FROM policy_config WHERE app = 'kube-resolve' AND key = 'kill_switch'), false) AS killed,
         (SELECT value->($2::text) FROM policy_config WHERE app = 'kube-resolve' AND key = 'actions') AS act,
         (SELECT CASE WHEN jsonb_typeof(value->'approvers') = 'array' THEN jsonb_array_length(value->'approvers') ELSE 0 END
          FROM policy_config WHERE app = 'kube-resolve' AND key = 'approvals') AS approver_count,
         coalesce((SELECT (value->>'expiry_minutes')::int FROM policy_config WHERE app = 'kube-resolve' AND key = 'approvals'), 30) AS expiry_minutes
  FROM incidents i
  WHERE i.id = $1
),
pre AS (
  SELECT c.*,
    CASE
      WHEN c.killed THEN 'kill_switch'
      WHEN c.status <> 'analyzed' THEN 'incident_not_open'
      WHEN c.act IS NULL OR coalesce((c.act->>'enabled')::boolean, false) IS NOT TRUE THEN 'action_disabled'
      WHEN c.act->>'mode' IS NULL OR c.act->>'mode' NOT IN ('approval', 'auto') THEN 'mode_not_approval'
      WHEN coalesce(c.approver_count, 0) = 0 THEN 'no_approvers'
    END AS reason
  FROM c
),
gate AS (
  UPDATE incidents i SET status = 'awaiting_approval'
  FROM pre
  WHERE i.id = pre.id AND pre.reason IS NULL AND i.status = 'analyzed'
  RETURNING i.id
),
ins AS (
  INSERT INTO approvals (incident_id, proposed_action, params, expires_at)
  SELECT pre.id, $2, $3::jsonb, now() + make_interval(mins => pre.expiry_minutes)
  FROM pre WHERE EXISTS (SELECT 1 FROM gate)
  RETURNING id, expires_at
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT pre.id, 'state_change', 'system', '02-orchestrator', 'analyzed', 'awaiting_approval',
         jsonb_build_object('approval_id', ins.id, 'action_type', $2::text, 'expires_at', ins.expires_at)
  FROM pre, ins
  UNION ALL
  SELECT pre.id, 'outcome', 'system', '02-orchestrator', pre.status, pre.status,
         jsonb_build_object('approval', 'not_requested', 'reason', coalesce(pre.reason, 'incident_not_open'))
  FROM pre WHERE NOT EXISTS (SELECT 1 FROM ins)
  RETURNING incident_id
)
SELECT (SELECT id FROM ins) AS approval_id,
       CASE WHEN EXISTS (SELECT 1 FROM ins) THEN 'requested' ELSE 'skipped' END AS status,
       CASE WHEN EXISTS (SELECT 1 FROM ins) THEN NULL ELSE coalesce((SELECT reason FROM pre), 'incident_not_open') END AS skipped_reason,
       (SELECT expires_at FROM ins) AS expires_at
FROM pre;
