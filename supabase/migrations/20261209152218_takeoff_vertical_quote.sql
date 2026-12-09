-- A vertical is an affaire source. Its sent revision belongs to one estimate version, independently of any job.
begin;
set local lock_timeout = '5s';
lock table public.takeoff_item_send_targets, public.takeoff_item_send_receipts in access exclusive mode;
alter table public.takeoff_item_send_targets add constraint takeoff_send_target_poste_key
  unique (id, tenant_id, project_id, version_id, item_id);
alter table public.takeoff_item_send_receipts
  drop constraint takeoff_item_send_receipts_command_kind_check,
  drop constraint takeoff_item_send_receipts_send_identity_check,
  drop constraint takeoff_item_send_receipts_format_version_check,
  add constraint takeoff_item_send_receipts_command_kind_check check (command_kind in ('send','revise','redistribute','copy','verticals')),
  add constraint takeoff_item_send_receipts_send_identity_check check (
    (command_kind='send')=(job_id is not null) and (command_kind='copy')=(request_id is null)
    and (command_kind<>'verticals' or not version_created)),
  add constraint takeoff_item_send_receipts_format_version_check check (
    case when command_kind='verticals' then format_version=2 else format_version=1 end);

create table public.takeoff_item_vertical_send_parts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  version_id uuid not null references public.estimate_versions(id) on delete cascade,
  item_id uuid not null,
  target_id uuid not null,
  receipt_id uuid not null,
  source_part_id uuid not null,
  source_revision integer not null check (source_revision>0),
  measure text not null check (measure in ('length','slabs')),
  quantity numeric not null check (quantity>0 and quantity<=999999999.999 and quantity=round(quantity,3)
    and (measure<>'slabs' or quantity=trunc(quantity))),
  unit text not null check (length(unit) between 1 and 16),
  unit_code text not null check (length(unit_code)>0),
  selection jsonb not null check (jsonb_typeof(selection)='object'),
  state text not null default 'live' check (state in ('live','replaced')),
  replaced_at timestamptz,
  replaced_by_receipt_id uuid,
  copied_from_part_id uuid,
  created_at timestamptz not null default statement_timestamp(),
  constraint takeoff_vertical_send_life_check check ((state='live')=(replaced_at is null)
    and (replaced_at is null)=(replaced_by_receipt_id is null)),
  constraint takeoff_vertical_send_target_fkey foreign key(target_id,tenant_id,project_id,version_id,item_id)
    references public.takeoff_item_send_targets(id,tenant_id,project_id,version_id,item_id)
    on delete no action deferrable initially deferred,
  constraint takeoff_vertical_send_receipt_fkey foreign key(receipt_id,tenant_id,project_id,version_id)
    references public.takeoff_item_send_receipts(id,tenant_id,project_id,version_id)
    on delete no action deferrable initially deferred
);
create unique index takeoff_vertical_send_one_live on public.takeoff_item_vertical_send_parts(tenant_id,project_id,version_id,item_id)
  where state='live';
create index takeoff_vertical_send_by_target on public.takeoff_item_vertical_send_parts(target_id);
create index takeoff_vertical_send_by_receipt on public.takeoff_item_vertical_send_parts(receipt_id);
create index takeoff_vertical_send_by_version on public.takeoff_item_vertical_send_parts(version_id,item_id);
alter table public.takeoff_item_vertical_send_parts enable row level security;
revoke all on public.takeoff_item_vertical_send_parts from public,anon,authenticated,service_role;
grant select on public.takeoff_item_vertical_send_parts to authenticated,service_role;
create policy takeoff_vertical_send_reader on public.takeoff_item_vertical_send_parts for select to authenticated using
  ((select private.can_access_takeoff_scope(tenant_id,project_id,version_id,false)));
-- As for plan sends, only the owner inside a checked writer changes a journal. Direct service writes are refused.
create trigger takeoff_vertical_send_writer before insert or update or delete on public.takeoff_item_vertical_send_parts
  for each row execute function private.refuse_takeoff_item_vertical_part_direct_write();

-- Amend the owning functions at checked anchors. Retain every intervening fix to the plan and copy writers.
do $migration$
declare patch record; body text;
  carry regprocedure:='private.takeoff_item_send_carry_copy(uuid,uuid)'::regprocedure;
  writer regprocedure:='private.apply_takeoff_item_send_plan(uuid,uuid,boolean,jsonb,uuid,jsonb,boolean)'::regprocedure;
  revision regprocedure:='public.preview_takeoff_contribution_revision(uuid,uuid,uuid,uuid,uuid,boolean,jsonb)'::regprocedure;
  redistribute regprocedure:='public.preview_takeoff_item_redistribution(uuid,uuid,uuid,uuid,uuid,text,boolean,jsonb)'::regprocedure;
begin
  for patch in select * from (values
    (carry,'      or exists (select 1 from public.takeoff_item_send_sections as section',
      $s$      or exists (select from public.takeoff_item_vertical_send_parts v where v.receipt_id=receipt.id
        and v.state='live' and target_map ? v.target_id::text)
      or exists (select 1 from public.takeoff_item_send_sections as section$s$),
    (carry,'  insert into public.takeoff_item_send_sections (tenant_id',
      $s$  insert into public.takeoff_item_vertical_send_parts(tenant_id,project_id,version_id,item_id,target_id,receipt_id,
        source_part_id,source_revision,measure,quantity,unit,unit_code,selection,copied_from_part_id)
      select v.tenant_id,v.project_id,p_copy_version_id,v.item_id,(target_map->>v.target_id::text)::uuid,
        (receipt_map->>v.receipt_id::text)::uuid,v.source_part_id,v.source_revision,v.measure,v.quantity,
        v.unit,v.unit_code,v.selection,v.id
      from public.takeoff_item_vertical_send_parts v where v.version_id=p_source_version_id and v.state='live'
        and target_map ? v.target_id::text;
  insert into public.takeoff_item_send_sections (tenant_id$s$),
    ('private.takeoff_measure_printed_gap(jsonb,uuid)'::regprocedure,'part->>''job_id''<>p_job::text',
      'part->>''job_id'' is distinct from p_job::text'),
    ('private.geometry_net_send_quantity(public.estimate_items,numeric,uuid,uuid[],jsonb)'::regprocedure,
      'val->>''job_id''<>p_job::text','val->>''job_id'' is distinct from p_job::text'),
    (redistribute,'  if p_mode is null',
      $s$  if exists(select from public.takeoff_item_vertical_send_parts v where
        (v.tenant_id,v.project_id,v.version_id,v.item_id)=(p_tenant,p_project,p_version,p_item) and v.state='live') then
        raise exception 'TAKEOFF_VERTICAL_REDISTRIBUTION' using errcode='55000';
      end if;
  if p_mode is null$s$),
    (revision,$s$    item := (change->>'item_id')::uuid;$s$,
      $s$    item := (change->>'item_id')::uuid;
    if exists(select from public.takeoff_item_vertical_send_parts v where
      (v.tenant_id,v.project_id,v.version_id,v.item_id)=(p_tenant,p_project,p_version,item) and v.state='live') then
      blockers:=blockers||jsonb_build_array(jsonb_build_object('reason','part_not_isolated','item_id',item,
        'message','Retirez la part verticale du devis avant de réviser cet apport de plan.'));
      continue;
    end if;$s$),
    ('public.enforce_takeoff_apply_security()'::regprocedure,
      'or exists (select 1 from public.takeoff_item_send_parts as part where part.target_id = target.id and part.state = ''live'')',
      $s$or exists (select from public.takeoff_item_vertical_send_parts v where v.target_id=target.id and v.state='live')
          or exists (select 1 from public.takeoff_item_send_parts as part where part.target_id = target.id and part.state = 'live')$s$),
    (writer,'  -- The whole list:',$s$  -- An old contract cannot silently drop a vertical, even by omitting its target.
  if exists(select from public.takeoff_item_vertical_send_parts v
    join jsonb_array_elements(job_parts) j on (j->>'item_id')::uuid=v.item_id
    where v.tenant_id=tenant and v.version_id=target_version and v.state='live')
    and plan->'version' is distinct from '2'::jsonb then
    raise exception 'TAKEOFF_VERTICAL_CONTRACT_REQUIRED' using errcode='40001';
  end if;
  -- The whole list:$s$),
    (writer,'      reference := null;', $s$      select kept_sum+coalesce(sum(v.quantity),0),all_sum+coalesce(sum(v.quantity),0),
        parts_count+count(*) into kept_sum,all_sum,parts_count from public.takeoff_item_vertical_send_parts v
        where v.target_id=live_target_id and v.state='live';
      reference := null;$s$),
    ('private.takeoff_item_send_plan_valid(jsonb)'::regprocedure,'p_plan -> ''version'' = ''1''::jsonb',
      'p_plan -> ''version'' in (''1''::jsonb,''2''::jsonb)'),
    ('private.guard_takeoff_item_send_write()'::regprocedure,'  -- A move keeps',
      $s$  if tg_op='UPDATE' and tg_table_name='takeoff_item_send_targets' and current_user<>'service_role'
        and nullif(current_setting('mergeone.vertical_withdrawal',true),'')=to_jsonb(old)->>'id' then
        if new.estimate_item_id is null and new.vacated_compartment_key=old.compartment_key
          and new.compartment_key='vacated:'||old.id and to_jsonb(old)-array['estimate_item_id','compartment_key','vacated_compartment_key']
            =to_jsonb(new)-array['estimate_item_id','compartment_key','vacated_compartment_key']
          and not exists(select from public.takeoff_item_send_parts p where p.target_id=old.id and p.state='live')
          and not exists(select from public.takeoff_item_vertical_send_parts p where p.target_id=old.id and p.state='live') then
          return new;
        end if;
      end if;
  -- A move keeps$s$)
  ) patches(proc,anchor,replacement) loop
    body:=pg_get_functiondef(patch.proc);
    if (length(body)-length(replace(body,patch.anchor,'')))/length(patch.anchor)<>1 then
      raise exception 'Expected one anchor in %: %',patch.proc,patch.anchor;
    end if;
    execute replace(body,patch.anchor,patch.replacement);
  end loop;
end;
$migration$;

alter table public.takeoff_item_send_targets drop constraint takeoff_item_send_targets_dpgf_check,
  add constraint takeoff_item_send_targets_dpgf_check check ((breakdown='dpgf')=(line_kind='dpgf_line')
    and (breakdown='dpgf')=(coalesce(vacated_compartment_key,compartment_key)='dpgf'));
commit;
