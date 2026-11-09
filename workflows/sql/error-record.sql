-- 10 error-handler, node "Record error". Eight parameters, in this order: workflow id, workflow name, execution id,
-- execution url, last node, message, mode, incident id ('' = unknown).
-- Writes one row to system_errors (once per execution) and, when the incident is known and exists, an 'error' event on its timeline.
-- Returns one row { error_id, incident_id } when it was recorded, and NO row when this execution was already recorded
-- (so the Slack message is posted once).
WITH ins AS (
  INSERT INTO system_errors (workflow_id, workflow_name, execution_id, execution_url, last_node, error_message, mode, incident_id)
  VALUES (nullif($1::text, ''), $2::text, nullif($3::text, ''), nullif($4::text, ''), nullif($5::text, ''), $6::text, nullif($7::text, ''),
          (SELECT i.id FROM incidents i WHERE i.id = nullif($8::text, '')::bigint))
  ON CONFLICT (execution_id) WHERE execution_id IS NOT NULL DO NOTHING
  RETURNING id, incident_id
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, detail)
  SELECT ins.incident_id, 'error', 'system', $2::text,
         jsonb_build_object('workflow', $2::text, 'execution_id', nullif($3::text, ''), 'last_node', nullif($5::text, ''), 'message', $6::text)
  FROM ins WHERE ins.incident_id IS NOT NULL
  RETURNING incident_id
)
SELECT id AS error_id, incident_id FROM ins;
