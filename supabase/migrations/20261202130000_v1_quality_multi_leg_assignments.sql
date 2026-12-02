begin;

create or replace function public.normalize_v1_quality_leg(p_leg text)
returns text
language plpgsql
immutable
set search_path=public
as $$
declare normalized text;
begin
  if nullif(btrim(p_leg),'') is null then return null; end if;
  normalized:=upper(regexp_replace(regexp_replace(btrim(p_leg),'\m(leg|and)\M','','gi'),'[[:space:],/&-]','','g'));
  if normalized !~ '^[ABCD]+$' then
    raise exception using errcode='22023',message='Use Leg A, B, C or D (you can select more than one).';
  end if;
  return (case when position('A' in normalized)>0 then 'A' else '' end)
    ||(case when position('B' in normalized)>0 then 'B' else '' end)
    ||(case when position('C' in normalized)>0 then 'C' else '' end)
    ||(case when position('D' in normalized)>0 then 'D' else '' end);
end;
$$;

revoke all on function public.normalize_v1_quality_leg(text) from public,anon,authenticated;
grant execute on function public.normalize_v1_quality_leg(text) to service_role;

alter table public.tower_revision_items drop constraint if exists tower_revision_items_leg_check;
alter table public.tower_revision_items add constraint tower_revision_items_leg_check
  check (leg is null or leg in ('A','B','C','D','AB','AC','AD','BC','BD','CD','ABC','ABD','ACD','BCD','ABCD')) not valid;
alter table public.tower_revision_items validate constraint tower_revision_items_leg_check;

alter table public.tower_defects drop constraint if exists tower_defects_leg_check;
alter table public.tower_defects add constraint tower_defects_leg_check
  check (leg is null or leg in ('A','B','C','D','AB','AC','AD','BC','BD','CD','ABC','ABD','ACD','BCD','ABCD')) not valid;
alter table public.tower_defects validate constraint tower_defects_leg_check;

create or replace function public.create_v1_revision_item_atomic(
 p_revision_id uuid,p_project_id uuid,p_actor_id uuid,p_mutation_id text,p_fields jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare parent public.tower_revisions%rowtype; item public.tower_revision_items%rowtype; normalized_leg text;
begin
 perform public.assert_v1_quality_actor(p_actor_id,p_project_id);
 if nullif(btrim(p_mutation_id),'') is null then raise exception using errcode='22023',message='A stable finding mutation ID is required.'; end if;
 perform pg_advisory_xact_lock(hashtextextended('v1-fli-mutation:'||p_project_id::text||':'||p_mutation_id,0));
 select * into parent from public.tower_revisions where id=p_revision_id and project_id=p_project_id for update;
 if not found then raise exception using errcode='P0002',message='This Rectification has been deleted or is no longer available.'; end if;
 select * into item from public.tower_revision_items where project_id=p_project_id and mobile_client_mutation_id=p_mutation_id;
 if found then
  if item.revision_id<>p_revision_id or item.created_by is distinct from p_actor_id then raise exception using errcode='P0001',message='This mutation belongs to another finding.'; end if;
  return jsonb_build_object('item',to_jsonb(item),'idempotentHit',true);
 end if;
 if parent.finalised_at is not null or parent.status not in ('Draft','Open','In Progress') then
  raise exception using errcode='P0001',message='This Rectification has been finalised and can no longer accept new FLIs.';
 end if;
 if nullif(btrim(p_fields->>'issueTypeId'),'') is null and nullif(btrim(p_fields->>'otherIssueText'),'') is null then
  raise exception using errcode='22023',message='Select a Flagged Issue type or enter an Other issue.';
 end if;
 normalized_leg:=public.normalize_v1_quality_leg(p_fields->>'leg');
 if nullif(p_fields->>'issueTypeId','') is not null and not exists(
  select 1 from public.project_field_issue_types where id=(p_fields->>'issueTypeId')::uuid and project_id=p_project_id and active and applies_to in ('revision','both')) then
  raise exception using errcode='22023',message='Select an active issue type for this project.';
 end if;
 insert into public.tower_revision_items(revision_id,project_id,tower_id,created_by,mobile_client_mutation_id,
  issue_type_id,other_issue_text,leg,assigned_flag,tower_segment,member_number,drawing_number,finding,rectification_comment,operational_details,status)
 values(p_revision_id,p_project_id,parent.tower_id,p_actor_id,p_mutation_id,
  nullif(p_fields->>'issueTypeId','')::uuid,nullif(btrim(p_fields->>'otherIssueText'),''),normalized_leg,
  nullif(btrim(p_fields->>'assignedFlag'),''),nullif(btrim(p_fields->>'towerSegment'),''),nullif(btrim(p_fields->>'memberNumber'),''),
  nullif(btrim(p_fields->>'drawingNumber'),''),nullif(btrim(p_fields->>'finding'),''),nullif(btrim(p_fields->>'rectificationComment'),''),coalesce(p_fields->'operationalDetails','{}'::jsonb),'Open') returning * into item;
 update public.tower_revisions set status=case when status='Draft' then 'In Progress' else status end,updated_at=now() where id=p_revision_id;
 return jsonb_build_object('item',to_jsonb(item),'idempotentHit',false);
end; $$;
revoke all on function public.create_v1_revision_item_atomic(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.create_v1_revision_item_atomic(uuid,uuid,uuid,text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
