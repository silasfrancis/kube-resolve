-- 09 verify, node "Load verify context". Two parameters: incident id, action id.
-- One row: the incident and the action that has to be verified (when it finished, what the deployment looked like
-- before the restart, and the restart timestamp that was written to the pod template).
SELECT i.id AS incident_id, i.cluster, i.namespace, i.workload, i.alert_type, i.status,
       a.id AS action_id, a.action_type, a.finished_at, a.result
FROM incidents i
JOIN actions a ON a.incident_id = i.id AND a.id = $2
WHERE i.id = $1;
