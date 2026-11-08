-- 05 policy, node "Load context". One parameter: the incident id.
-- One row: the incident, the newest hints evidence, the workload's recent actions (last 24 hours) as a JSON array, and
-- the newest AI analysis of the incident (Phase 6; null when none). The policy snippet applies cooldown and attempt limits
-- to the actions, and decides whether the analysis may be used, so the rules stay in policy.yaml.
SELECT i.id AS incident_id, i.cluster, i.namespace, i.workload, i.alert_type, i.status, i.attempt_count,
       (SELECT ev.payload FROM evidence ev
        WHERE ev.incident_id = i.id AND ev.kind = 'hints'
        ORDER BY ev.id DESC LIMIT 1) AS hints,
       coalesce((SELECT jsonb_agg(jsonb_build_object('action_type', a.action_type, 'status', a.status,
                                                     'dry_run', a.dry_run, 'requested_at', a.requested_at)
                                  ORDER BY a.requested_at DESC)
                 FROM actions a
                 WHERE a.cluster = i.cluster AND a.namespace = i.namespace AND a.workload = i.workload
                   AND a.requested_at > now() - interval '24 hours'), '[]'::jsonb) AS recent_actions,
       (SELECT jsonb_build_object('id', an.id, 'status', an.validation_status, 'output', an.output,
                                  'created_at', an.created_at, 'prompt_version', an.prompt_version, 'model', an.model,
                                  'reason', an.validation_errors->>'reason')
        FROM ai_analyses an WHERE an.incident_id = i.id
        ORDER BY an.id DESC LIMIT 1) AS ai
FROM incidents i
WHERE i.id = $1;
