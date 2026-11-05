-- 11 escalation-timer, node "Escalate stale incidents". One parameter: minutes without a state change.
-- An incident that is new, investigating, remediating or verifying and has not been touched for that long was left
-- behind (n8n restarted, a workflow died, an execution was killed). It becomes 'escalated' so a human looks at it.
-- 'analyzed' and 'awaiting_approval' are resting states with their own timers and are not touched here.
-- incidents.updated_at moves on every status change; duplicate alerts only add timeline events, so a firing alert
-- does not keep a stuck incident alive. A pending approval of an escalated incident cannot exist in these states.
-- Returns one row per escalated incident: incident_id, from_status.
WITH stale AS (
  SELECT id, status FROM incidents
  WHERE status IN ('new', 'investigating', 'remediating', 'verifying')
    AND updated_at < now() - make_interval(mins => $1::int)
  FOR UPDATE SKIP LOCKED
),
upd AS (
  UPDATE incidents i SET status = 'escalated'
  FROM stale WHERE i.id = stale.id AND i.status = stale.status
  RETURNING i.id
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT stale.id, 'state_change', 'system', '11-escalation-timer', stale.status, 'escalated',
         jsonb_build_object('reason', 'no progress for ' || $1::text || ' minutes in ' || stale.status)
  FROM stale JOIN upd ON upd.id = stale.id
  RETURNING incident_id
)
SELECT stale.id AS incident_id, stale.status AS from_status FROM stale JOIN upd ON upd.id = stale.id;
