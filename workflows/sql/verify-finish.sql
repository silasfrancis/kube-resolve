-- 09 verify, nodes "Resolve incident" and "Escalate incident". Three parameters: incident id,
-- outcome ('resolved' or 'escalated'), detail as a JSON string (checks, reason, duration).
-- Only an incident that is 'verifying' is closed; a second call changes nothing.
-- Returns one row: incident_id, status. No row when the incident was not verifying.
WITH cur AS (
  SELECT id, status FROM incidents WHERE id = $1 AND status = 'verifying' FOR UPDATE
),
upd AS (
  UPDATE incidents i
  SET status = $2,
      resolved_at = CASE WHEN $2 = 'resolved' THEN now() ELSE i.resolved_at END
  FROM cur WHERE i.id = cur.id
  RETURNING i.id, i.status
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT upd.id, 'outcome', 'system', '09-verify', 'verifying', upd.status,
         jsonb_build_object('step', 'verify') || $3::jsonb
  FROM upd
  RETURNING incident_id
)
SELECT id AS incident_id, status FROM upd;
