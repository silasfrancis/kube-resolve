-- 18 thread-sync, node "Claim events". One parameter: the thread length in hours, from the settings (slack.thread_hours; 0 = never rotate),
-- Query Parameters: `{{ [$('Settings').first().json.data.slack.thread_hours] }}`
-- (Paste from the first line of SQL below: n8n evaluates every double-brace expression it finds, even in comments.)
-- Takes the timeline rows that are not in Slack yet and returns them with the incident's Slack channel and message ts.
--   * only incidents whose first (alert) message exists: earlier rows wait and are posted, in order, right after it
--   * an incident whose first message is older than thread_hours is skipped here: the rotation branch (sql/thread-rotate-due.sql)
--     starts a new thread first, and the rows are posted into it on the next run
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
    AND NOT ($1::int > 0 AND extract(epoch FROM now()) - i.slack_message_ts::numeric > $1::int * 3600)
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
