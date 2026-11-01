-- 02 orchestrator, node "Escalate". Two parameters: incident id, reason text.
-- Moves an incident that is investigating or analyzed to 'escalated' (a human has to look at it).
-- Returns one row: incident_id, status. No row when the incident was in another state.
WITH cur AS (
  SELECT id, status FROM incidents WHERE id = $1 AND status IN ('investigating', 'analyzed') FOR UPDATE
),
upd AS (
  UPDATE incidents i SET status = 'escalated' FROM cur WHERE i.id = cur.id RETURNING i.id, i.status
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT cur.id, 'state_change', 'system', '02-orchestrator', cur.status, 'escalated', jsonb_build_object('reason', $2::text)
  FROM cur JOIN upd ON upd.id = cur.id
  RETURNING incident_id
)
SELECT id AS incident_id, status FROM upd;
