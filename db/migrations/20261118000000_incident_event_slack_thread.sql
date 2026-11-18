-- migrate:up

-- The Slack thread of an incident is a copy of its timeline. 18 thread-sync posts every incident_events row once;
-- these columns remember what was posted and keep two overlapping runs from posting the same row twice.
alter table incident_events
  add column slack_posted_at  timestamptz,                 -- set when the row was posted to the incident's thread
  add column slack_claimed_at timestamptz,                 -- a run took the row; after 2 minutes another run may retry it
  add column slack_attempts   integer not null default 0;  -- 18 gives up on a row after 5 attempts

-- Rows that exist now are history: they are not posted.
update incident_events set slack_posted_at = now() where slack_posted_at is null;

create index incident_events_slack_pending_idx on incident_events (id) where slack_posted_at is null;

-- migrate:down

drop index if exists incident_events_slack_pending_idx;
alter table incident_events
  drop column if exists slack_attempts,
  drop column if exists slack_claimed_at,
  drop column if exists slack_posted_at;
