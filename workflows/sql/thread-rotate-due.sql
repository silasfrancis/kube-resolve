-- 18 thread-sync, node "Due rotations". One parameter: the thread length in hours, from the settings (slack.thread_hours; 0 = never rotate),
-- Query Parameters: `{{ [$('Settings').first().json.data.slack.thread_hours] }}`
-- (Paste from the first line of SQL below: n8n evaluates every double-brace expression it finds, even in comments.)
-- Incidents whose first Slack message is older than thread_hours AND that have something new to post. A quiet incident does not
-- get an empty new thread. The age comes from the message timestamp itself (a Slack ts is the Unix time the message was posted).
-- Turn on "Always Output Data" for this node so the run continues when nothing is due.
SELECT i.id AS incident_id, i.slack_channel AS channel, i.slack_message_ts AS old_ts
FROM incidents i
WHERE $1::int > 0
  AND i.slack_message_ts IS NOT NULL
  AND i.slack_channel IS NOT NULL
  AND extract(epoch FROM now()) - i.slack_message_ts::numeric > $1::int * 3600
  AND EXISTS (
    SELECT 1 FROM incident_events e
    WHERE e.incident_id = i.id AND e.slack_posted_at IS NULL
      AND e.event_type <> 'notification' AND e.slack_attempts < 5
  )
ORDER BY i.id
LIMIT 10;
