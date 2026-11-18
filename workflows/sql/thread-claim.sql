-- 18 thread-sync, node "Claim events". No parameters.
-- Takes the timeline rows that are not in Slack yet and returns them with the incident's Slack channel and message ts.
--   * only incidents whose first (alert) message exists: earlier rows wait and are posted, in order, right after it
--   * 'notification' rows are not posted (they record that a Slack message was sent)
--   * a row is claimed for 2 minutes (slack_claimed_at); if the post fails it is retried after that, at most 5 times
--   * FOR UPDATE SKIP LOCKED: two overlapping runs never take the same row
-- At most 40 rows per run. Returns one row per event, oldest first.
WITH due AS (
  SELECT e.id
  FROM incident_events e
  JOIN incidents i ON i.id = e.incident_id
  WHERE e.slack_posted_at IS NULL
    AND e.event_type <> 'notification'
    AND e.slack_attempts < 5
    AND (e.slack_claimed_at IS NULL OR e.slack_claimed_at < now() - interval '2 minutes')
    AND i.slack_message_ts IS NOT NULL
    AND i.slack_channel IS NOT NULL
  ORDER BY e.id
  LIMIT 40
  FOR UPDATE OF e SKIP LOCKED
),
c AS (
  UPDATE incident_events e
  SET slack_claimed_at = now(), slack_attempts = e.slack_attempts + 1
  FROM due
  WHERE e.id = due.id
  RETURNING e.id, e.incident_id, e.occurred_at, e.event_type, e.actor_type, e.actor, e.from_status, e.to_status, e.detail
)
SELECT c.id, c.incident_id, c.occurred_at, c.event_type, c.actor_type, c.actor, c.from_status, c.to_status, c.detail,
       i.slack_channel, i.slack_message_ts, i.namespace, i.workload, i.alert_type,
       a.validation_errors AS ai_errors,         -- why an AI answer was invalid (only for the ai-analyze row)
       a.output AS ai_output                      -- the validated AI answer (diagnosis, reasoning_summary, evidence_refs), already redacted
FROM c
JOIN incidents i ON i.id = c.incident_id
LEFT JOIN ai_analyses a ON a.id = (c.detail->>'analysis_id')::bigint
ORDER BY c.id;
