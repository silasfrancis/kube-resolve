-- 04 ai-analyze, node "Save analysis". One parameter: the ai_analyses row as one JSON string, `{{ [JSON.stringify($json.row)] }}`
-- (incident_id, prompt_version, model, evidence_ids, output, validation_status, validation_errors, latency_ms).
-- Stores the analysis and one 'outcome' event (step 'ai-analyze', actor type ai) on the incident timeline. An unknown incident
-- stores nothing. Returns one row: analysis_id, status, category, confidence, proposed_action, reason.
WITH r AS (
  SELECT $1::jsonb AS j
),
ins AS (
  INSERT INTO ai_analyses (incident_id, prompt_version, model, evidence_ids, output, validation_status, validation_errors, latency_ms)
  SELECT (j->>'incident_id')::bigint, j->>'prompt_version', j->>'model',
         coalesce(ARRAY(SELECT (x.v)::bigint FROM jsonb_array_elements_text(coalesce(j->'evidence_ids', '[]'::jsonb)) AS x(v)), '{}'::bigint[]),
         nullif(j->'output', 'null'::jsonb), j->>'validation_status', nullif(j->'validation_errors', 'null'::jsonb),
         (j->>'latency_ms')::integer
  FROM r
  WHERE EXISTS (SELECT 1 FROM incidents WHERE id = (j->>'incident_id')::bigint)
  RETURNING id, incident_id, validation_status, output, validation_errors, prompt_version, model, latency_ms
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, detail)
  SELECT incident_id, 'outcome', 'ai', '04-ai-analyze',
         jsonb_build_object('step', 'ai-analyze', 'analysis_id', id, 'status', validation_status,
                            'category', output->>'category', 'confidence', output->>'confidence',
                            'proposed_action', output->>'proposed_action',
                            'reason', validation_errors->>'reason',
                            'prompt_version', prompt_version, 'model', model, 'latency_ms', latency_ms)
  FROM ins
  RETURNING incident_id
)
SELECT id AS analysis_id, validation_status AS status, output->>'category' AS category, output->>'confidence' AS confidence,
       output->>'proposed_action' AS proposed_action, validation_errors->>'reason' AS reason
FROM ins;
