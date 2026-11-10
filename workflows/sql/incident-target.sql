-- 08 remediate-scale, node "Load target". One parameter: the incident id.
-- One row: where the incident lives, so the workflow can read the live Deployment BEFORE it asks for permission to scale.
-- Nothing is decided here; the guards are in action-request.sql.
SELECT i.id AS incident_id, i.cluster, i.namespace, i.workload, i.status
FROM incidents i
WHERE i.id = $1;
