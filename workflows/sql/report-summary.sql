-- workflows/sql/report-summary.sql
-- Used by: 12 reporting, node `Load summary` (Postgres, Execute Query, credential incident-store)
-- Query Parameters: {{ [$json.days] }}   ($1 = number of days to look back: 1 for the daily report, 7 for the weekly one)
-- One row. Definitions are the same as the metrics_* views (MTTA = alert created to first Slack alert message,
-- MTTR = started to resolved, dry runs counted on their own and never as successes); only the window is a parameter.
with p as (select now() - make_interval(days => $1::int) as since),
t as (select m.* from metrics_incident_times m, p where m.started_at > p.since)
select
  $1::int                                                                                      as days,
  (select count(*) from t)                                                                     as incidents,
  (select count(*) from t where status = 'resolved')                                           as resolved,
  (select count(*) from t where status = 'escalated')                                          as escalated,
  (select count(*) from incidents where status not in ('resolved', 'escalated'))               as open_now,
  (select count(*) from incidents where status = 'awaiting_approval')                          as awaiting_approval_now,
  (select round(avg(seconds_to_notify)) from t)                                                as mtta_seconds,
  (select round(avg(seconds_to_resolve)) from t)                                               as mttr_seconds,
  (select count(*) from actions a, p where a.requested_at > p.since and not a.dry_run and a.status = 'succeeded') as actions_succeeded,
  (select count(*) from actions a, p where a.requested_at > p.since and not a.dry_run and a.status = 'failed')    as actions_failed,
  (select count(*) from actions a, p where a.requested_at > p.since and a.dry_run)             as actions_dry_run,
  (select count(*) from actions a, p where a.requested_at > p.since and a.status = 'skipped')  as actions_skipped,
  (select count(*) from ai_analyses x, p where x.created_at > p.since)                          as ai_attempts,
  (select count(*) from ai_analyses x, p where x.created_at > p.since and x.validation_status in ('invalid', 'unavailable')) as ai_failures,
  (select count(*) from system_errors e, p where e.occurred_at > p.since)                       as workflow_errors,
  (select coalesce(jsonb_agg(top), '[]'::jsonb)
     from (select alert_type, count(*) as n from t group by alert_type order by n desc, alert_type limit 3) top) as top_alerts;
