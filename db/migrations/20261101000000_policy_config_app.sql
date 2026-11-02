-- migrate:up

-- Policy rows belong to an application. kube-resolve is the only one today; another agentic application that shares
-- this database keeps its own rows under its own app name, and every query names the app it reads.
alter table policy_config add column app text not null default 'kube-resolve';
alter table policy_config alter column app drop default;          -- from now on every writer must name the app
alter table policy_config drop constraint policy_config_pkey;
alter table policy_config add primary key (app, key);
alter table policy_config add constraint policy_config_app_format check (app ~ '^[a-z][a-z0-9-]*$');

-- migrate:down

delete from policy_config where app <> 'kube-resolve';
alter table policy_config drop constraint policy_config_app_format;
alter table policy_config drop constraint policy_config_pkey;
alter table policy_config add primary key (key);
alter table policy_config drop column app;
