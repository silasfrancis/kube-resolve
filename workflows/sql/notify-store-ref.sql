-- 06 notify, node "Store Slack ref" (after a NEW message is posted). Four parameters, in this order: the incident id,
-- the channel ID and the message timestamp from the Slack node's output, and the message type ('alert').
-- Paste from the first line of SQL below: n8n evaluates every double-brace expression it finds, even in comments.
WITH s AS (
  UPDATE incidents SET slack_channel = $2::text, slack_message_ts = $3::text
  WHERE id = $1::bigint
  RETURNING id
)
INSERT INTO incident_events (incident_id, event_type, actor_type, actor, detail)
SELECT id, 'notification', 'system', '06-notify',
       jsonb_build_object('message_type', $4::text, 'channel', $2::text, 'ts', $3::text)
FROM s
RETURNING incident_id;
