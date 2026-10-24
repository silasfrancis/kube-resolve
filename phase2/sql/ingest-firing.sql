-- 01 ingest, firing path. One Postgres node ("Execute Query"), one parameter:
--   $1 = the record built by "Build record", as one JSON string.
--   Query Parameters (use the array form so commas in the JSON are not split):  {{ [JSON.stringify($json)] }}
-- Returns one row: incident_id, outcome ('created' | 'reopened' | 'duplicate').
-- incident_id is NULL only when two executions race to create the same incident and the other one won;
-- treat that as 'duplicate' (the winner starts the orchestrator).
WITH a AS (
  SELECT $1::jsonb AS j
),
existing AS (                      -- an open incident for this fingerprint = duplicate alert
  SELECT i.id, i.status
  FROM incidents i, a
  WHERE i.fingerprint = a.j->>'fingerprint' AND i.status <> 'resolved'
),
reopened AS (                      -- recurrence inside the reopen window = reopen, not a new incident
  UPDATE incidents i
  SET status = 'new', resolved_at = NULL, reopen_count = i.reopen_count + 1
  FROM a
  WHERE NOT EXISTS (SELECT 1 FROM existing)
    AND i.id = (
      SELECT r.id FROM incidents r
      WHERE r.fingerprint = a.j->>'fingerprint'
        AND r.status = 'resolved'
        AND r.resolved_at > now() - make_interval(mins => (a.j->>'reopen_window_minutes')::int)
      ORDER BY r.resolved_at DESC
      LIMIT 1
    )
  RETURNING i.id
),
created AS (
  INSERT INTO incidents (fingerprint, severity, source, cluster, namespace, workload, alert_type, group_key, started_at)
  SELECT a.j->>'fingerprint', a.j->>'severity', a.j->>'source', a.j->>'cluster', a.j->>'namespace',
         a.j->>'workload', a.j->>'alert_type', a.j->>'group_key',
         coalesce((a.j->>'starts_at')::timestamptz, now())
  FROM a
  WHERE NOT EXISTS (SELECT 1 FROM existing) AND NOT EXISTS (SELECT 1 FROM reopened)
  ON CONFLICT (fingerprint) WHERE status <> 'resolved' DO NOTHING
  RETURNING id
),
ev AS (
  INSERT INTO incident_events (incident_id, event_type, actor_type, actor, from_status, to_status, detail)
  SELECT e.id, 'alert_update', 'system', '01-ingest', e.status, e.status,
         jsonb_build_object('alert_status', 'firing', 'pods', a.j->'pods', 'summary', a.j->>'summary')
  FROM existing e, a
  UNION ALL
  SELECT r.id, 'state_change', 'system', '01-ingest', 'resolved', 'new',
         jsonb_build_object('reason', 'recurrence inside reopen window', 'pods', a.j->'pods', 'summary', a.j->>'summary')
  FROM reopened r, a
  UNION ALL
  SELECT c.id, 'state_change', 'system', '01-ingest', NULL, 'new',
         jsonb_build_object('reason', 'alert received', 'pods', a.j->'pods', 'summary', a.j->>'summary',
                            'labels', a.j->'labels', 'workload_resolved', a.j->'workload_resolved')
  FROM created c, a
  RETURNING incident_id
)
SELECT
  coalesce((SELECT id FROM reopened), (SELECT id FROM created), (SELECT id FROM existing)) AS incident_id,
  CASE WHEN EXISTS (SELECT 1 FROM reopened) THEN 'reopened'
       WHEN EXISTS (SELECT 1 FROM created)  THEN 'created'
       ELSE 'duplicate' END AS outcome;
