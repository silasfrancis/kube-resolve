-- 06 notify, node "Load incident". One parameter: the incident id.
-- The incident row, the newest hints evidence (likely_category and hints) and the evidence count, then the latest
-- summary as the LAST column (tests/sql/ingest.sh relies on that).
SELECT i.*,
       (SELECT ev.payload FROM evidence ev
        WHERE ev.incident_id = i.id AND ev.kind = 'hints'
        ORDER BY ev.id DESC LIMIT 1) AS hints,
       (SELECT count(*) FROM evidence ev WHERE ev.incident_id = i.id) AS evidence_count,
       (SELECT e.detail->>'summary'
        FROM incident_events e
        WHERE e.incident_id = i.id AND e.detail->>'summary' IS NOT NULL
        ORDER BY e.id DESC LIMIT 1) AS summary
FROM incidents i
WHERE i.id = $1;
