-- 02 orchestrator, node "Record error" (the error output of Diagnose and of AI analyze). Three parameters: incident id,
-- the step that failed (for example 'diagnose' or 'ai-analyze'), the error message.
-- Writes an 'error' event on the incident timeline, where the incident id is known. Returns one row, or none for an unknown incident.
INSERT INTO incident_events (incident_id, event_type, actor_type, actor, detail)
SELECT i.id, 'error', 'system', '02-orchestrator',
       jsonb_build_object('step', left($2::text, 60), 'message', left($3::text, 1000))
FROM incidents i
WHERE i.id = $1::bigint
RETURNING incident_id;
