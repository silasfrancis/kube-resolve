-- 18 thread-sync, node "Mark posted". One parameter: the ids of the events that were just posted, as one JSON string,
-- `{{ [JSON.stringify($('Format thread replies').item.json.event_ids)] }}`
-- Paste from the first line of SQL below: n8n evaluates every double-brace expression it finds, even in comments.
UPDATE incident_events
SET slack_posted_at = now()
WHERE id IN (SELECT jsonb_array_elements_text($1::jsonb)::bigint)
  AND slack_posted_at IS NULL
RETURNING id;
