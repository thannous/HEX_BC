-- A vertical is an affaire source. Its sent revision belongs to one estimate version, independently of any job.
begin;
set local lock_timeout = '5s';
lock table public.estimate_versions, public.takeoff_item_vertical_parts,
  public.takeoff_item_send_targets, public.takeoff_item_send_receipts in access exclusive mode;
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
    case when command_kind='verticals' then format_version=2 when command_kind='send' then format_version in (1,2) else format_version=1 end);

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

-- A copied DPGF target keeps only the coverage evidence, independently of the original version.
create table private.takeoff_copied_plan_coverage (
  target_id uuid primary key references public.takeoff_item_send_targets(id) on delete cascade,
  sources jsonb not null check (jsonb_typeof(sources)='array')
);
revoke all on private.takeoff_copied_plan_coverage from public,anon,authenticated,service_role;

-- Quantitative identity of native contributions, including a source whose plan part has since been replaced.
create function private.vertical_native_sources(p_target uuid) returns jsonb language sql stable set search_path='' as $$
  with sources as (
    select p.job_id,unnest(p.observation_ids||p.takeoff_item_ids) as source_id
    from public.takeoff_item_send_parts p where p.target_id=p_target
    union
    select (part->>'job_id')::uuid,source_id::uuid
    from private.takeoff_copied_plan_coverage c
      cross join lateral jsonb_array_elements(c.sources) part
      cross join lateral jsonb_array_elements_text(part->'ids') source_id
    where c.target_id=p_target
  ), jobs as (
    select job_id,jsonb_agg(source_id order by source_id) as ids from sources group by job_id
  )
  select coalesce(jsonb_agg(to_jsonb(jobs) order by job_id),'[]') from jobs
$$;
revoke all on function private.vertical_native_sources(uuid) from public,anon,authenticated,service_role;

-- A manual line is free of the active target. Remember its address solely to require explicit reattachment.
create table private.takeoff_vertical_retained_lines (
  tenant_id uuid not null, project_id uuid not null, version_id uuid not null references public.estimate_versions(id) on delete cascade,
  item_id uuid not null, line_id uuid not null, -- historical address, retained even if the member deletes the manual line
  receipt_id uuid not null,
  primary key(version_id,item_id),
  foreign key(receipt_id,tenant_id,project_id,version_id)
    references public.takeoff_item_send_receipts(id,tenant_id,project_id,version_id) deferrable initially deferred
);
revoke all on private.takeoff_vertical_retained_lines from public,anon,authenticated,service_role;

-- Unknown fields can be specified later. Two known, different values cannot share a quantity.
create function private.vertical_identity_conflicts(stored jsonb,incoming jsonb)
returns boolean language sql immutable set search_path='' as $$
  select exists(select from unnest(array['basis','network','material','diameter']) field
    where stored->>field is not null and incoming->>field is not null and stored->>field<>incoming->>field)
$$;
create function private.vertical_target_identity(t public.takeoff_item_send_targets,v public.takeoff_item_vertical_send_parts)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('basis',coalesce(v.selection#>>'{identity,basis}',t.basis,max(p.basis)),
    'network',coalesce(v.selection#>>'{identity,network}',t.network,max(p.network)),
    'material',coalesce(v.selection#>>'{identity,material}',t.material,max(p.material)),
    'diameter',coalesce(v.selection#>>'{identity,diameter}',t.diameter,max(p.diameter)))
  from public.takeoff_item_send_parts p where p.target_id=t.id and p.state='live'
$$;
revoke all on function private.vertical_identity_conflicts(jsonb,jsonb),
  private.vertical_target_identity(public.takeoff_item_send_targets,public.takeoff_item_vertical_send_parts)
  from public,anon,authenticated,service_role;

-- Both contracts use the same eligible DB answers and the frozen journal, including displaced lines.
create function private.vertical_plan_facts(p_tenant uuid,p_version uuid,p_parts jsonb)
returns jsonb language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'item_id',v.item_id,'estimate_item_id',t.estimate_item_id,
    'quantity',v.quantity,'unit_code',v.unit_code,'native_sources',
    case when t.breakdown='dpgf' then private.vertical_native_sources(t.id) else '[]'::jsonb end) || private.vertical_target_identity(t,v) order by v.item_id),'[]')
  from public.takeoff_item_vertical_send_parts v join public.takeoff_item_send_targets t on t.id=v.target_id
  where v.tenant_id=p_tenant and v.version_id=p_version and v.state='live'
    and exists(select from jsonb_array_elements(p_parts) j where (j->>'item_id')::uuid=v.item_id)
$$;
revoke all on function private.vertical_plan_facts(uuid,uuid,jsonb) from public,anon,authenticated,service_role;

-- Amend the owning functions at checked anchors. Retain every intervening fix to the plan and copy writers.
do $migration$
declare patch record; body text;
  carry regprocedure:='private.takeoff_item_send_carry_copy(uuid,uuid)'::regprocedure;
  writer regprocedure:='private.apply_takeoff_item_send_plan(uuid,uuid,boolean,jsonb,uuid,jsonb,boolean)'::regprocedure;
  revision regprocedure:='public.preview_takeoff_contribution_revision(uuid,uuid,uuid,uuid,uuid,boolean,jsonb)'::regprocedure;
  redistribute regprocedure:='public.preview_takeoff_item_redistribution(uuid,uuid,uuid,uuid,uuid,text,boolean,jsonb)'::regprocedure;
begin
  for patch in select * from (values
    (carry,'    and not exists(select 1 from public.takeoff_item_send_receipts r where r.version_id=p_source_version_id',
      $s$    and not exists(select from private.takeoff_vertical_retained_lines k where k.version_id=p_source_version_id)
    and not exists(select 1 from public.takeoff_item_send_receipts r where r.version_id=p_source_version_id$s$),
    (carry,'      or exists (select 1 from public.takeoff_item_send_sections as section',
      $s$      or exists (select from private.takeoff_vertical_retained_lines k where k.version_id=p_source_version_id
        and k.receipt_id=receipt.id and line_map ? k.line_id::text)
      or exists (select from public.takeoff_item_vertical_send_parts v where v.receipt_id=receipt.id
        and v.state='live' and target_map ? v.target_id::text)
      or exists (select 1 from public.takeoff_item_send_sections as section$s$),
    (carry,'  insert into public.takeoff_item_send_sections (tenant_id',
      $s$  insert into private.takeoff_copied_plan_coverage(target_id,sources)
    select (target_map->>t.id::text)::uuid, coverage.sources
    from public.takeoff_item_send_targets t cross join lateral (select private.vertical_native_sources(t.id) as sources) coverage
    where t.version_id=p_source_version_id and t.breakdown='dpgf' and target_map ? t.id::text and coverage.sources<>'[]';
  insert into private.takeoff_vertical_retained_lines(tenant_id,project_id,version_id,item_id,line_id,receipt_id)
    select k.tenant_id,k.project_id,p_copy_version_id,k.item_id,(line_map->>k.line_id::text)::uuid,(receipt_map->>k.receipt_id::text)::uuid
    from private.takeoff_vertical_retained_lines k where k.version_id=p_source_version_id and line_map ? k.line_id::text;
  insert into public.takeoff_item_vertical_send_parts(tenant_id,project_id,version_id,item_id,target_id,receipt_id,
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
    (writer,$s$'format_version', 1, 'job_id'$s$,$s$'format_version', (plan->>'version')::integer, 'job_id'$s$),
    (writer,'target_version, request, 1, actor',$s$target_version, request, (plan->>'version')::integer, actor$s$),
    (writer,'        else false end as valid,coalesce(dialog.on_page,false) as on_page',
      $s$        else winner.skip_id is null and plan->>'version'='2'
          and m.excluded->>'reason' in ('vertical_reattach','vertical_target_unavailable','vertical_history_ambiguous')
          and m.omission->>'reason'=m.excluded->>'reason'
          and private.vertical_plan_omission(tenant,target_version,launch.item_list_revision_id,target_job_id,winner.item_id,job_parts)=m.excluded->>'reason'
        end as valid,coalesce(dialog.on_page,false) as on_page$s$),
    (writer,$s$c.on_page and i.omission->>'reason' in ('entry_suspended','left_out')$s$,
      $s$c.on_page and i.omission->>'reason' in ('entry_suspended','left_out',
        'vertical_reattach','vertical_target_unavailable','vertical_history_ambiguous')$s$),
    (writer,'  -- The whole list:',$s$  -- An old contract cannot silently drop a vertical, even by omitting its target.
  if exists(select from public.takeoff_item_vertical_send_parts v
    join jsonb_array_elements(job_parts) j on (j->>'item_id')::uuid=v.item_id
    where v.tenant_id=tenant and v.version_id=target_version and v.state='live'
    union all select from private.takeoff_vertical_retained_lines k join jsonb_array_elements(job_parts) j on (j->>'item_id')::uuid=k.item_id
      where k.tenant_id=tenant and k.version_id=target_version)
    and plan->'version' is distinct from '2'::jsonb then
    raise exception 'TAKEOFF_ITEM_SEND_PREVIEW_STALE' using errcode='40001', detail='{"reason":"vertical_contract_required"}';
  end if;
  if exists(select from private.takeoff_vertical_retained_lines k join jsonb_array_elements(plan->'targets') j on (j->>'item_id')::uuid=k.item_id
    where k.version_id=target_version and k.tenant_id=tenant) then raise exception 'TAKEOFF_ITEM_SEND_PREVIEW_STALE' using errcode='40001', detail='{"reason":"vertical_reattach_required"}'; end if;
  if plan->>'version'='2' and private.vertical_plan_facts(tenant,target_version,job_parts) is distinct from plan->'sent_verticals' then
    raise exception 'TAKEOFF_VERTICAL_CHANGED' using errcode='40001';
  end if;
  if exists(select from jsonb_array_elements(plan->'targets') j
    join public.takeoff_item_vertical_send_parts v on v.version_id=target_version and v.item_id=(j->>'item_id')::uuid and v.state='live'
    join public.takeoff_item_send_targets t on t.id=v.target_id
    where private.vertical_plan_omission(tenant,target_version,launch.item_list_revision_id,target_job_id,v.item_id,job_parts) is not null
      or t.estimate_item_id is null or v.unit_code is distinct from j->>'unit_code' or
      ((t.breakdown in ('together','dpgf') or t.compartment_key=j->>'compartment_key')
        and t.estimate_item_id is distinct from (j#>>'{line,estimate_item_id}')::uuid)) then
    raise exception 'TAKEOFF_VERTICAL_CHANGED' using errcode='40001';
  end if;
  -- The whole list:$s$),
    ('public.read_takeoff_item_send_draft(uuid,uuid,uuid,uuid)'::regprocedure,
      $s$    'earlier_targets', private.takeoff_item_send_earlier_targets(p_tenant_id, p_version_id),$s$,
      $s$    'retained_vertical_items', (select coalesce(jsonb_agg(k.item_id order by k.item_id),'[]') from private.takeoff_vertical_retained_lines k
        where k.version_id=p_version_id and k.tenant_id=p_tenant_id
          and exists(select from private.takeoff_item_send_resolved_parts(p_tenant_id,p_project_id,p_job_id,unit_pages) j
            where (j->>'item_id')::uuid=k.item_id)),
    'sent_verticals', private.vertical_plan_facts(p_tenant_id,p_version_id,
        (select coalesce(jsonb_agg(j),'[]') from private.takeoff_item_send_resolved_parts(p_tenant_id,p_project_id,p_job_id,unit_pages) j)),
    'earlier_targets', private.takeoff_item_send_earlier_targets(p_tenant_id, p_version_id),$s$),
    ('private.takeoff_item_send_plan_valid(jsonb)'::regprocedure,'private.takeoff_item_send_keys(p_plan,',
      $s$((p_plan->>'version'='2') = (p_plan ? 'sent_verticals')) and private.takeoff_item_send_keys(p_plan - 'sent_verticals',$s$),
    (writer,$s$if target #>> '{line,kind}' <> 'dpgf_line' and entry_row.origin_kind = 'dpgf'$s$,
      $s$if target #>> '{line,kind}' <> 'dpgf_line' and not exists(
        select from public.takeoff_item_vertical_send_parts v join public.takeoff_item_send_targets t on t.id=v.target_id
        where v.version_id=target_version and v.item_id=entry_row.item_id and v.state='live'
          and t.breakdown='together' and t.estimate_item_id=(target#>>'{line,estimate_item_id}')::uuid)
      and entry_row.origin_kind = 'dpgf'$s$),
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

-- The same run keys and eligibility as rubricLines/runQuantities. Old callers need no change to their payload.
create function private.vertical_spelling_key(val text, diameter boolean) returns text language sql immutable set search_path='' as $$
  with folded as (select regexp_replace(lower(normalize(coalesce(val,''),NFKC)),'[[:space:]]','','g') k),
  size as (select regexp_replace(k,'mm$','') s from folded)
  select case when not diameter then k when s ~ '^(ø|⌀|∅|diam[èe]tre|diam\.?)'
    then 'ø:'||regexp_replace(s,'^(ø|⌀|∅|diam[èe]tre|diam\.?)','')
    when s ~ '^dn' then 'dn:'||substr(s,3) else s end from folded,size
$$;
create function private.vertical_part_marks(p public.takeoff_item_vertical_parts) returns jsonb
language sql stable set search_path='' as $$
  with eligible as (
    select v.id,v.rank,v.nature||'.'||v.number name,
      private.takeoff_vertical_route_ok(p.tenant_id,p.project_id,
        (select jsonb_agg(jsonb_build_object('bottom_level_id',r.bottom_level_id,'top_level_id',r.top_level_id) order by r.position)
          from public.takeoff_vertical_runs r where r.vertical_id=v.id)) route_ok
    from public.takeoff_verticals v where (v.tenant_id,v.project_id)=(p.tenant_id,p.project_id)
      and case p.scope_kind when 'all' then true when 'outside' then v.shaft_id is null else v.shaft_id=p.shaft_id end
  ), matched as (
    select v.id,v.rank,v.name,v.route_ok and bool_or(case when p.measure='slabs' then
      a.building=b.building and a.rank<b.rank
      when r.typed_height_m is not null then (a.id is not null or r.bottom_level_label is null)
        and (b.id is not null or r.top_level_label is null)
      else a.building=b.building and a.altitude_datum=b.altitude_datum and b.altitude_m>a.altitude_m end) counted
    from eligible v join public.takeoff_verticals vv on vv.id=v.id join public.takeoff_vertical_runs r on r.vertical_id=v.id
      left join public.takeoff_building_levels a on a.id=r.bottom_level_id left join public.takeoff_building_levels b on b.id=r.top_level_id
    where exists(select from jsonb_array_elements(p.lines) l where l->>'nature'=vv.nature
      and l->>'material_key'=private.vertical_spelling_key(r.material,false) and l->>'diameter_key'=private.vertical_spelling_key(r.diameter,true))
    group by v.id,v.rank,v.name,v.route_ok)
  select case when count(*)=p.verticals_count then jsonb_agg(jsonb_build_object('id',id,'name',name,'counted',coalesce(counted,false)) order by rank,id) end
    from matched
$$;
alter table public.takeoff_item_vertical_parts add column marks jsonb check(marks is null or jsonb_typeof(marks)='array');
-- Revisions are a fast path. When an unrelated family changes, compare only the runs and evidence of the saved selection.
create function private.vertical_selection_current(p public.takeoff_item_vertical_parts,register_ integer,stack_ integer)
returns boolean language plpgsql stable set search_path='' as $$
declare current_marks jsonb; valid_selection boolean;
begin
  if not coalesce(p.active,false) then return false; end if;
  if (p.register_revision,p.stack_revision)=(register_,stack_) then return true; end if;
  if p.marks is null then return false; end if;
  current_marks:=private.vertical_part_marks(p);
  if not (p.marks @> current_marks and current_marks @> p.marks) then return false; end if;
  with marked as (
    select v.id,v.nature,private.takeoff_vertical_route_ok(p.tenant_id,p.project_id,
      (select jsonb_agg(jsonb_build_object('bottom_level_id',r.bottom_level_id,'top_level_id',r.top_level_id) order by r.position)
       from public.takeoff_vertical_runs r where r.vertical_id=v.id)) route_ok
    from public.takeoff_verticals v join jsonb_array_elements(current_marks) m on v.id=(m->>'id')::uuid
  ), quantities as (
    select v.id,selection.line,
      case when v.route_ok then case when p.measure='slabs' then
        case when a.building=b.building and a.rank<b.rank then b.rank-a.rank-case when r.crosses_top_slab then 0 else 1 end end
      else round(r.extra_length_m+case when r.typed_height_m is not null then
        case when (a.id is not null or r.bottom_level_label is null) and (b.id is not null or r.top_level_label is null)
             then r.typed_height_m end
        when a.building=b.building and a.altitude_datum=b.altitude_datum and b.altitude_m>a.altitude_m then b.altitude_m-a.altitude_m end,2) end end q
    from marked v join public.takeoff_vertical_runs r on r.vertical_id=v.id
    left join public.takeoff_building_levels a on a.id=r.bottom_level_id left join public.takeoff_building_levels b on b.id=r.top_level_id
    join jsonb_array_elements(p.lines) selection(line) on selection.line->>'nature'=v.nature
      and selection.line->>'material_key'=private.vertical_spelling_key(r.material,false)
      and selection.line->>'diameter_key'=private.vertical_spelling_key(r.diameter,true)
  )
  select count(distinct line)=jsonb_array_length(p.lines) and count(distinct id)=p.verticals_count
    and count(*) filter(where q is null)=p.left_out_count and
    p.quantity=case when p.measure='slabs' then sum(q) else round(sum(q)/private.takeoff_item_send_length_factor(p.unit),2) end
    into valid_selection from quantities;
  return coalesce(valid_selection,false);
end;
$$;
revoke all on function private.vertical_selection_current(public.takeoff_item_vertical_parts,integer,integer) from public,anon,authenticated,service_role;

create function private.freeze_vertical_part_marks() returns trigger language plpgsql set search_path='' as $$
begin
  if new.active then new.marks:=private.vertical_part_marks(new); end if;
  return new;
end;
$$;
-- PostgreSQL fires same-event triggers by name. The existing direct-writer guard must run first.
create trigger takeoff_item_vertical_parts_writer_marks before insert or update on public.takeoff_item_vertical_parts for each row
  execute function private.freeze_vertical_part_marks();
revoke all on function private.vertical_spelling_key(text,boolean),private.vertical_part_marks(public.takeoff_item_vertical_parts),
  private.freeze_vertical_part_marks() from public,anon,authenticated,service_role;
do $$ declare proc regprocedure:='private.takeoff_item_vertical_part_json(public.takeoff_item_vertical_parts)'::regprocedure; body text;
begin
  body:=pg_get_functiondef(proc);
  if strpos(body,'''set_at'', p.set_at)')=0 then raise exception 'Missing 2c source formatter'; end if;
  execute replace(body,'''set_at'', p.set_at)',
    $s$'set_at', p.set_at) || case when p.marks is null then '{}'::jsonb else jsonb_build_object('marks',p.marks) end$s$);
end; $$;

-- The plan and vertical use the same section keys. A section with the same title is never proof of identity.
create function private.vertical_send_path(sections jsonb, with_dpgf boolean, compartment text)
returns jsonb language plpgsql immutable set search_path='' as $$
declare path jsonb:='[]'; part jsonb; path_key text:='list:';
begin
  if with_dpgf then
    path:=jsonb_build_array(jsonb_build_object('key','complement','title','Compléments du métré hors DPGF'));
    part:=sections->-1;
    if part is not null then path:=path||jsonb_build_object('key','complement/'||(part->>'id'),'title',part->>'title'); end if;
  else
    for part in select value from jsonb_array_elements(sections) loop
      path_key:=path_key||case when path='[]' then '' else '/' end||(part->>'id');
      path:=path||jsonb_build_object('key',path_key,'title',part->>'title');
    end loop;
    if path='[]' then path:=jsonb_build_array(jsonb_build_object('key','list:','title','Métré')); end if;
  end if;
  if compartment='unallocated' then
    path:=path||jsonb_build_object('key',(path#>>'{-1,key}')||'/unallocated','title','Non réparti');
  end if;
  return path;
end;
$$;
revoke all on function private.vertical_send_path(jsonb,boolean,text) from public,anon,authenticated,service_role;

-- Resolve each indivisible historic block against native history, including replaced contributions.
-- An old block acknowledged by the native journal stays replaced. Keep unmatched blocks, and flag partial matches.
create function private.vertical_source_history(p_metadata jsonb,p_incoming uuid,p_native jsonb)
returns table(metadata jsonb, ambiguous boolean) language sql immutable set search_path='' as $$
  with policy as (select p_metadata->'takeoff_quantity_policy' as value), blocks as (
    select b,ord from policy cross join lateral jsonb_array_elements(case
      when value->'version'='2' and jsonb_typeof(value->'contributions')='array' then value->'contributions'
      when jsonb_typeof(value->'measured_quantity')='number' then jsonb_build_array(value)
      else '[]'::jsonb end) with ordinality x(b,ord)
  ), coverage as (
    select b,ord,(select count(*) from jsonb_array_elements_text(b->'item_ids') as ids(source_id) where exists(
      select from jsonb_array_elements(p_native) n where n->>'job_id'=b->>'job_id' and (n->'ids') ? ids.source_id)) matches
    from blocks where jsonb_typeof(b->'item_ids')='array' and b->>'job_id' is distinct from p_incoming::text
  )
  select case when (select value->'version' from policy)='2' then jsonb_set(p_metadata,'{takeoff_quantity_policy,contributions}',
    coalesce(jsonb_agg(b order by ord) filter(where matches=0),'[]'))
    when coalesce(max(matches),0)>0 or p_metadata#>>'{takeoff_quantity_policy,job_id}'=p_incoming::text then p_metadata-'takeoff_quantity_policy' else p_metadata end,
    coalesce(bool_or(matches>0 and matches<jsonb_array_length(b->'item_ids')),false) from coverage
$$;
revoke all on function private.vertical_source_history(jsonb,uuid,jsonb) from public,anon,authenticated,service_role;

-- Called by the writer after it has locked this draft and resolved the incoming job's parts.
create function private.vertical_plan_omission(p_tenant uuid,p_version uuid,p_revision uuid,p_job uuid,p_item uuid,p_parts jsonb)
returns text language plpgsql stable set search_path='' as $$
declare
  sent public.takeoff_item_vertical_send_parts;
  target public.takeoff_item_send_targets;
  entry public.takeoff_list_revision_entries;
  metadata jsonb;
begin
  if exists(select from private.takeoff_vertical_retained_lines k where (k.tenant_id,k.version_id,k.item_id)=(p_tenant,p_version,p_item))
    then return 'vertical_reattach'; end if;
  select * into sent from public.takeoff_item_vertical_send_parts v where (v.tenant_id,v.version_id,v.item_id)=(p_tenant,p_version,p_item) and v.state='live';
  if not found then return null; end if;
  select * into strict target from public.takeoff_item_send_targets t where t.id=sent.target_id;
  select * into strict entry from public.takeoff_list_revision_entries e where e.revision_id=p_revision and e.item_id=p_item;
  if target.estimate_item_id is null or exists(select from jsonb_array_elements(p_parts) j where (j->>'item_id')::uuid=p_item and
      (private.takeoff_item_send_unit(j->>'unit') is distinct from sent.unit_code
       or private.vertical_identity_conflicts(private.vertical_target_identity(target,sent),jsonb_build_object(
         'basis',coalesce(private.takeoff_item_send_folded(j->>'basis'),private.takeoff_item_send_folded(entry.measurement_basis)),
         'network',private.takeoff_item_send_folded(entry.qualifiers->>'network'),
         'material',private.takeoff_item_send_folded(entry.qualifiers->>'material'),
         'diameter',private.takeoff_item_send_diameter(entry.qualifiers->>'diameter')))))
    or exists(select from public.takeoff_item_send_targets t join public.takeoff_item_send_parts p on p.target_id=t.id and p.state='live'
      where t.version_id=p_version and t.item_id=p_item and t.breakdown='dpgf' and t.estimate_item_id is not null and t.estimate_item_id<>target.estimate_item_id)
    then return 'vertical_target_unavailable'; end if;
  if target.breakdown='dpgf' then
    select i.source_metadata into metadata from public.estimate_items i where i.id=target.estimate_item_id and i.source_provider='dpgf';
    if (select h.ambiguous from private.vertical_source_history(metadata,p_job,private.vertical_native_sources(target.id)) h)
      then return 'vertical_history_ambiguous'; end if;
  end if;
  return null;
end;
$$;
revoke all on function private.vertical_plan_omission(uuid,uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;

do $$ declare proc regprocedure:='private.apply_takeoff_item_send_plan(uuid,uuid,boolean,jsonb,uuid,jsonb,boolean)'::regprocedure;
  body text:=pg_get_functiondef(proc);
  anchor text:='      reference := null;';
begin
  if strpos(body,anchor)=0 then raise exception 'Missing plan DPGF composition'; end if;
  execute replace(body,anchor,$s$      if plan->>'version'='2' and line.source_provider='dpgf'
        and exists(select from public.takeoff_item_vertical_send_parts v where v.target_id=live_target_id and v.state='live') then
        if (select h.ambiguous from private.vertical_source_history(line.source_metadata,target_job_id,private.vertical_native_sources(live_target_id)) h) then
          raise exception 'TAKEOFF_VERTICAL_HISTORY_AMBIGUOUS' using errcode='40001';
        end if;
        line.source_metadata := (select h.metadata from private.vertical_source_history(line.source_metadata,target_job_id,private.vertical_native_sources(live_target_id)) h);
      end if;
$s$||anchor);
end; $$;

create function private.vertical_send_line(p_tenant uuid,p_project uuid,p_version uuid,p_item uuid,p_choice jsonb,
  p_revision public.takeoff_list_revisions,p_register integer,p_stack integer,p_depth integer,p_with_dpgf boolean,
  p_hidden boolean)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  source public.takeoff_item_vertical_parts;
  sent public.takeoff_item_vertical_send_parts;
  prior public.takeoff_item_vertical_send_parts;
  entry public.takeoff_list_revision_entries;
  target public.takeoff_item_send_targets;
  line public.estimate_items;
  candidate_ids uuid[];
  holds_import boolean;
  holds_list_import boolean;
  line_id uuid;
  mode_ text;
  compartment text;
  path jsonb;
  reference numeric;
  held numeric;
  protective numeric;
  plan_count integer;
  historical_count integer;
  factor numeric;
  expected numeric;
  after_qty numeric;
  final_measured numeric;
  usage_kind text;
  reason text;
  action_ text:='set';
  status_ text:='not_sent';
  decision text:=p_choice->>'action';
  selection_current boolean;
  identity_changed boolean;
  incoming_identity jsonb;
  stored_identity jsonb;
  unit_ text;
  historical record;
  kept_line uuid;
  last_receipt uuid;
  gap numeric;
  gap_review boolean:=false;
begin
  select * into entry from public.takeoff_list_revision_entries e where e.revision_id=p_revision.id and e.item_id=p_item;
  select * into source from public.takeoff_item_vertical_parts v where
    (v.tenant_id,v.project_id,v.item_id)=(p_tenant,p_project,p_item);
  selection_current:=private.vertical_selection_current(source,p_register,p_stack);
  select * into prior from public.takeoff_item_vertical_send_parts v where
    (v.tenant_id,v.project_id,v.version_id,v.item_id)=(p_tenant,p_project,p_version,p_item)
    order by (v.state='live') desc,v.created_at desc,v.id limit 1;
  if prior.state='live' then sent:=prior; end if;
  last_receipt:=coalesce(prior.replaced_by_receipt_id,prior.receipt_id);
  if sent.id is null then
    select k.line_id,k.receipt_id into kept_line,last_receipt from private.takeoff_vertical_retained_lines k
      where (k.version_id,k.item_id,k.tenant_id)=(p_version,p_item,p_tenant);
    last_receipt:=coalesce(last_receipt,prior.replaced_by_receipt_id,prior.receipt_id);
    if last_receipt is not null then status_:='withdrawn'; end if;
  end if;
  if sent.id is not null then
    select * into strict target from public.takeoff_item_send_targets t where t.id=sent.target_id;
    mode_:=target.breakdown;
    line_id:=target.estimate_item_id;
    if decision is distinct from 'withdraw' and exists(select from public.takeoff_item_send_targets t
      join public.takeoff_item_send_parts p on p.target_id=t.id and p.state='live'
      where t.version_id=p_version and t.item_id=p_item and t.id<>target.id
        and (t.breakdown<>target.breakdown or t.compartment_key=target.compartment_key)) then
      reason:='Deux cibles du devis reçoivent déjà les apports de ce poste.';
    end if;
  end if;
  if sent.id is null then
    select count(distinct t.breakdown),min(t.breakdown) into plan_count,mode_ from public.takeoff_item_send_targets t
      where t.version_id=p_version and t.item_id=p_item and (t.estimate_item_id is not null or exists(
        select from public.takeoff_item_send_parts part where part.target_id=t.id and part.state='live'))
      -- If every line disappeared, its live plan parts still establish the poste's breakdown.
      group by (t.estimate_item_id is not null) order by (t.estimate_item_id is not null) desc limit 1;
    if plan_count>1 then reason:='Plusieurs découpages alimentent ce poste.'; end if;
    if mode_ is null and entry.origin_kind='dpgf' then
      -- The plan send's address: a DPGF poste goes to its import's line while the draft holds one, to a new « Ensemble »
      -- line when the draft holds only the list's other imports, and nowhere while the draft holds none of them.
      select coalesce(bool_or(lower(i.source_metadata->>'import_id')=lower(entry.origin->>'importId')),false),
        coalesce(bool_or(lower(i.source_metadata->>'import_id') in (select lower(e.origin->>'importId')
          from public.takeoff_list_revision_entries e where e.revision_id=p_revision.id and e.origin_kind='dpgf')),false)
        into holds_import,holds_list_import
        from public.estimate_items i where i.version_id=p_version and i.tenant_id=p_tenant and i.item_type='line'
          and i.source_provider='dpgf';
      if holds_import then mode_:='dpgf';
      elsif not holds_list_import then
        reason:=coalesce(reason,'La liste des postes vient de la DPGF, mais ce brouillon n’en contient aucune ligne. Importez-la d’abord.');
      end if;
    end if;
    mode_:=coalesce(mode_,'together');
    compartment:=case when mode_ in ('dpgf','together') then mode_ else 'unallocated' end;
    select * into target from public.takeoff_item_send_targets t where t.version_id=p_version and t.item_id=p_item
      and t.breakdown=mode_ and t.compartment_key=compartment and t.estimate_item_id is not null;
    if exists(select from public.takeoff_item_send_targets lost
      join public.takeoff_item_send_parts part on part.target_id=lost.id and part.state='live'
      where lost.version_id=p_version and lost.item_id=p_item and lost.estimate_item_id is null
        and (lost.breakdown,lost.compartment_key)=(mode_,compartment)) then
      reason:='Ligne de plan supprimée. Le rattachement à une nouvelle ligne est indisponible.';
    end if;
    line_id:=target.estimate_item_id;
    if kept_line is not null then
      if line_id is not null and line_id<>kept_line then reason:='Deux lignes du devis correspondent au poste.'; end if;
      line_id:=kept_line;
      if not coalesce((p_choice->>'reattach')::boolean,false) then reason:='Confirmez le rattachement à la ligne conservée.'; end if;
    elsif line_id is null and mode_='dpgf' then
      select array_agg(r.estimate_item_id) into candidate_ids from public.read_estimate_dpgf_raw_rows(p_tenant,p_version) r
        where r.import_id::text=lower(entry.origin->>'importId') and r.raw_row_id::text=lower(entry.origin->>'rawRowId');
      if cardinality(candidate_ids)=1 then line_id:=candidate_ids[1];
      else reason:='La filiation avec une ligne unique de la DPGF doit être prouvée.'; end if;
    end if;
  end if;
  compartment:=case when mode_ in ('dpgf','together') then mode_ else 'unallocated' end;
  path:=private.vertical_send_path(coalesce(entry.sections,'[]'),p_with_dpgf,compartment);
  select * into line from public.estimate_items i where i.id=line_id and i.tenant_id=p_tenant and i.version_id=p_version;
  unit_:=case when decision='withdraw' then sent.unit_code else private.takeoff_item_send_unit(coalesce(source.unit,sent.unit)) end;
  factor:=private.takeoff_item_send_length_factor(unit_);
  select * into historical from private.vertical_source_history(line.source_metadata,null,private.vertical_native_sources(target.id));
  select coalesce(sum(p.quantity),0),count(*) into held,plan_count from public.takeoff_item_send_parts p where p.target_id=target.id and p.state='live';
  if line.source_provider='dpgf' then
    reference:=private.takeoff_item_send_dpgf_reference(p_tenant,line.source_metadata);
    select held+coalesce(sum(h.quantity),0),coalesce(sum(h.protective),0),count(*)
      into held,protective,historical_count from private.takeoff_item_send_legacy_dpgf_parts(historical.metadata,null) h;
  end if;
  protective:=coalesce(protective,0);
  expected:=case when plan_count+coalesce(historical_count,0)>0 or sent.id is not null then
    private.takeoff_item_send_composed(reference,held+coalesce(sent.quantity,0),protective,factor) else reference end;
  line.source_metadata:=historical.metadata;
  expected:=private.geometry_net_send_quantity(line,expected,null,'{}','[]');
  stored_identity:=private.vertical_target_identity(target,sent);
  incoming_identity:=jsonb_build_object('basis',private.takeoff_item_send_folded(entry.measurement_basis),
    'network',private.takeoff_item_send_folded(entry.qualifiers->>'network'),
    'material',private.takeoff_item_send_folded(entry.qualifiers->>'material'),
    'diameter',private.takeoff_item_send_diameter(entry.qualifiers->>'diameter'));
  identity_changed:=target.id is not null and
    (private.vertical_identity_conflicts(stored_identity,incoming_identity)
     or exists(select from public.takeoff_item_send_parts p where p.target_id=target.id and p.state='live'
       and private.vertical_identity_conflicts(to_jsonb(p),incoming_identity)));
  if sent.id is not null then
    status_:=case when source.active and source.revision=sent.source_revision and not p_hidden and entry.item_id is not null
      and selection_current and not identity_changed and line.id is not null
      and line.quantity=expected and private.takeoff_item_send_unit(line.unit_code)=unit_
      and private.takeoff_unit_token(entry.expected_unit)=private.takeoff_unit_token(source.unit)
      then 'sent' else 'stale' end;
  end if;
  if decision='withdraw' then
    if line.id is not null then
      usage_kind:=case when exists(select from public.purchase_order_items i where i.source_estimate_item_id=line.id)
          or exists(select from private.estimate_purchase_transfers t where t.source_item_id=line.id) then 'achat'
        when line.id=any(private.takeoff_redistribution_used_lines(array[line.id])) then 'utilisée'
        when private.takeoff_redistribution_edited(line) or coalesce(line.pu_ht_cents,0)<>0
          or coalesce(line.imposed_pu_ht_cents,0)<>0 or line.quantity is distinct from expected
          or exists(select from public.takeoff_item_send_receipts r where r.id=target.created_by_receipt_id and r.command_kind='copy'
            and (r.write_plan->'protected_targets' is null or r.write_plan->'protected_targets' @> jsonb_build_array(jsonb_build_array(p_item,target.breakdown,target.compartment_key)))) then 'chiffrée ou modifiée' end;
    end if;
    action_:='withdraw';
    if sent.id is null then reason:='Aucune part envoyée à retirer.';
    elsif line.id is null then action_:='detach'; reason:=null;
    elsif private.takeoff_item_send_unit(line.unit_code) is distinct from sent.unit_code
      or (entry.item_id is not null and private.takeoff_item_send_unit(entry.expected_unit) is distinct from sent.unit_code)
      or exists(select from public.takeoff_item_send_parts p where p.target_id=target.id and p.state='live'
        and private.takeoff_item_send_unit(p.unit) is distinct from sent.unit_code)
      or historical.ambiguous then
      if plan_count>0 then action_:='detach';
      else action_:='keep'; end if;
    elsif mode_<>'dpgf' and plan_count=0 then
      action_:=case when usage_kind is null then 'delete' else 'keep' end;
    end if;
    if action_ in ('keep','detach') and line.id is not null and not coalesce((p_choice->>'keep')::boolean,false) then
      reason:='Confirmez la conservation de la ligne et de sa quantité comme saisie.';
    end if;
  elsif entry.item_id is null then reason:='Le poste a quitté la dernière liste.';
  elsif not coalesce(source.active,false) then reason:='Part retirée du poste. Confirmez son retrait du devis.';
  elsif p_hidden then reason:='La part est masquée dans le total retenu de l’affaire.';
  elsif private.takeoff_unit_token(entry.expected_unit) is distinct from private.takeoff_unit_token(source.unit)
    or unit_ is null then reason:='L’unité du poste a changé.';
  elsif identity_changed then reason:='Le réseau, le matériau, le diamètre ou la base de mesure de la cible a changé.';
  elsif not selection_current then reason:='Rubrique modifiée. Mettez à jour la part du poste.';
  elsif (sent.id is not null or kept_line is not null) and line.id is null then reason:='Ligne supprimée. Seul le retrait est possible.';
  elsif line.id is not null and private.takeoff_item_send_unit(line.unit_code) is distinct from unit_ then reason:='L’unité de la ligne a changé.';
  elsif historical.ambiguous then reason:='Un bloc historique recouvre partiellement un apport de plan.';
  elsif line.id is not null and exists(select from public.takeoff_item_send_targets t where t.estimate_item_id=line.id and t.item_id<>p_item)
    then reason:='La ligne alimente déjà un autre poste.';
  elsif line.id is null and jsonb_array_length(path)>p_depth then reason:='Les sections dépassent la profondeur de ce devis.';
  elsif status_='sent' then reason:='Cette révision est déjà au devis.';
  end if;
  final_measured:=held+case when action_='set' then coalesce(source.quantity,0) else 0 end;
  after_qty:=case when action_='delete' then null when action_ in ('keep','detach') then line.quantity else
    private.geometry_net_send_quantity(line,private.takeoff_item_send_composed(reference,final_measured,protective,factor),null,'{}','[]') end;
  if reason is null and action_ in ('set','withdraw') then
    if line.id is not null and line.quantity is distinct from coalesce(expected,0)
      and not coalesce((p_choice->>'recompose')::boolean,false) then reason:='La quantité du devis a été modifiée. Confirmez la recomposition.';
    elsif after_qty<0 or after_qty>999999999.999 or round(after_qty,3)<>after_qty then reason:='La quantité dépasse les limites du devis.';
    end if;
    gap:=greatest(abs(final_measured-reference),private.takeoff_measure_printed_gap(historical.metadata,null));
    gap_review:=reference is not null and gap>reference*0.01;
    if reason is null and gap_review and not coalesce((p_choice->>'accept_gap')::boolean,false) then reason:='Confirmez l’écart avec la référence DPGF.'; end if;
  end if;
  return jsonb_build_object('item_id',p_item,'label',coalesce(entry.label,line.title,'Poste retiré de la liste'),
    'status',status_,'receipt_id',last_receipt,'reason',reason,'action',action_,'usage',usage_kind,'target_id',target.id,
    'estimate_item_id',line.id,'title',coalesce(line.title,entry.label),'line_updated_at',line.updated_at,
    'source',case when source.id is not null then private.takeoff_item_vertical_part_json(source)
      || case when source.marks is null and source.register_revision=p_register and source.stack_revision=p_stack then
        jsonb_strip_nulls(jsonb_build_object('marks',private.vertical_part_marks(source))) else '{}'::jsonb end end,
    'previous',case when sent.id is not null then to_jsonb(sent) end,'mode',mode_,'compartment',compartment,
    'sections',path,'list_sections',entry.sections,'with_dpgf',p_with_dpgf,'unit',unit_,
    'line_unit',case when line.id is null then unit_ else line.unit_code end,
    'basis',coalesce(incoming_identity->>'basis',stored_identity->>'basis'),
    'network',coalesce(incoming_identity->>'network',stored_identity->>'network'),
    'material',coalesce(incoming_identity->>'material',stored_identity->>'material'),
    'diameter',coalesce(incoming_identity->>'diameter',stored_identity->>'diameter'),
    'plan_quantity',held,'reference',reference,'gap',gap,'review_gap',gap_review,'expected_quantity',expected,
    'quantity_before',line.quantity,'quantity_after',after_qty,'ht_before',coalesce(line.line_total_ht_cents,0));
end;
$$;
revoke all on function private.vertical_send_line(uuid,uuid,uuid,uuid,jsonb,public.takeoff_list_revisions,integer,integer,integer,boolean,boolean)
  from public,anon,authenticated,service_role;

-- One SQL snapshot and one canonical digest. The server receives the pricing input to run the TS engine for the preview.
-- Mirror the affine scope of the poste's retained total. Undecided readings never hide an otherwise counted vertical.
create function private.vertical_hidden_items(p_tenant uuid,p_project uuid) returns table(item_id uuid)
language sql stable set search_path='' as $$
  with pairs as materialized (select * from private.takeoff_item_table_pairs(p_tenant,p_project,null)),
  retained as (select part from (select distinct job_id from pairs where job_id is not null) jobs
    cross join lateral private.takeoff_item_send_resolved_parts(p_tenant,p_project,jobs.job_id,'{}') part)
  select e.item_id from public.takeoff_item_entries e where e.tenant_id=p_tenant and e.project_id=p_project and e.plan_logical_id is null
  union select p.item_id from pairs p where p.answer_id is not null group by p.item_id having bool_and(coalesce(p.decision_effective='set_aside',false))
  union select v.item_id from public.takeoff_item_vertical_parts v join retained on (part->>'item_id')::uuid=v.item_id
    where v.tenant_id=p_tenant and v.project_id=p_project and private.takeoff_unit_token(v.unit) is distinct from private.takeoff_unit_token(part->>'unit')
$$;
revoke all on function private.vertical_hidden_items(uuid,uuid) from public,anon,authenticated,service_role;

create function public.preview_takeoff_vertical_send(p_tenant uuid,p_actor uuid,p_project uuid,p_version uuid,p_module boolean,p_choices jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  version_ public.estimate_versions;
  revision_ public.takeoff_list_revisions;
  register_ integer;
  stack_ integer;
  with_dpgf boolean;
  lines_ jsonb;
  canonical jsonb;
  plan_ jsonb;
begin
  perform private.takeoff_redistribution_check_scope(p_tenant,p_actor,p_project,p_version,p_module);
  if jsonb_typeof(p_choices) is distinct from 'array' or jsonb_array_length(p_choices)>1200
    or exists(select from jsonb_array_elements(p_choices) c where private.takeoff_item_send_keys(c,array['item_id','action'],
      array['keep','recompose','accept_gap','reattach']) is not true or private.takeoff_level_json_uuid(c->'item_id') is null
      or (c->>'action' in ('set','withdraw')) is not true or exists(select from jsonb_each(c-array['action','item_id']) f
        where jsonb_typeof(f.value)<>'boolean'))
    or exists(select from jsonb_array_elements(p_choices) c group by (c->>'item_id')::uuid having count(*)>1) then
    raise exception 'VERTICAL_SEND_INVALID' using errcode='22023';
  end if;
  select * into strict version_ from public.estimate_versions v where (v.id,v.tenant_id,v.project_id)=(p_version,p_tenant,p_project);
  if version_.status<>'draft' or version_.seal_hash is not null or version_.calc_engine_version is distinct from 3 then
    raise exception 'VERTICAL_SEND_DRAFT' using errcode='55000';
  end if;
  select * into revision_ from public.takeoff_list_revisions r where r.project_id=p_project and r.tenant_id=p_tenant order by r.revision desc limit 1;
  select r.revision into register_ from public.takeoff_vertical_registers r where r.project_id=p_project and r.tenant_id=p_tenant;
  select s.revision into stack_ from public.takeoff_level_stacks s where s.project_id=p_project and s.tenant_id=p_tenant;
  select exists(select from public.estimate_items i where i.version_id=p_version and i.item_type='line' and i.source_provider='dpgf') into with_dpgf;
  with candidates as (
    select v.item_id from public.takeoff_item_vertical_parts v where v.project_id=p_project and v.tenant_id=p_tenant and v.active
    union select k.item_id from private.takeoff_vertical_retained_lines k where k.version_id=p_version and k.tenant_id=p_tenant
    union select v.item_id from public.takeoff_item_vertical_send_parts v where v.version_id=p_version and v.tenant_id=p_tenant
  ), decisions as (
    select item_id from private.vertical_hidden_items(p_tenant,p_project)
  ), choices as (select (c->>'item_id')::uuid item_id,c from jsonb_array_elements(p_choices) c)
  select coalesce(jsonb_agg(private.vertical_send_line(p_tenant,p_project,p_version,i.item_id,c.c,revision_,register_,coalesce(stack_,0),
    version_.max_section_depth,with_dpgf,d.item_id is not null)
    ||jsonb_build_object('selected',c.item_id is not null) order by i.item_id),'[]') into lines_
  from candidates i left join decisions d using(item_id) left join choices c using(item_id);
  if jsonb_array_length(p_choices)<>(select count(*) from jsonb_array_elements(lines_) l where (l->>'selected')::boolean) then
    raise exception 'VERTICAL_SEND_INVALID' using errcode='22023';
  end if;
  canonical:=private.estimate_v3_canonical_input(p_version);
  plan_:=jsonb_build_object('format_version',2,'version_id',p_version,'project_id',p_project,'list_revision',revision_.revision,
    'updated_at',version_.updated_at,'choices',(select coalesce(jsonb_agg(c order by c->>'item_id'),'[]') from jsonb_array_elements(p_choices) c),
    'lines',lines_,'pricing_digest',private.takeoff_sha256(canonical),'ht_before',version_.total_ht_cents,
    'sections_stamp',(select private.takeoff_sha256(coalesce(jsonb_agg(jsonb_build_array(i.id,i.title,i.parent_id,i.position,i.updated_at)
      order by i.id),'[]')) from public.estimate_items i where i.version_id=p_version and i.item_type='section'));
  return jsonb_build_object('plan',plan_,'digest',private.takeoff_sha256(plan_),'pricing',canonical);
end;
$$;
revoke all on function public.preview_takeoff_vertical_send(uuid,uuid,uuid,uuid,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.preview_takeoff_vertical_send(uuid,uuid,uuid,uuid,boolean,jsonb) to service_role;

create function private.vertical_send_write_line(p_tenant uuid,p_project uuid,p_version uuid,p_receipt uuid,l jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  action_ text:=l->>'action';
  target_ uuid:=(l->>'target_id')::uuid;
  line_ uuid:=(l->>'estimate_item_id')::uuid;
  item_ uuid:=(l->>'item_id')::uuid;
  source_ jsonb:=l->'source';
  previous_ uuid:=(l#>>'{previous,id}')::uuid;
  part_ uuid;
  parent_ uuid;
  section_id uuid;
  section_ jsonb;
  tag_ jsonb:=jsonb_build_object('takeoff_item_send',jsonb_build_object('version',1,'item_id',item_,'breakdown',l->>'mode',
    'compartment_key',l->>'compartment'));
begin
  if previous_ is not null then
    update public.takeoff_item_vertical_send_parts v set state='replaced',replaced_at=statement_timestamp(),replaced_by_receipt_id=p_receipt
      where (v.tenant_id,v.project_id,v.version_id,v.item_id,v.id)=(p_tenant,p_project,p_version,item_,previous_) and v.state='live';
    if not found then raise exception 'VERTICAL_SEND_STALE' using errcode='40001'; end if;
  end if;
  if action_='set' then
    delete from private.takeoff_vertical_retained_lines k where k.version_id=p_version and k.item_id=item_ and k.line_id=line_;
    if line_ is null then
      for section_ in select value from jsonb_array_elements(l->'sections') loop
        select s.estimate_item_id into section_id from public.takeoff_item_send_sections s
          where s.version_id=p_version and s.section_key=section_->>'key' and s.estimate_item_id is not null;
        if section_id is null then
          insert into public.estimate_items(tenant_id,version_id,parent_id,item_type,position,title)
            select p_tenant,p_version,parent_,'section',coalesce(max(i.position),0)+1,section_->>'title' from public.estimate_items i
            where i.version_id=p_version and i.parent_id is not distinct from parent_ returning id into section_id;
          insert into public.takeoff_item_send_sections(tenant_id,project_id,version_id,section_key,title,estimate_item_id,receipt_id)
            values(p_tenant,p_project,p_version,section_->>'key',section_->>'title',section_id,p_receipt);
        end if;
        parent_:=section_id;
      end loop;
      insert into public.estimate_items(tenant_id,version_id,parent_id,item_type,position,title,description,quantity,unit_code,pricing_status,
        unit_price_ht_cents,tax_rate_bp,k_fo,h_mo,h_mo_majoration,k_mo,pu_ht_cents,line_total_ht_cents,line_tax_cents,line_total_ttc_cents,
        source_provider,source_metadata)
      select p_tenant,p_version,parent_,'line',(select coalesce(max(i.position),0)+1 from public.estimate_items i where i.version_id=p_version
        and i.parent_id=parent_),l->>'title',l->>'unit',(l->>'quantity_after')::numeric,l->>'unit','priced',0,v.tax_rate_bp,1,0,1,1,0,0,0,0,
        'takeoff',tag_ from public.estimate_versions v where v.id=p_version returning id into line_;
    else
      update public.estimate_items i set quantity=(l->>'quantity_after')::numeric,source_metadata=coalesce(i.source_metadata,'{}')||tag_
        where i.id=line_ and i.version_id=p_version;
    end if;
    if target_ is null then
      insert into public.takeoff_item_send_targets(tenant_id,project_id,version_id,item_id,breakdown,compartment_key,estimate_item_id,
        line_kind,unit_code,basis,network,material,diameter,created_by_receipt_id)
        values(p_tenant,p_project,p_version,item_,l->>'mode',l->>'compartment',line_,
          case when l->>'mode'='dpgf' then 'dpgf_line' else 'new_line' end,l->>'unit',l->>'basis',l->>'network',l->>'material',l->>'diameter',p_receipt)
        returning id into target_;
    end if;
    insert into public.takeoff_item_vertical_send_parts(tenant_id,project_id,version_id,item_id,target_id,receipt_id,source_part_id,
      source_revision,measure,quantity,unit,unit_code,selection)
      values(p_tenant,p_project,p_version,item_,target_,p_receipt,(source_->>'id')::uuid,(source_->>'revision')::integer,
        source_->>'measure',(source_->>'quantity')::numeric,source_->>'unit',l->>'unit',
        source_||jsonb_build_object('identity',jsonb_strip_nulls(jsonb_build_object('basis',l->'basis','network',l->'network',
          'material',l->'material','diameter',l->'diameter')))) returning id into part_;
  elsif action_='withdraw' then
    update public.estimate_items i set quantity=(l->>'quantity_after')::numeric where i.id=line_ and i.version_id=p_version;
  elsif action_='keep' then
    insert into private.takeoff_vertical_retained_lines(tenant_id,project_id,version_id,item_id,line_id,receipt_id)
      values(p_tenant,p_project,p_version,item_,line_,p_receipt);
    update public.estimate_items i set source_metadata=i.source_metadata-'takeoff_item_send' where i.id=line_ and i.version_id=p_version;
  elsif action_='delete' then
    delete from public.estimate_items i where i.id=line_ and i.version_id=p_version;
  end if;
  if action_ in ('keep','delete','detach') and not exists(select from public.takeoff_item_send_parts p where p.target_id=target_ and p.state='live') then
    perform set_config('mergeone.vertical_withdrawal',target_::text,true);
    update public.takeoff_item_send_targets t set estimate_item_id=null,vacated_compartment_key=t.compartment_key,
      compartment_key='vacated:'||t.id where t.id=target_ and t.version_id=p_version;
    perform set_config('mergeone.vertical_withdrawal','',true);
  end if;
  return jsonb_build_object('item_id',item_,'label',l->'label','line_unit',l->'line_unit',
    'target_id',target_,'estimate_item_id',line_,'action',action_,'usage',l->'usage',
    'old_part_id',previous_,'new_part_id',part_,'quantity_before',l->'quantity_before','quantity_after',l->'quantity_after','ht_before',l->'ht_before');
end;
$$;
revoke all on function private.vertical_send_write_line(uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create function public.confirm_takeoff_vertical_send(p_tenant uuid,p_actor uuid,p_project uuid,p_version uuid,p_module boolean,
  p_choices jsonb,p_request uuid,p_digest text,p_amounts jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  receipt_ uuid:=gen_random_uuid();
  existing public.takeoff_item_send_receipts;
  projected jsonb;
  plan_ jsonb;
  lines_ jsonb:='[]';
  l jsonb;
  amounts jsonb;
  result_ jsonb;
begin
  perform private.takeoff_redistribution_check_scope(p_tenant,p_actor,p_project,p_version,p_module);
  if p_request is null or p_digest is null or p_digest!~'^[0-9a-f]{64}$' then raise exception 'VERTICAL_SEND_INVALID' using errcode='22023'; end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('estimate-calc-policy:'||p_tenant,0));
  perform from public.estimate_projects p where p.id=p_project and p.tenant_id=p_tenant for no key update;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-item-review:'||p_project,0));
  perform pg_advisory_xact_lock(hashtextextended('takeoff-rules:'||p_version,0));
  perform pg_advisory_xact_lock(hashtextextended(p_version::text,0));
  perform from public.estimate_versions v where v.id=p_version and v.project_id=p_project and v.tenant_id=p_tenant for no key update;
  perform private.lock_takeoff_item_list(p_project);
  perform from public.takeoff_level_stacks s where s.project_id=p_project and s.tenant_id=p_tenant for share;
  perform from public.takeoff_vertical_registers r where r.project_id=p_project and r.tenant_id=p_tenant for share;
  perform from public.takeoff_item_vertical_parts v where v.project_id=p_project and v.tenant_id=p_tenant order by v.id for share;
  perform from public.takeoff_item_vertical_send_parts v where v.version_id=p_version and v.state='live' order by v.id for update;
  -- The v3 discount can change a cent on a line outside this selection.
  perform from public.estimate_items i where i.version_id=p_version order by i.id for update;
  perform from public.tenant_memberships m where m.user_id=p_actor order by m.tenant_id for share;
  perform from public.tenants t where t.id=p_tenant for share;
  perform private.takeoff_redistribution_check_scope(p_tenant,p_actor,p_project,p_version,p_module);
  select * into existing from public.takeoff_item_send_receipts r where r.tenant_id=p_tenant and r.request_id=p_request;
  if found then
    if (existing.actor_id,existing.project_id,existing.version_id,existing.command_kind,existing.plan_sha256) is distinct from
        (p_actor,p_project,p_version,'verticals'::text,p_digest) or existing.write_plan->'choices' is distinct from
        (select coalesce(jsonb_agg(c order by c->>'item_id'),'[]') from jsonb_array_elements(p_choices) c)
        or existing.result->'amounts' is distinct from p_amounts then
      raise exception 'VERTICAL_SEND_REQUEST_CONFLICT' using errcode='40001';
    end if;
    return existing.result||jsonb_build_object('receipt_id',existing.id,'replayed',true);
  end if;
  perform from public.draft_locks d where d.tenant_id=p_tenant and d.version_id=p_version and d.user_id=p_actor
    and d.expires_at>clock_timestamp() for update;
  if not found then raise exception 'VERTICAL_SEND_LEASE' using errcode='55000'; end if;
  projected:=public.preview_takeoff_vertical_send(p_tenant,p_actor,p_project,p_version,p_module,p_choices);
  plan_:=projected->'plan';
  if projected->>'digest'<>p_digest or jsonb_array_length(p_choices)=0 or
    exists(select from jsonb_array_elements(plan_->'lines') row_ where row_->>'selected'='true' and row_->>'reason' is not null)
    or exists(select from jsonb_array_elements(plan_->'lines') row_ where row_->>'selected'='true' and row_->>'estimate_item_id' is not null
      group by row_->>'estimate_item_id' having count(*)>1) then
    raise exception 'VERTICAL_SEND_STALE' using errcode='40001';
  end if;
  perform set_config('mergeone.takeoff_item_send',p_request::text,true);
  perform set_config('miaouffrage.estimate_v3_writer',p_version::text,true);
  for l in select value from jsonb_array_elements(plan_->'lines') where value->>'selected'='true' loop
    lines_:=lines_||private.vertical_send_write_line(p_tenant,p_project,p_version,receipt_,l);
  end loop;
  perform public.estimate_v3_complete_entry_for_writer(p_version,array(select (r->>'estimate_item_id')::uuid from jsonb_array_elements(lines_) r));
  select jsonb_agg(r||jsonb_build_object('ht_after',coalesce(i.line_total_ht_cents,0)) order by r->>'item_id') into lines_
    from jsonb_array_elements(lines_) r left join public.estimate_items i on i.id=(r->>'estimate_item_id')::uuid and i.version_id=p_version;
  amounts:=jsonb_build_object('before',plan_->'ht_before','after',(select v.total_ht_cents from public.estimate_versions v where v.id=p_version),
    'lines',(select jsonb_object_agg(r->>'item_id',jsonb_build_array(r->'ht_before',r->'ht_after')) from jsonb_array_elements(lines_) r));
  if amounts is distinct from p_amounts then raise exception 'VERTICAL_SEND_AMOUNT_CHANGED' using errcode='40001'; end if;
  result_:=jsonb_build_object('format_version',2,'version_id',p_version,'lines',lines_,'amounts',amounts,
    'currency',(select v.currency from public.estimate_versions v where v.id=p_version));
  insert into public.takeoff_item_send_receipts(id,tenant_id,project_id,version_id,request_id,command_kind,format_version,actor_id,
    plan_sha256,version_created,write_plan,result) values(receipt_,p_tenant,p_project,p_version,p_request,'verticals',2,p_actor,
    p_digest,false,plan_,result_);
  perform set_config('mergeone.takeoff_item_send','',true);
  perform set_config('miaouffrage.estimate_v3_writer','',true);
  return result_||jsonb_build_object('receipt_id',receipt_,'replayed',false);
end;
$$;
revoke all on function public.confirm_takeoff_vertical_send(uuid,uuid,uuid,uuid,boolean,jsonb,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.confirm_takeoff_vertical_send(uuid,uuid,uuid,uuid,boolean,jsonb,uuid,text,jsonb) to service_role;

-- Read only the journal for lines in this version. Aggregation happens before PostgREST pagination.
create function public.read_takeoff_vertical_line_sources(p_tenant uuid,p_project uuid,p_version uuid,p_lines uuid[] default null)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_object_agg(t.estimate_item_id,jsonb_build_object(
    'project_id',t.project_id,'item_id',t.item_id,'version_id',t.version_id,'receipt_id',v.receipt_id,'vertical',v.selection,
    'reference',case when i.source_provider='dpgf' then private.takeoff_item_send_dpgf_reference(p_tenant,i.source_metadata) end,
    'plans',coalesce((select jsonb_agg(jsonb_build_object('job_id',q.job_id,'kind',q.kind,'quantity',q.quantity,'unit',q.unit)
      order by q.job_id,q.kind,q.ordinal) from (
        select p.job_id,p.kind,p.quantity,p.unit,p.id::text ordinal from public.takeoff_item_send_parts p where p.target_id=t.id and p.state='live'
        union all
        select private.takeoff_level_json_uuid(b->'job_id'),'historique',h.quantity,(
          -- A historical quantity keeps its documentary unit even after an edit to the estimate line.
          select btrim(u#>>'{}') from unnest(array[b->'unit',i.source_metadata->'dpgf_source_unit',
            mapped.doc->'unit',mapped.doc->'unite',mapped.doc->'uom',mapped.doc->'measure_unit'])
            with ordinality units(u,priority)
          where jsonb_typeof(u)='string' and btrim(u#>>'{}')<>'' order by priority limit 1),n::text
        from private.vertical_source_history(i.source_metadata,null,private.vertical_native_sources(t.id)) hist
        cross join lateral jsonb_array_elements(case when hist.metadata#>'{takeoff_quantity_policy,version}'='2' then
          hist.metadata#>'{takeoff_quantity_policy,contributions}' else jsonb_build_array(hist.metadata->'takeoff_quantity_policy') end)
          with ordinality blocks(b,n)
        cross join lateral private.takeoff_item_send_legacy_dpgf_parts(jsonb_build_object('takeoff_quantity_policy',
          case when b ? 'measured_quantity' then b else jsonb_build_object('version',2,'contributions',jsonb_build_array(b)) end),null) h
        left join lateral (
          select case when jsonb_typeof(m.payload->'mapped_row')='object' then m.payload->'mapped_row' else m.payload end doc
          from public.dpgf_rows_mapped m join public.dpgf_imports imp on imp.id=m.import_id and imp.tenant_id=m.tenant_id
          where m.id=private.takeoff_level_json_uuid(i.source_metadata->'mapped_row_id')
            and m.tenant_id=p_tenant and imp.project_id=p_project
        ) mapped on true
        where i.source_provider='dpgf') q),'[]'),
    'quantity',i.quantity,'unit',i.unit_code)),'{}')
  from public.takeoff_item_send_targets t join public.takeoff_item_vertical_send_parts v on v.target_id=t.id and v.state='live'
    join public.estimate_items i on i.id=t.estimate_item_id
  where auth.uid() is not null and public.current_tenant_id()=p_tenant
    and private.can_access_takeoff_scope(p_tenant,p_project,p_version,false)
    and (t.tenant_id,t.project_id,t.version_id)=(p_tenant,p_project,p_version)
    and (p_lines is null or (cardinality(p_lines)<=250 and t.estimate_item_id=any(p_lines)))
$$;
revoke all on function public.read_takeoff_vertical_line_sources(uuid,uuid,uuid,uuid[]) from public,anon,service_role;
grant execute on function public.read_takeoff_vertical_line_sources(uuid,uuid,uuid,uuid[]) to authenticated;

-- Use the same facts in the rubrique and on the poste, including a corrected quantity or a deleted target.
create function public.read_takeoff_vertical_statuses(p_tenant uuid,p_project uuid,p_items uuid[])
returns jsonb language sql stable security definer set search_path='' as $$
  with latest as (select r from public.takeoff_list_revisions r where r.tenant_id=p_tenant and r.project_id=p_project
      order by r.revision desc limit 1),
  versions as (select v.* from public.estimate_versions v where v.tenant_id=p_tenant and v.project_id=p_project
    and v.calc_engine_version=3 and (v.status='draft' or exists(select from public.takeoff_item_vertical_send_parts j
      where j.version_id=v.id and j.item_id=any(p_items)))),
  requested as (select distinct unnest(p_items) item_id where cardinality(p_items)<=500
    and auth.uid() is not null and public.current_tenant_id()=p_tenant and private.can_access_takeoff_scope(p_tenant,p_project,null,false)),
  hidden as materialized (select * from private.vertical_hidden_items(p_tenant,p_project)),
  facts as (select v.id,v.version_number,l from versions v cross join requested i
    left join hidden h on h.item_id=i.item_id
    cross join lateral private.vertical_send_line(p_tenant,p_project,v.id,i.item_id,null,(select r from latest),
      (select r.revision from public.takeoff_vertical_registers r where r.tenant_id=p_tenant and r.project_id=p_project),
      coalesce((select s.revision from public.takeoff_level_stacks s where s.tenant_id=p_tenant and s.project_id=p_project),0),
      v.max_section_depth,false,h.item_id is not null) l
    where exists(select from public.takeoff_item_vertical_parts p where p.project_id=p_project and p.tenant_id=p_tenant and p.active and p.item_id=i.item_id)
      or exists(select from public.takeoff_item_vertical_send_parts j where j.version_id=v.id and j.item_id=i.item_id)
      or exists(select from private.takeoff_vertical_retained_lines k where k.version_id=v.id and k.item_id=i.item_id))
  select coalesce(jsonb_agg(jsonb_build_object('version_id',id,'version_number',version_number,'item_id',l->'item_id','status',l->'status',
    'sent_quantity',l#>'{previous,quantity}','sent_unit',l#>'{previous,unit}',
    'quantity',l->'quantity_before','line_unit',l->'line_unit','unit',l->'unit','receipt_id',l->'receipt_id',
    'line_id',l->'estimate_item_id','reason',case when l->>'status'='stale' then coalesce(l->>'reason',
      case when l->'quantity_before' is distinct from l->'expected_quantity' then 'Quantité modifiée dans le devis.'
      else 'La part du poste a changé.' end) end) order by l->>'item_id',version_number),'[]') from facts
$$;
revoke all on function public.read_takeoff_vertical_statuses(uuid,uuid,uuid[]) from public,anon,service_role;
grant execute on function public.read_takeoff_vertical_statuses(uuid,uuid,uuid[]) to authenticated;
commit;
