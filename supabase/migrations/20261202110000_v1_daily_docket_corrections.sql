-- V1 only: audited correction state and revision tracking for final Daily Dockets.
-- This is intentionally separate from the already-applied configurable approval migration.
begin;

do $$
begin
  if to_regclass('public.tower_daily_dockets') is null then
    raise exception 'V1 Daily Docket schema is absent: public.tower_daily_dockets was not found.';
  end if;

  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tower_daily_dockets'
      and column_name = 'approval_revision' and data_type = 'integer'
  ) or not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'tower_daily_dockets'
      and column_name = 'final_sharepoint_item_id'
  ) then
    raise exception 'V1 Daily Docket correction prerequisites are missing (approval_revision / final SharePoint item reference).';
  end if;
end $$;

alter table if exists public.tower_daily_dockets
  add column if not exists correction_state boolean not null default false,
  add column if not exists reopened_at timestamptz,
  add column if not exists reopened_by uuid references auth.users(id),
  add column if not exists correction_reason text,
  add column if not exists previous_finalised_at timestamptz,
  add column if not exists correction_previous_revision integer,
  add column if not exists final_pdf_revision integer;

-- Backfill only rows whose final PDF is already referenced. Leave every
-- populated revision untouched so migration retries preserve the data.
update public.tower_daily_dockets
set final_pdf_revision = greatest(1, coalesce(approval_revision, 1))
where final_pdf_revision is null
  and final_sharepoint_item_id is not null
  and approval_status in ('final', 'legacy_final');

comment on column public.tower_daily_dockets.correction_state is
  'True while a previously final Daily Docket is in its authorised correction workflow.';
comment on column public.tower_daily_dockets.final_pdf_revision is
  'Approval revision represented by the active final SharePoint PDF.';

notify pgrst, 'reload schema';

commit;
