-- Not part of a workflow: run by hand to see timeline rows that never reached Slack.
--   task dc -- exec -T postgres psql -U postgres -d incidents < workflows/sql/thread-stuck.sql
-- Rows with attempts >= 5 were given up on; rows with attempts < 5 are waiting for the next run; an incident
-- without slack_message_ts has no first message yet.
SELECT e.id, e.incident_id, e.event_type, e.occurred_at, e.slack_attempts,
       (i.slack_message_ts IS NOT NULL) AS has_thread
FROM incident_events e
JOIN incidents i ON i.id = e.incident_id
WHERE e.slack_posted_at IS NULL AND e.event_type <> 'notification'
ORDER BY e.id;
