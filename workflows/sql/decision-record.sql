-- 05 policy, node "Record decision". Two parameters: the incident id and the decision as a JSON string.
-- Writes the decision and its reasons to the timeline. An incident that is still 'investigating' becomes 'analyzed'.
-- Returns one row: incident_id, status.
WITH cur AS (
  SELECT id, status FROM incidents WHERE id = $1 FOR UPDATE
),
upd AS (
  UPDATE incidents i SET status = 'analyzed'
  FROM cur WHERE i.id = cur.id AND cur.status = 'investigating'
  RETURNING i.id
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT cur.id, 'decision', 'system', '05-policy',
         cur.status, CASE WHEN EXISTS (SELECT 1 FROM upd) THEN 'analyzed' ELSE cur.status END,
         $2::jsonb
  FROM cur
  RETURNING incident_id
)
SELECT cur.id AS incident_id,
       CASE WHEN EXISTS (SELECT 1 FROM upd) THEN 'analyzed' ELSE cur.status END AS status
FROM cur;
