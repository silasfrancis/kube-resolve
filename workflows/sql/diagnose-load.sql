-- 03 diagnose-*, node "Load incident". One parameter: the incident id (see workflows/specs/03-diagnose.md).
-- One row: the incident plus the pods named by its latest firing alert (a JSON array of pod names).
SELECT i.id AS incident_id, i.cluster, i.namespace, i.workload, i.alert_type, i.severity,
       i.started_at, i.reopen_count,
       coalesce((SELECT e.detail->'pods'
                 FROM incident_events e
                 WHERE e.incident_id = i.id
                   AND jsonb_typeof(e.detail->'pods') = 'array'
                   AND coalesce(e.detail->>'alert_status', 'firing') = 'firing'
                   AND coalesce(e.detail->>'reason', '') <> 'alert cleared'
                 ORDER BY e.id DESC LIMIT 1), '[]'::jsonb) AS pods
FROM incidents i
WHERE i.id = $1;
