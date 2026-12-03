begin;

alter table public.tower_metadata_audit
  add column if not exists old_extra_data jsonb,
  add column if not exists new_extra_data jsonb;

create or replace function public.v1_update_tower_metadata(
  p_tower_id uuid,
  p_project_id uuid,
  p_actor_id uuid,
  p_expected_updated_at timestamptz,
  p_name text,
  p_line text,
  p_weight_t numeric,
  p_extra_data jsonb,
  p_change_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path=public
as $$
declare
  current_tower public.towers%rowtype;
  old_extra_data jsonb;
  old_weight numeric;
  old_body_extension text;
  new_body_extension text;
  non_body_configuration_changed boolean;
  body_extension_changed boolean;
  has_operational_records boolean;
begin
  if p_actor_id is null then raise exception using errcode='22023',message='A signed-in user is required.'; end if;
  if nullif(btrim(p_name),'') is null then raise exception using errcode='22023',message='Tower identifier is required.'; end if;
  if p_weight_t is not null and p_weight_t < 0 then raise exception using errcode='22023',message='Tower weight must be non-negative tonnes.'; end if;
  if p_extra_data is null or jsonb_typeof(p_extra_data)<>'object' then raise exception using errcode='22023',message='Tower configuration must be an object.'; end if;

  select * into current_tower from public.towers
   where id=p_tower_id and project_id=p_project_id for update;
  if not found then raise exception using errcode='P0002',message='Tower not found in this project.'; end if;
  old_extra_data := current_tower.extra_data;
  if current_tower.updated_at is distinct from p_expected_updated_at then
    raise exception using errcode='P0001',message='TOWER_CHANGED: Tower details changed elsewhere. Reload and try again.';
  end if;
  if exists(select 1 from public.towers t where t.project_id=p_project_id and t.id<>p_tower_id and lower(btrim(t.name))=lower(btrim(p_name))) then
    raise exception using errcode='23505',message='TOWER_IDENTIFIER_EXISTS: A tower with this identifier already exists in the project.';
  end if;

  non_body_configuration_changed := jsonb_build_array(
    coalesce(current_tower.extra_data->>'Type',current_tower.extra_data->>'type',current_tower.extra_data->>'tower_type',current_tower.extra_data->>'Tower Type'),
    coalesce(current_tower.extra_data->>'Leg A',current_tower.extra_data->>'leg_a'),
    coalesce(current_tower.extra_data->>'Leg B',current_tower.extra_data->>'leg_b'),
    coalesce(current_tower.extra_data->>'Leg C',current_tower.extra_data->>'leg_c'),
    coalesce(current_tower.extra_data->>'Leg D',current_tower.extra_data->>'leg_d'),
    coalesce(current_tower.extra_data->>'Tower Height (m)',current_tower.extra_data->>'Tower Height',current_tower.extra_data->>'tower_height',current_tower.extra_data->>'height')
  ) is distinct from jsonb_build_array(
    p_extra_data->>'Type',p_extra_data->>'Leg A',p_extra_data->>'Leg B',p_extra_data->>'Leg C',p_extra_data->>'Leg D',p_extra_data->>'Tower Height (m)'
  );

  old_body_extension := coalesce(
    current_tower.extra_data->>'Body Ext (m)', current_tower.extra_data->>'BODY EXT (M)',
    current_tower.extra_data->>'Body Ext', current_tower.extra_data->>'Body Ext.',
    current_tower.extra_data->>'body_ext', current_tower.extra_data->>'body_ext_m',
    current_tower.extra_data->>'Body Extension', current_tower.extra_data->>'Body Extensions',
    current_tower.extra_data->>'Body Extension Height', current_tower.extra_data->>'Body Extension Length',
    current_tower.extra_data->>'Body Extension Qty', current_tower.extra_data->>'Body Extension Required',
    current_tower.extra_data->>'body_extension', current_tower.extra_data->>'body_extensions',
    current_tower.extra_data->>'body_extension_height', current_tower.extra_data->>'has_body_extension',
    current_tower.extra_data->>'BE', current_tower.extra_data->>'BE Height'
  );
  new_body_extension := coalesce(
    p_extra_data->>'Body Ext (m)', p_extra_data->>'BODY EXT (M)',
    p_extra_data->>'Body Ext', p_extra_data->>'Body Ext.', p_extra_data->>'body_ext',
    p_extra_data->>'body_ext_m', p_extra_data->>'Body Extension', p_extra_data->>'Body Extensions',
    p_extra_data->>'Body Extension Required', p_extra_data->>'BE', p_extra_data->>'BE Height'
  );
  body_extension_changed := old_body_extension is distinct from new_body_extension;

  has_operational_records :=
    exists(select 1 from public.tower_daily_dockets where tower_id=p_tower_id)
    or exists(select 1 from public.tower_docket_progress where tower_id=p_tower_id)
    or exists(select 1 from public.tower_revision_items where tower_id=p_tower_id)
    or exists(select 1 from public.tower_defects where tower_id=p_tower_id)
    or exists(select 1 from public.tower_material_events where tower_id=p_tower_id or source_tower_id=p_tower_id or destination_tower_id=p_tower_id)
    or exists(select 1 from public.tower_required_bundles where tower_id=p_tower_id)
    or exists(select 1 from public.tower_material_members where tower_id=p_tower_id)
    or exists(select 1 from public.tower_lift_studies where tower_id=p_tower_id);

  if non_body_configuration_changed and has_operational_records then
    raise exception using errcode='P0001',message='TOWER_CONFIGURATION_LOCKED: Tower type, legs and height cannot be changed after operational records have been associated with this tower.';
  end if;
  if body_extension_changed and has_operational_records and nullif(btrim(p_change_reason),'') is null then
    raise exception using errcode='P0001',message='TOWER_CONFIGURATION_REASON_REQUIRED: A reason is required to correct Body Extension configuration after operational records exist.';
  end if;

  select (regexp_match(replace(e.value #>> '{}',',',''),'-?[0-9]+(?:\.[0-9]+)?'))[1]::numeric
    into old_weight
    from jsonb_each(coalesce(current_tower.extra_data,'{}'::jsonb)) e
   where lower(btrim(e.key)) in ('tower weight','tower weight (t)','tower_weight','towerweight','structure total weights','structure total weight')
      or ((lower(e.key) like '%tower%' or lower(e.key) like '%structure%') and lower(e.key) like '%weight%')
      or lower(e.key) like '%weight%' or lower(e.key) like '%mass%'
   order by case when lower(btrim(e.key))='tower weight (t)' then 0
                 when lower(btrim(e.key)) in ('tower weight','tower_weight','towerweight','structure total weights','structure total weight') then 1
                 else 2 end
   limit 1;

  update public.towers set name=btrim(p_name),line=nullif(btrim(p_line),''),extra_data=p_extra_data,updated_at=clock_timestamp()
   where id=p_tower_id returning * into current_tower;

  if old_weight is distinct from p_weight_t or old_extra_data is distinct from p_extra_data then
    insert into public.tower_metadata_audit(
      tower_id,project_id,old_weight_t,new_weight_t,changed_by,reason,old_extra_data,new_extra_data
    ) values (
      p_tower_id,p_project_id,old_weight,p_weight_t,p_actor_id,nullif(btrim(p_change_reason),''),
      old_extra_data,p_extra_data
    );
  end if;
  return jsonb_build_object('tower',to_jsonb(current_tower),'weightChanged',old_weight is distinct from p_weight_t);
end;
$$;

revoke all on function public.v1_update_tower_metadata(uuid,uuid,uuid,timestamptz,text,text,numeric,jsonb,text) from public,anon,authenticated;
grant execute on function public.v1_update_tower_metadata(uuid,uuid,uuid,timestamptz,text,text,numeric,jsonb,text) to service_role;

notify pgrst,'reload schema';
commit;
