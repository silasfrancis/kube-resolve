-- migrate:up

-- Phase 7. system_errors: one row per failed n8n execution that reached the error handler (workflow 10).
-- metrics_* views: the numbers for the README and the daily summary. Views are read-only in practice.

create table system_errors (
  id             bigint generated always as identity primary key,
  occurred_at    timestamptz not null default now(),
  workflow_id    text,
  workflow_name  text        not null,
  execution_id   text,                 -- n8n execution id; absent when a trigger failed before any execution existed
  execution_url  text,
  last_node      text,
  error_message  text        not null,
  mode           text,                 -- n8n execution mode (trigger, webhook, integrated, ...)
  incident_id    bigint      references incidents(id) on delete set null,   -- set only when the failing step knew it
  created_at     timestamptz not null default now()
);
-- One row per execution: if the handler runs twice for the same execution, the second insert does nothing.
create unique index system_errors_execution_uq on system_errors (execution_id) where execution_id is not null;
create index system_errors_time_idx on system_errors (occurred_at desc);
create index system_errors_incident_idx on system_errors (incident_id) where incident_id is not null;

-- One row per incident with the timings that the other views average.
--   seconds_to_notify         = first Slack alert message minus started_at (what the PDF calls MTTA: time until someone is told)
--   seconds_to_human_decision = first approve or reject click minus started_at (null when nobody decided)
--   seconds_to_resolve        = resolved_at minus started_at (null until resolved); this is MTTR
create view metrics_incident_times as
select i.id as incident_id, i.cluster, i.namespace, i.workload, i.alert_type, i.severity, i.source, i.status,
       i.started_at, i.resolved_at,
       extract(epoch from (n.first_notified - i.started_at))::int  as seconds_to_notify,
       extract(epoch from (h.first_decision - i.started_at))::int  as seconds_to_human_decision,
       extract(epoch from (i.resolved_at - i.started_at))::int     as seconds_to_resolve
from incidents i
left join lateral (select min(e.occurred_at) as first_notified from incident_events e
                   where e.incident_id = i.id and e.event_type = 'notification' and e.detail->>'message_type' = 'alert') n on true
left join lateral (select min(e.occurred_at) as first_decision from incident_events e
                   where e.incident_id = i.id and e.event_type = 'decision' and e.actor_type = 'human') h on true;

-- Incidents per day (by started_at).
create view metrics_incidents_daily as
select date_trunc('day', started_at)::date as day,
       count(*)                                    as incidents,
       count(*) filter (where status = 'resolved')  as resolved,
       count(*) filter (where status = 'escalated') as escalated,
       count(*) filter (where status not in ('resolved', 'escalated')) as still_open
from incidents
group by 1;

-- Remediation. A dry run is counted on its own and never as a success. success_rate = succeeded / (succeeded + failed)
-- over real (not dry-run) actions that were actually executed; skipped actions (a guard said no) are listed, not counted.
create view metrics_remediation as
select action_type,
       count(*) filter (where dry_run)                                  as dry_runs,
       count(*) filter (where not dry_run and status = 'succeeded')     as succeeded,
       count(*) filter (where not dry_run and status = 'failed')        as failed,
       count(*) filter (where status = 'skipped')                       as skipped,
       round(100.0 * count(*) filter (where not dry_run and status = 'succeeded')
             / nullif(count(*) filter (where not dry_run and status in ('succeeded', 'failed')), 0), 1) as success_rate_percent
from actions
group by action_type;

-- AI per day. failure_rate = (invalid + unavailable) / all attempts. rate_limited_local is shown separately
-- because it is our own limit, not a provider failure.
create view metrics_ai_daily as
select date_trunc('day', created_at)::date as day,
       count(*)                                                        as attempts,
       count(*) filter (where validation_status = 'valid')             as valid,
       count(*) filter (where validation_status = 'invalid')           as invalid,
       count(*) filter (where validation_status = 'unavailable')       as unavailable,
       count(*) filter (where coalesce(validation_errors->>'reason', '') = 'rate_limited_local') as rate_limited_local,
       round(100.0 * count(*) filter (where validation_status in ('invalid', 'unavailable')) / nullif(count(*), 0), 1) as failure_rate_percent,
       round(avg(latency_ms) filter (where latency_ms is not null))::int as mean_latency_ms
from ai_analyses
group by 1;

-- One row for the last 7 days (the daily Slack summary reads this).
create view metrics_summary_7d as
select
  (select count(*) from incidents where started_at > now() - interval '7 days')                           as incidents,
  (select count(*) from incidents where started_at > now() - interval '7 days' and status = 'resolved')  as resolved,
  (select count(*) from incidents where started_at > now() - interval '7 days' and status = 'escalated') as escalated,
  (select round(avg(seconds_to_notify)) from metrics_incident_times where started_at > now() - interval '7 days')  as mtta_seconds,
  (select round(avg(seconds_to_resolve)) from metrics_incident_times where started_at > now() - interval '7 days') as mttr_seconds,
  (select count(*) from actions where requested_at > now() - interval '7 days' and not dry_run and status = 'succeeded') as actions_succeeded,
  (select count(*) from actions where requested_at > now() - interval '7 days' and not dry_run and status = 'failed')    as actions_failed,
  (select count(*) from ai_analyses where created_at > now() - interval '7 days')                                         as ai_attempts,
  (select count(*) from ai_analyses where created_at > now() - interval '7 days' and validation_status in ('invalid', 'unavailable')) as ai_failures,
  (select count(*) from system_errors where occurred_at > now() - interval '7 days')                                       as workflow_errors;

-- The workflows only ever read the views.
revoke insert, update on metrics_incident_times, metrics_incidents_daily, metrics_remediation, metrics_ai_daily, metrics_summary_7d from n8n_app;

-- migrate:down

drop view if exists metrics_summary_7d;
drop view if exists metrics_ai_daily;
drop view if exists metrics_remediation;
drop view if exists metrics_incidents_daily;
drop view if exists metrics_incident_times;
drop table if exists system_errors;
