-- 08 remediate-*, node "Finish action". Three parameters: action id, outcome ('succeeded' or 'failed'),
-- result as a JSON string.
-- Closes an action that is 'executing' (a second call changes nothing) and moves the incident on:
--   real action succeeded -> verifying      real action failed -> escalated
--   dry run (either outcome) -> back to 'analyzed' (also from 'awaiting_approval', an approved dry run): nothing was
--   changed, so nothing needs verifying
-- Returns one row: action_id, status, incident_status. No row when the action was not executing.
WITH a AS (
  UPDATE actions SET status = $2, result = $3::jsonb, finished_at = now()
  WHERE id = $1 AND status = 'executing'
  RETURNING id, incident_id, dry_run, status
),
inc AS (
  UPDATE incidents i
  SET status = CASE WHEN a.dry_run THEN 'analyzed'
                    WHEN a.status = 'succeeded' THEN 'verifying'
                    ELSE 'escalated' END
  FROM a
  WHERE i.id = a.incident_id AND (a.dry_run AND i.status IN ('investigating', 'analyzed', 'awaiting_approval') OR i.status = 'remediating')
  RETURNING i.id, i.status
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT a.incident_id, 'action', 'system', '08-remediate',
         CASE WHEN a.dry_run THEN inc.status ELSE 'remediating' END, inc.status,
         jsonb_build_object('action_id', a.id, 'status', a.status, 'dry_run', a.dry_run, 'result', $3::jsonb)
  FROM a JOIN inc ON inc.id = a.incident_id
  RETURNING incident_id
)
SELECT a.id AS action_id, a.status, (SELECT status FROM inc) AS incident_status FROM a;
