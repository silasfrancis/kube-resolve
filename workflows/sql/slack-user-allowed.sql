-- 15 slack-investigate, node "Allowed?". One parameter: Slack user id.
-- Returns one row: allowed (true when the user is listed in policy approvals.approvers). Policy is read for this
-- application only. An empty or missing list allows nobody.
SELECT coalesce((SELECT value->'approvers' FROM policy_config WHERE app = 'kube-resolve' AND key = 'approvals') @> to_jsonb($1::text),
                false) AS allowed;
