-- V1 only. The repository's default Supabase link may point at the separate
-- V2 development database. Fail rather than recording a no-op V1 migration there.
begin;

do $$
begin
  if to_regclass('public.projects') is null
     or to_regclass('public.tower_daily_dockets') is null then
    raise exception 'V1 Daily Docket schema is absent: expected public.projects and public.tower_daily_dockets. Check the Supabase project link before running this migration.';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'projects'
      and column_name = 'id' and data_type = 'uuid'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tower_daily_dockets'
      and column_name = 'id' and data_type = 'uuid'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tower_daily_dockets'
      and column_name = 'project_id' and data_type = 'uuid'
  ) then
    raise exception 'V1 Daily Docket project/docket identity columns do not match the expected UUID schema.';
  end if;
end $$;

-- Existing project_docket_approval_users, project_docket_contacts and
-- project_docket_client_content already reference public.projects(id).
-- tower_daily_dockets.project_id is an existing UUID column without a direct
-- project foreign key; this migration does not change that relationship.
-- Preserve the existing two-stage workflow for projects and submitted dockets.
alter table if exists public.projects
  add column if not exists docket_internal_review_required boolean not null default true,
  add column if not exists docket_client_approval_required boolean not null default true;

alter table if exists public.tower_daily_dockets
  add column if not exists internal_review_required_at_submission boolean,
  add column if not exists client_approval_required_at_submission boolean,
  add column if not exists final_delivery_claimed_at timestamptz,
  add column if not exists final_email_sent_at timestamptz,
  add column if not exists final_delivery_error text;

comment on column public.tower_daily_dockets.internal_review_required_at_submission is
  'Null on historical dockets means the original required internal review stage.';
comment on column public.tower_daily_dockets.client_approval_required_at_submission is
  'Null on historical dockets means the original required client approval stage.';

notify pgrst, 'reload schema';

commit;
