-- 06 notify, "Store Slack ref" (after a NEW message is posted). Query Parameters:
--   {{ [$('Build Slack message').item.json.incident_id, <channel>, <ts>, 'alert'] }}
-- <channel> and <ts> come from the Slack node's output; check the field names on the first run
-- (probably $json.channel and $json.ts, or $json.message.ts).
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
