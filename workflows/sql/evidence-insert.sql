-- 03 diagnose-*, node "Save evidence". Three parameters (exact expression in workflows/specs/03-diagnose.md):
-- $1 incident id, $2 JSON array of { source, kind, payload, redacted }, $3 JSON object merged into the timeline event.
-- Inserts every row and one 'outcome' event (step 'diagnose') in a single statement.
-- Returns one row: evidence_ids (JSON array). The evidence reference used later by the AI is "ev_<id>".
WITH r AS (
  SELECT * FROM jsonb_to_recordset($2::jsonb) AS x(source text, kind text, payload jsonb, redacted boolean)
),
ins AS (
  INSERT INTO evidence (incident_id, source, kind, payload, redacted)
  SELECT $1::bigint, source, kind, payload, coalesce(redacted, true) FROM r
  RETURNING id, kind
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, detail)
  SELECT $1::bigint, 'outcome', 'system', '03-diagnose',
         jsonb_build_object('step', 'diagnose',
                            'evidence_ids', (SELECT jsonb_agg(id ORDER BY id) FROM ins),
                            'kinds', (SELECT jsonb_agg(kind ORDER BY id) FROM ins)) || $3::jsonb
  WHERE EXISTS (SELECT 1 FROM ins)
  RETURNING incident_id
)
SELECT coalesce((SELECT jsonb_agg(id ORDER BY id) FROM ins), '[]'::jsonb) AS evidence_ids;
