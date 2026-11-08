-- 04 ai-analyze, node "Load context". One parameter: the incident id.
-- One row: the incident, its evidence from the NEWEST diagnose run (the ids that run recorded on the timeline, at most 60
-- rows), how many model calls were started in the last minute and the last 24 hours (all incidents; a call that was refused
-- by our own limit does not count), and the newest valid analysis of this incident, so the same evidence is not sent twice.
-- Returns no row for an unknown incident.
SELECT i.id AS incident_id, i.cluster, i.namespace, i.workload, i.alert_type, i.severity, i.started_at, i.status,
       coalesce((SELECT jsonb_agg(jsonb_build_object('id', ev.id, 'source', ev.source, 'kind', ev.kind, 'payload', ev.payload)
                                  ORDER BY ev.id)
                 FROM (SELECT e2.* FROM evidence e2
                       WHERE e2.incident_id = i.id
                         AND e2.id IN (SELECT (x.v)::bigint
                                       FROM jsonb_array_elements_text(coalesce(
                                              (SELECT e.detail->'evidence_ids' FROM incident_events e
                                               WHERE e.incident_id = i.id AND e.event_type = 'outcome' AND e.detail->>'step' = 'diagnose'
                                               ORDER BY e.id DESC LIMIT 1), '[]'::jsonb)) AS x(v))
                       ORDER BY e2.id LIMIT 60) ev), '[]'::jsonb) AS evidence,
       (SELECT count(*) FROM ai_analyses a
        WHERE a.created_at > now() - interval '1 minute'
          AND coalesce(a.validation_errors->>'reason', '') <> 'rate_limited_local') AS calls_last_minute,
       (SELECT count(*) FROM ai_analyses a
        WHERE a.created_at > now() - interval '24 hours'
          AND coalesce(a.validation_errors->>'reason', '') <> 'rate_limited_local') AS calls_last_day,
       (SELECT jsonb_build_object('id', a.id, 'evidence_ids', to_jsonb(a.evidence_ids), 'created_at', a.created_at)
        FROM ai_analyses a
        WHERE a.incident_id = i.id AND a.validation_status = 'valid'
        ORDER BY a.id DESC LIMIT 1) AS last_valid
FROM incidents i
WHERE i.id = $1;
