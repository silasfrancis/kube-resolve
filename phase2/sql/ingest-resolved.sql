-- 01 ingest, resolved path (every alert for this fingerprint in the payload is resolved).
--   $1 = the record built by "Build record" (JSON string).
-- Returns one row: incident_id (NULL if nothing was open), outcome ('resolved' | 'alert_update' | 'ignored').
--   * new / investigating / analyzed / awaiting_approval / escalated -> resolved (the alert cleared on its own,
--     or a human fixed it). A pending approval is closed as expired.
--   * remediating / verifying -> only logged; 09 verify decides, because it must confirm recovery itself.
WITH a AS (
  SELECT $1::jsonb AS j
),
target AS (
  SELECT i.id, i.status
  FROM incidents i, a
  WHERE i.fingerprint = a.j->>'fingerprint' AND i.status <> 'resolved'
  FOR UPDATE OF i
),
closing AS (
  UPDATE incidents i
  SET status = 'resolved', resolved_at = now()
  FROM target t
  WHERE i.id = t.id
    AND t.status IN ('new', 'investigating', 'analyzed', 'awaiting_approval', 'escalated')
  RETURNING i.id, t.status AS old_status
),
approvals_closed AS (
  UPDATE approvals ap
  SET status = 'expired', decided_at = now(), decision_note = 'alert cleared before a decision'
  FROM closing c
  WHERE ap.incident_id = c.id AND ap.status = 'pending'
  RETURNING ap.id
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT c.id, 'state_change', 'system', '01-ingest', c.old_status, 'resolved',
         jsonb_build_object('reason', 'alert cleared', 'pods', a.j->'pods')
  FROM closing c, a
  UNION ALL
  SELECT t.id, 'alert_update', 'system', '01-ingest', t.status, t.status,
         jsonb_build_object('alert_status', 'resolved', 'note', 'left to 09 verify', 'pods', a.j->'pods')
  FROM target t, a
  WHERE t.status IN ('remediating', 'verifying')
  RETURNING incident_id
)
SELECT
  (SELECT id FROM target LIMIT 1) AS incident_id,
  CASE WHEN EXISTS (SELECT 1 FROM closing) THEN 'resolved'
       WHEN EXISTS (SELECT 1 FROM target)  THEN 'alert_update'
       ELSE 'ignored' END AS outcome;
