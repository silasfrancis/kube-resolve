-- 02 orchestrator, node "Start investigation". One parameter: the incident id (see workflows/specs/02-orchestrator-and-06-notify.md).
-- Moves new -> investigating once. Returns one row: incident_id, previous_status, started.
-- started = false means somebody else already moved it, or it was resolved meanwhile: the orchestrator stops.
WITH cur AS (
  SELECT id, status FROM incidents WHERE id = $1 FOR UPDATE
),
upd AS (
  UPDATE incidents i SET status = 'investigating'
  FROM cur WHERE i.id = cur.id AND cur.status = 'new'
  RETURNING i.id
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT id, 'state_change', 'system', '02-orchestrator', 'new', 'investigating',
         jsonb_build_object('reason', 'investigation started')
  FROM upd
  RETURNING incident_id
)
SELECT $1::bigint AS incident_id,
       (SELECT status FROM cur) AS previous_status,
       EXISTS (SELECT 1 FROM upd) AS started;
