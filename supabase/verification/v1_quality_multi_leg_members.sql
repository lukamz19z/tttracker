-- Read-only post-deployment verification for V1 multi-leg/member migrations.
-- Run with: npx supabase db query --linked --file supabase/verification/v1_quality_multi_leg_members.sql
-- Every statement is SELECT-only; no row or schema changes are made.

-- Required database objects and current column contract.
select
  to_regprocedure('public.normalize_v1_quality_leg(text)') is not null as leg_normalizer_present,
  to_regprocedure('public.normalize_v1_quality_member_marks(text[])') is not null as member_list_normalizer_present,
  to_regprocedure('public.parse_v1_quality_member_marks(text)') is not null as legacy_member_parser_present,
  to_regprocedure('public.sync_v1_quality_member_marks()') is not null as member_sync_trigger_function_present,
  to_regprocedure('public.create_v1_revision_item_atomic(uuid,uuid,uuid,text,jsonb)') is not null as create_rpc_present,
  to_regprocedure('public.update_v1_quality_item(uuid,uuid,bigint,text,jsonb,text)') is not null as update_rpc_present,
  exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='tower_revision_items'
      and column_name='member_numbers' and data_type='ARRAY'
  ) as member_numbers_column_present;

-- The permitted normalized values, column-level backfill, and scalar/list parity.
select input,public.normalize_v1_quality_leg(input) as normalized
from (values ('DA'),('A/D'),('Leg A and D'),('ABCD'),('')) as sample(input);
select input,public.parse_v1_quality_member_marks(input) as normalized
from (values ('1000, 1001H; 2003H, 1000'),(''),(null::text)) as sample(input);

select
  (select pg_get_constraintdef(oid) from pg_constraint
   where conrelid='public.tower_revision_items'::regclass and conname='tower_revision_items_leg_check') as revision_item_leg_check,
  (select pg_get_constraintdef(oid) from pg_constraint
   where conrelid='public.tower_defects'::regclass and conname='tower_defects_leg_check') as defect_leg_check,
  count(*) filter (where member_numbers is null) as null_member_arrays,
  count(*) filter (where coalesce(member_numbers[1],null) is distinct from member_number) as scalar_first_member_mismatches,
  count(*) filter (where leg is not null and leg not in ('A','B','C','D','AB','AC','AD','BC','BD','CD','ABC','ABD','ACD','BCD','ABCD')) as noncanonical_revision_item_legs
from public.tower_revision_items;

-- Trigger, RLS policy and RPC execution grants must retain the current security model.
select trigger_name,event_manipulation
from information_schema.triggers
where event_object_schema='public' and event_object_table='tower_revision_items'
  and trigger_name in ('tower_revision_items_member_marks_sync','v1_quality_item_version')
order by trigger_name,event_manipulation;

select schemaname,tablename,policyname,cmd,qual,with_check
from pg_policies
where schemaname='public' and tablename='tower_revision_items'
order by policyname;

select p.proname,
  has_function_privilege('anon',p.oid,'EXECUTE') as anon_can_execute,
  has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated_can_execute,
  has_function_privilege('service_role',p.oid,'EXECUTE') as service_role_can_execute
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('create_v1_revision_item_atomic','update_v1_quality_item')
order by p.proname;

-- Confirm both write RPCs invoke the same leg normalizer, and preserve core guards.
select p.proname,
  position('normalize_v1_quality_leg' in pg_get_functiondef(p.oid))>0 as normalizes_leg,
  position('assert_v1_quality_actor' in pg_get_functiondef(p.oid))>0 as checks_actor,
  position('tower_quality_item_commands' in pg_get_functiondef(p.oid))>0 as uses_idempotency_commands,
  position('record_version' in pg_get_functiondef(p.oid))>0 as checks_or_updates_record_version,
  position('tower_quality_files' in pg_get_functiondef(p.oid))>0 as checks_evidence,
  position('status' in pg_get_functiondef(p.oid))>0 as retains_status_handling,
  position('actioned_at' in pg_get_functiondef(p.oid))>0 as retains_rectification_audit
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('create_v1_revision_item_atomic','update_v1_quality_item')
order by p.proname;

-- Member mutation receipts must be unique by project and mutation ID; no duplicate receipts.
select conname,pg_get_constraintdef(oid) as definition
from pg_constraint
where conrelid='public.tower_quality_item_commands'::regclass and contype in ('u','p')
order by conname;
select project_id,mutation_id,count(*) as receipt_count
from public.tower_quality_item_commands
group by project_id,mutation_id having count(*)>1;
