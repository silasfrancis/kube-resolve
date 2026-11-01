-- 13 config, node "Load policy". No parameters.
-- One row: policy = every row of policy_config as one JSON object (key -> value), including the kill switch.
SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) AS policy FROM policy_config;
