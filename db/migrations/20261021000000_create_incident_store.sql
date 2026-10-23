-- migrate:up

-- Incident store for kube-resolve. Owned by the `migrator` role; the `n8n_app` role gets
-- SELECT/INSERT/UPDATE on everything created here through default privileges
-- (see compose/scripts/postgres/init/01-init-databases.sh). No DELETE is granted.

create function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- incidents
-- ---------------------------------------------------------------------------
create table incidents (
  id              bigint generated always as identity primary key,
  fingerprint     text        not null,  -- sha256 of cluster|namespace|workload|alert_type, computed in 01-ingest
  status          text        not null default 'new'
                  check (status in ('new','investigating','analyzed','awaiting_approval',
                                    'remediating','verifying','resolved','escalated')),
  severity        text        not null default 'warning'
                  check (severity in ('critical','warning','info')),
  source          text        not null default 'alertmanager'
                  check (source in ('alertmanager','event_exporter','slack')),
  cluster         text        not null,
  namespace       text        not null,
  workload        text        not null,  -- owning workload, e.g. deployment/api
  alert_type      text        not null,  -- e.g. CrashLoopBackOff
  group_key       text,                  -- e.g. node name, links related incidents without merging them
  attempt_count   integer     not null default 0 check (attempt_count >= 0),
  reopen_count    integer     not null default 0 check (reopen_count >= 0),
  last_action_at  timestamptz,
  slack_channel   text,
  slack_message_ts text,
  started_at      timestamptz not null default now(),
  resolved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- Deduplication: at most one non-resolved incident per fingerprint.
create unique index incidents_open_fingerprint_uq on incidents (fingerprint) where status <> 'resolved';
-- Reopen-window lookup: most recently resolved incident for a fingerprint.
create index incidents_fingerprint_resolved_idx on incidents (fingerprint, resolved_at desc);
create index incidents_status_idx on incidents (status);
create index incidents_workload_idx on incidents (cluster, namespace, workload);
create index incidents_group_key_idx on incidents (group_key) where group_key is not null;

create trigger incidents_set_updated_at
  before update on incidents
  for each row execute function set_updated_at();

-- ---------------------------------------------------------------------------
-- incident_events: the audit timeline (state changes, decisions, actions, outcomes)
-- ---------------------------------------------------------------------------
create table incident_events (
  id           bigint generated always as identity primary key,
  incident_id  bigint      not null references incidents(id) on delete cascade,
  occurred_at  timestamptz not null default now(),
  event_type   text        not null
               check (event_type in ('state_change','decision','action','outcome',
                                     'notification','alert_update','error')),
  actor_type   text        not null check (actor_type in ('system','ai','human')),
  actor        text        not null default 'n8n',  -- workflow name, 'gemini', or a Slack user
  from_status  text,
  to_status    text,
  detail       jsonb       not null default '{}'::jsonb
);
create index incident_events_incident_idx on incident_events (incident_id, occurred_at);

-- ---------------------------------------------------------------------------
-- evidence: redacted diagnostic snapshots. The id is the evidence ref ("ev_<id>")
-- that AI analyses must cite.
-- ---------------------------------------------------------------------------
create table evidence (
  id           bigint generated always as identity primary key,
  incident_id  bigint      not null references incidents(id) on delete cascade,
  collected_at timestamptz not null default now(),
  source       text        not null check (source in ('kubernetes','prometheus','loki','other')),
  kind         text        not null,   -- pod_status, logs_current, logs_previous, events, rollout_history, ...
  payload      jsonb       not null,
  redacted     boolean     not null default true
);
create index evidence_incident_idx on evidence (incident_id, collected_at);

-- ---------------------------------------------------------------------------
-- ai_analyses
-- ---------------------------------------------------------------------------
create table ai_analyses (
  id                bigint generated always as identity primary key,
  incident_id       bigint      not null references incidents(id) on delete cascade,
  created_at        timestamptz not null default now(),
  prompt_version    text        not null,
  model             text        not null,
  evidence_ids      bigint[]    not null default '{}',
  output            jsonb,                 -- the model's structured JSON, null if unavailable
  validation_status text        not null
                    check (validation_status in ('valid','invalid','unavailable')),
  validation_errors jsonb,
  latency_ms        integer
);
create index ai_analyses_incident_idx on ai_analyses (incident_id, created_at);

-- ---------------------------------------------------------------------------
-- approvals
-- ---------------------------------------------------------------------------
create table approvals (
  id               bigint generated always as identity primary key,
  incident_id      bigint      not null references incidents(id) on delete cascade,
  proposed_action  text        not null check (proposed_action in ('restart','scale','rollback','diagnostic_job')),
  params           jsonb       not null default '{}'::jsonb,
  status           text        not null default 'pending'
                   check (status in ('pending','approved','rejected','expired')),
  requested_at     timestamptz not null default now(),
  expires_at       timestamptz not null,
  decided_at       timestamptz,
  decided_by       text,       -- Slack user id
  decision_note    text,
  slack_message_ts text
);
-- One pending approval per incident.
create unique index approvals_one_pending_uq on approvals (incident_id) where status = 'pending';
create index approvals_expiry_idx on approvals (expires_at) where status = 'pending';

-- ---------------------------------------------------------------------------
-- actions: requested and executed remediation. cluster/namespace/workload are
-- denormalised so cooldown and attempt-limit queries do not need a join.
-- ---------------------------------------------------------------------------
create table actions (
  id              bigint generated always as identity primary key,
  incident_id     bigint      not null references incidents(id) on delete cascade,
  approval_id     bigint      references approvals(id),
  cluster         text        not null,
  namespace       text        not null,
  workload        text        not null,
  action_type     text        not null check (action_type in ('restart','scale','rollback','diagnostic_job')),
  params          jsonb       not null default '{}'::jsonb,
  requested_by    text        not null default 'policy',  -- 'policy' (auto) or an approver
  dry_run         boolean     not null default false,
  status          text        not null default 'requested'
                  check (status in ('requested','executing','succeeded','failed','skipped')),
  skipped_reason  text,
  result          jsonb,
  requested_at    timestamptz not null default now(),
  started_at      timestamptz,
  finished_at     timestamptz
);
create index actions_incident_idx on actions (incident_id, requested_at);
-- Cooldown / attempt-limit lookups.
create index actions_cooldown_idx on actions (cluster, namespace, workload, action_type, requested_at desc);

-- ---------------------------------------------------------------------------
-- policy_config: allowlists, cooldowns, limits, kill switch. Seeded from the
-- Git-managed policy file in /policies, not written by workflows at runtime.
-- ---------------------------------------------------------------------------
create table policy_config (
  key         text        primary key,
  value       jsonb       not null,
  updated_at  timestamptz not null default now()
);
create trigger policy_config_set_updated_at
  before update on policy_config
  for each row execute function set_updated_at();

-- migrate:down

drop table if exists policy_config;
drop table if exists actions;
drop table if exists approvals;
drop table if exists ai_analyses;
drop table if exists evidence;
drop table if exists incident_events;
drop table if exists incidents;
drop function if exists set_updated_at();
