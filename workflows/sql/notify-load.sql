-- 06 notify, "Load incident". Query Parameters:  {{ [$json.incident_id] }}
SELECT i.*,
       (SELECT e.detail->>'summary'
        FROM incident_events e
        WHERE e.incident_id = i.id AND e.detail->>'summary' IS NOT NULL
        ORDER BY e.id DESC LIMIT 1) AS summary
FROM incidents i
WHERE i.id = $1;
