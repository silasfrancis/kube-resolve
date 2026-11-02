-- 13 config, node "Load policy". No parameters.
-- One row: policy = every policy_config row of THIS application (kube-resolve) as one JSON object (key -> value),
-- including the kill switch. Rows of other applications that share the table are never returned.
SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) AS policy FROM policy_config WHERE app = 'kube-resolve';
