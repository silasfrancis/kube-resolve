-- 08 remediate-*, node "Request action". Five parameters: incident id, action type, params (JSON string),
-- requested_by ('policy' or an approver), approval id ('' when the policy acts alone).
-- The guards run here, in the database, so a bug in a workflow cannot skip them and two calls cannot both pass:
--   kill switch, incident still open, action enabled, workload allowlisted, cooldown, maximum attempts.
--   Without an approval id the incident must be investigating or analyzed. With one it must be awaiting_approval and
--   the approval must be 'approved', belong to this incident and this action type, and not have been used by an
--   earlier action (reason 'approval_invalid' otherwise). An approval is good for exactly one action; the same
--   cooldown, attempt and allowlist guards still apply to it. The allowlist is checked here as well as in 05 policy, so no caller can reach a workload that
--   policy.yaml does not name (a pattern may contain *, which matches letters, digits and dashes).
-- Scale (Phase 8): params is {"from": <current replicas>, "to": <target>}; the workflow computes them from the live Deployment and this query
--   re-checks them against policy: bad_params (missing or not whole numbers), replicas_out_of_bounds (outside min_replicas..max_replicas),
--   no_scale_change (to is not above from: scaling down is never automated), step_too_large (more than `step` at once).
-- Rollback (Phase 8c): params is {"from_revision": n, "to_revision": n or null, "age_minutes": n} (age of the current ReplicaSet):
--   bad_params (missing), no_previous_revision (nothing older to go back to), rollout_too_old (the current revision is older than
--   max_change_age_minutes, default 60: this is then probably not a bad rollout, so a rollback is not offered).
-- The incident row is the gate: only one caller can move it to 'remediating'.
-- Policy is read for this application only (policy_config.app = 'kube-resolve').
-- Dry-run actions are recorded but do not count toward cooldown or attempts and do not change the incident status.
-- Returns one row: action_id, status ('executing' or 'skipped'), skipped_reason, dry_run, namespace, workload.
WITH apr AS (                          -- the approval named by $5, when there is one
  SELECT a.id, a.incident_id, a.proposed_action, a.status
  FROM approvals a WHERE a.id = nullif($5::text, '')::bigint
),
c AS (
  SELECT i.id, i.cluster, i.namespace, i.workload, i.status, i.attempt_count,
         coalesce((SELECT (value->>'enabled')::boolean FROM policy_config WHERE app = 'kube-resolve' AND key = 'kill_switch'), false) AS killed,
         coalesce((SELECT (value->>'enabled')::boolean FROM policy_config WHERE app = 'kube-resolve' AND key = 'dry_run'), true) AS dry,
         (SELECT value->($2::text) FROM policy_config WHERE app = 'kube-resolve' AND key = 'actions') AS act,
         EXISTS (
           SELECT 1
           FROM policy_config pc,
                jsonb_array_elements(CASE WHEN jsonb_typeof(pc.value) = 'array' THEN pc.value ELSE '[]'::jsonb END) AS e,
                jsonb_array_elements_text(CASE WHEN jsonb_typeof(e->'workloads') = 'array' THEN e->'workloads' ELSE '[]'::jsonb END) AS pat
           WHERE pc.app = 'kube-resolve' AND pc.key = 'allowed_workloads'
             AND e->>'cluster' = i.cluster AND e->>'namespace' = i.namespace
             AND i.workload ~ ('^' || replace(regexp_replace(pat, '([^a-z0-9*/-])', '\\\1', 'g'), '*', '[a-z0-9-]*') || '$')
         ) AS allowed,
         CASE WHEN ($3::jsonb->>'to') ~ '^[0-9]{1,3}$' THEN ($3::jsonb->>'to')::int END AS p_to,
         CASE WHEN ($3::jsonb->>'from') ~ '^[0-9]{1,3}$' THEN ($3::jsonb->>'from')::int END AS p_from,
         CASE WHEN ($3::jsonb->>'from_revision') ~ '^[0-9]{1,6}$' THEN ($3::jsonb->>'from_revision')::int END AS r_from,
         CASE WHEN ($3::jsonb->>'to_revision') ~ '^[0-9]{1,6}$' THEN ($3::jsonb->>'to_revision')::int END AS r_to,
         CASE WHEN ($3::jsonb->>'age_minutes') ~ '^[0-9]{1,6}$' THEN ($3::jsonb->>'age_minutes')::int END AS r_age,
         (nullif($5::text, '') IS NOT NULL) AS has_appr,
         EXISTS (
           SELECT 1 FROM apr
           WHERE apr.incident_id = i.id AND apr.status = 'approved' AND apr.proposed_action = $2::text
             AND NOT EXISTS (SELECT 1 FROM actions u WHERE u.approval_id = apr.id AND u.status <> 'skipped')
         ) AS appr_ok
  FROM incidents i
  WHERE i.id = $1
),
cd AS (
  SELECT count(*) AS n
  FROM actions a, c
  WHERE a.cluster = c.cluster AND a.namespace = c.namespace AND a.workload = c.workload
    AND a.action_type = $2 AND NOT a.dry_run AND a.status IN ('executing', 'succeeded', 'failed')
    AND a.requested_at > now() - make_interval(mins => coalesce((c.act->>'cooldown_minutes')::int, 0))
),
pre AS (
  SELECT c.*,
    CASE
      WHEN c.killed THEN 'kill_switch'
      WHEN NOT (CASE WHEN c.has_appr THEN c.status = 'awaiting_approval'
                     ELSE c.status IN ('investigating', 'analyzed') END) THEN 'incident_not_open'
      WHEN c.has_appr AND NOT c.appr_ok THEN 'approval_invalid'
      WHEN c.act IS NULL OR coalesce((c.act->>'enabled')::boolean, false) IS NOT TRUE THEN 'action_disabled'
      WHEN NOT c.allowed THEN 'not_allowlisted'
      WHEN $2::text = 'scale' AND (c.p_to IS NULL OR c.p_from IS NULL) THEN 'bad_params'
      WHEN $2::text = 'scale' AND (c.p_to > coalesce((c.act->>'max_replicas')::int, 0)
                                   OR c.p_to < coalesce((c.act->>'min_replicas')::int, 1)) THEN 'replicas_out_of_bounds'
      WHEN $2::text = 'scale' AND c.p_to <= c.p_from THEN 'no_scale_change'
      WHEN $2::text = 'scale' AND c.p_to - c.p_from > coalesce((c.act->>'step')::int, 1) THEN 'step_too_large'
      WHEN $2::text = 'rollback' AND (c.r_from IS NULL OR c.r_age IS NULL) THEN 'bad_params'
      WHEN $2::text = 'rollback' AND (c.r_to IS NULL OR c.r_to >= c.r_from) THEN 'no_previous_revision'
      WHEN $2::text = 'rollback' AND c.r_age > coalesce((c.act->>'max_change_age_minutes')::int, 60) THEN 'rollout_too_old'
      WHEN (SELECT n FROM cd) > 0 THEN 'cooldown'
      WHEN NOT c.dry AND c.attempt_count >= coalesce((c.act->>'max_attempts')::int, 1) THEN 'max_attempts'
    END AS reason
  FROM c
),
gate AS (
  UPDATE incidents i
  SET status = 'remediating', attempt_count = i.attempt_count + 1, last_action_at = now()
  FROM pre
  WHERE i.id = pre.id AND pre.reason IS NULL AND NOT pre.dry
    AND (CASE WHEN pre.has_appr THEN i.status = 'awaiting_approval' ELSE i.status IN ('investigating', 'analyzed') END)
  RETURNING i.id
),
fin AS (
  SELECT pre.*,
         coalesce(pre.reason,
                  CASE WHEN NOT pre.dry AND NOT EXISTS (SELECT 1 FROM gate) THEN 'incident_not_open' END) AS final_reason
  FROM pre
),
ins AS (
  INSERT INTO actions (incident_id, approval_id, cluster, namespace, workload, action_type, params, requested_by,
                       dry_run, status, skipped_reason, started_at)
  SELECT f.id, (SELECT apr.id FROM apr WHERE apr.incident_id = f.id), f.cluster, f.namespace, f.workload, $2, $3::jsonb, $4, f.dry,
         CASE WHEN f.final_reason IS NULL THEN 'executing' ELSE 'skipped' END,
         f.final_reason,
         CASE WHEN f.final_reason IS NULL THEN now() END
  FROM fin f
  RETURNING id, status, skipped_reason, dry_run, namespace, workload, incident_id
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT ins.incident_id, 'action', 'system', '08-remediate',
         (SELECT status FROM c),
         CASE WHEN ins.status = 'executing' AND NOT ins.dry_run THEN 'remediating' ELSE (SELECT status FROM c) END,
         jsonb_build_object('action_id', ins.id, 'action_type', $2, 'status', ins.status,
                            'skipped_reason', ins.skipped_reason, 'dry_run', ins.dry_run)
  FROM ins
  RETURNING incident_id
)
SELECT ins.id AS action_id, ins.status, ins.skipped_reason, ins.dry_run, ins.namespace, ins.workload
FROM ins;
