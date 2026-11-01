-- 06 notify, node "Load incident". One parameter: the incident id.
-- The incident row, the newest hints evidence (likely_category and hints), the evidence count, the latest policy
-- decision, the latest action, then the latest summary as the LAST column (tests/sql/ingest.sh relies on that).
SELECT i.*,
       (SELECT ev.payload FROM evidence ev
        WHERE ev.incident_id = i.id AND ev.kind = 'hints'
        ORDER BY ev.id DESC LIMIT 1) AS hints,
       (SELECT count(*) FROM evidence ev WHERE ev.incident_id = i.id) AS evidence_count,
       (SELECT e.detail FROM incident_events e
        WHERE e.incident_id = i.id AND e.event_type = 'decision'
        ORDER BY e.id DESC LIMIT 1) AS decision,
       (SELECT jsonb_build_object('action_type', a.action_type, 'status', a.status, 'dry_run', a.dry_run,
                                  'skipped_reason', a.skipped_reason)
        FROM actions a WHERE a.incident_id = i.id
        ORDER BY a.id DESC LIMIT 1) AS last_action,
       (SELECT e.detail->>'summary'
        FROM incident_events e
        WHERE e.incident_id = i.id AND e.detail->>'summary' IS NOT NULL
        ORDER BY e.id DESC LIMIT 1) AS summary
FROM incidents i
WHERE i.id = $1;
