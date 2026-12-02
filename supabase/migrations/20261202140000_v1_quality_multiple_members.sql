begin;

-- Keep the original scalar column for older V1 consumers and add an ordered
-- canonical list for exact member searches and multi-member findings.
alter table public.tower_revision_items
  add column if not exists member_numbers text[] not null default '{}';

create or replace function public.normalize_v1_quality_member_marks(p_marks text[])
returns text[] language plpgsql immutable set search_path=public as $$
declare mark text; result text[] := '{}'; seen text[] := '{}';
begin
  foreach mark in array coalesce(p_marks, '{}') loop
    mark := nullif(btrim(mark), '');
    if mark is not null and not (mark = any(seen)) then
      result := array_append(result, mark);
      seen := array_append(seen, mark);
    end if;
  end loop;
  return result;
end; $$;

create or replace function public.parse_v1_quality_member_marks(p_marks text)
returns text[] language sql immutable set search_path=public as $$
  select public.normalize_v1_quality_member_marks(regexp_split_to_array(coalesce(p_marks,''), '[;,]'));
$$;

revoke all on function public.normalize_v1_quality_member_marks(text[]) from public, anon, authenticated;
revoke all on function public.parse_v1_quality_member_marks(text) from public, anon, authenticated;
grant execute on function public.normalize_v1_quality_member_marks(text[]) to service_role;
grant execute on function public.parse_v1_quality_member_marks(text) to service_role;

update public.tower_revision_items
set member_numbers = public.parse_v1_quality_member_marks(member_number),
    member_number = (public.parse_v1_quality_member_marks(member_number))[1]
where cardinality(member_numbers) = 0 and nullif(btrim(member_number), '') is not null;

create or replace function public.sync_v1_quality_member_marks()
returns trigger language plpgsql set search_path=public as $$
begin
  if tg_op = 'INSERT' then
    if cardinality(coalesce(new.member_numbers, '{}')) = 0 then
      new.member_numbers := public.parse_v1_quality_member_marks(new.member_number);
    else
      new.member_numbers := public.normalize_v1_quality_member_marks(new.member_numbers);
    end if;
    new.member_number := new.member_numbers[1];
  elsif new.member_numbers is distinct from old.member_numbers then
    new.member_numbers := public.normalize_v1_quality_member_marks(new.member_numbers);
    new.member_number := new.member_numbers[1];
  elsif new.member_number is distinct from old.member_number then
    new.member_numbers := public.parse_v1_quality_member_marks(new.member_number);
    new.member_number := new.member_numbers[1];
  end if;
  return new;
end; $$;

drop trigger if exists tower_revision_items_member_marks_sync on public.tower_revision_items;
create trigger tower_revision_items_member_marks_sync
before insert or update of member_number, member_numbers on public.tower_revision_items
for each row execute function public.sync_v1_quality_member_marks();

-- Include the canonical list in the existing record-version semantics.
create or replace function public.v1_quality_item_version() returns trigger
language plpgsql set search_path=public as $$
begin
 if row(new.finding,new.rectification_comment,new.status,new.issue_type_id,new.other_issue_text,new.leg,new.assigned_flag,new.member_number,new.member_numbers,new.tower_segment,new.drawing_number,new.operational_details)
 is distinct from row(old.finding,old.rectification_comment,old.status,old.issue_type_id,old.other_issue_text,old.leg,old.assigned_flag,old.member_number,old.member_numbers,old.tower_segment,old.drawing_number,old.operational_details) then
  new.record_version:=old.record_version+1;
 end if;
 return new;
end; $$;

-- Preserve the current multi-leg atomic creation path and store all member marks.
create or replace function public.create_v1_revision_item_atomic(
 p_revision_id uuid,p_project_id uuid,p_actor_id uuid,p_mutation_id text,p_fields jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare parent public.tower_revisions%rowtype; item public.tower_revision_items%rowtype; normalized_leg text; marks text[];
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
 if parent.finalised_at is not null or parent.status not in ('Draft','Open','In Progress') then raise exception using errcode='P0001',message='This Rectification has been finalised and can no longer accept new FLIs.'; end if;
 if nullif(btrim(p_fields->>'issueTypeId'),'') is null and nullif(btrim(p_fields->>'otherIssueText'),'') is null then raise exception using errcode='22023',message='Select a Flagged Issue type or enter an Other issue.'; end if;
 normalized_leg:=public.normalize_v1_quality_leg(p_fields->>'leg');
 marks:=case when jsonb_typeof(p_fields->'memberNumbers')='array'
   then public.normalize_v1_quality_member_marks(array(select jsonb_array_elements_text(p_fields->'memberNumbers')))
   else public.parse_v1_quality_member_marks(p_fields->>'memberNumber') end;
 if nullif(p_fields->>'issueTypeId','') is not null and not exists(select 1 from public.project_field_issue_types where id=(p_fields->>'issueTypeId')::uuid and project_id=p_project_id and active and applies_to in ('revision','both')) then raise exception using errcode='22023',message='Select an active issue type for this project.'; end if;
 insert into public.tower_revision_items(revision_id,project_id,tower_id,created_by,mobile_client_mutation_id,
  issue_type_id,other_issue_text,leg,assigned_flag,tower_segment,member_number,member_numbers,drawing_number,finding,rectification_comment,operational_details,status)
 values(p_revision_id,p_project_id,parent.tower_id,p_actor_id,p_mutation_id,
  nullif(p_fields->>'issueTypeId','')::uuid,nullif(btrim(p_fields->>'otherIssueText'),''),normalized_leg,
  nullif(btrim(p_fields->>'assignedFlag'),''),nullif(btrim(p_fields->>'towerSegment'),''),marks[1],marks,
  nullif(btrim(p_fields->>'drawingNumber'),''),nullif(btrim(p_fields->>'finding'),''),nullif(btrim(p_fields->>'rectificationComment'),''),coalesce(p_fields->'operationalDetails','{}'::jsonb),'Open') returning * into item;
 update public.tower_revisions set status=case when status='Draft' then 'In Progress' else status end,updated_at=now() where id=p_revision_id;
 return jsonb_build_object('item',to_jsonb(item),'idempotentHit',false);
end; $$;
revoke all on function public.create_v1_revision_item_atomic(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.create_v1_revision_item_atomic(uuid,uuid,uuid,text,jsonb) to service_role;

-- Same guarded/idempotent edit path, extended to write the ordered member list.
create or replace function public.update_v1_quality_item(p_item uuid,p_actor uuid,p_version bigint,p_mutation text,p_patch jsonb,p_label text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare item tower_revision_items%rowtype; parent tower_revisions%rowtype; command tower_quality_item_commands%rowtype; marks text[];
begin
 select * into item from tower_revision_items where id=p_item;
 if not found then raise exception using errcode='P0002',message='Finding not found.';end if;
 perform assert_v1_quality_actor(p_actor,item.project_id);
 if nullif(btrim(p_mutation),'') is null then raise exception 'A stable edit request ID is required.';end if;
 perform pg_advisory_xact_lock(hashtextextended('v1-quality-edit:'||item.project_id||p_mutation,0));
 select * into command from tower_quality_item_commands where project_id=item.project_id and mutation_id=p_mutation;
 if found then
  if command.actor_id<>p_actor or command.item_id<>p_item or command.payload<>p_patch then raise exception 'Edit request ID already used with different details.';end if;
  return command.result;
 end if;
 select * into parent from tower_revisions where id=item.revision_id for update;
 select * into item from tower_revision_items where id=p_item for update;
 if parent.finalised_at is not null or parent.status not in ('Draft','Open','In Progress') or item.status='Verified' then raise exception 'This controlled finding is locked.';end if;
 if p_version is null or p_version<>item.record_version then raise exception using errcode='P0001',message='This FLI changed on another device. Refresh and reconcile your pending changes.';end if;
 if p_patch ? 'status' and p_patch->>'status' not in ('Open','Rectified','Verified') then raise exception 'Choose Open or Rectified.';end if;
 if jsonb_typeof(p_patch->'member_numbers')='array' then marks:=public.normalize_v1_quality_member_marks(array(select jsonb_array_elements_text(p_patch->'member_numbers')));
 elsif p_patch ? 'member_number' then marks:=public.parse_v1_quality_member_marks(p_patch->>'member_number'); else marks:=item.member_numbers; end if;
 if coalesce(p_patch->>'status',item.status) in ('Rectified','Verified') then
  if not exists(select 1 from tower_quality_files where revision_item_id=p_item and file_role='before_photo' and not deletion_pending)
  or not exists(select 1 from tower_quality_files where revision_item_id=p_item and file_role='after_photo' and not deletion_pending) then raise exception 'Before and After evidence must sync before marking Rectified.';end if;
  if (case when p_patch ? 'issue_type_id' then nullif(p_patch->>'issue_type_id','') else item.issue_type_id::text end) is null and nullif(btrim(case when p_patch ? 'other_issue_text' then p_patch->>'other_issue_text' else item.other_issue_text end),'') is null then raise exception 'Select an issue before marking Rectified.';end if;
 end if;
 update tower_revision_items set
  operational_details=case when p_patch ? 'operational_details' then p_patch->'operational_details' else operational_details end,
  finding=case when p_patch ? 'finding' then p_patch->>'finding' else finding end,
  rectification_comment=case when p_patch ? 'rectification_comment' then p_patch->>'rectification_comment' else rectification_comment end,
  issue_type_id=case when p_patch ? 'issue_type_id' then nullif(p_patch->>'issue_type_id','')::uuid else issue_type_id end,
  other_issue_text=case when p_patch ? 'other_issue_text' then p_patch->>'other_issue_text' else other_issue_text end,
  leg=case when p_patch ? 'leg' then public.normalize_v1_quality_leg(p_patch->>'leg') else leg end,
  assigned_flag=case when p_patch ? 'assigned_flag' then p_patch->>'assigned_flag' else assigned_flag end,
  tower_segment=case when p_patch ? 'tower_segment' then p_patch->>'tower_segment' else tower_segment end,
  member_number=marks[1],member_numbers=marks,
  drawing_number=case when p_patch ? 'drawing_number' then p_patch->>'drawing_number' else drawing_number end,
  status=coalesce(p_patch->>'status',status),
  actioned_by_user_id=case when p_patch->>'status'='Rectified' then p_actor else actioned_by_user_id end,
  actioned_by_label=case when p_patch->>'status'='Rectified' then p_label else actioned_by_label end,
  actioned_at=case when p_patch->>'status'='Rectified' then now() else actioned_at end
 where id=p_item returning * into item;
 insert into tower_quality_item_commands(project_id,item_id,mutation_id,actor_id,payload,result)values(item.project_id,p_item,p_mutation,p_actor,p_patch,to_jsonb(item));
 return to_jsonb(item);
end; $$;
revoke all on function public.update_v1_quality_item(uuid,uuid,bigint,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.update_v1_quality_item(uuid,uuid,bigint,text,jsonb,text) to service_role;

notify pgrst,'reload schema';
commit;
