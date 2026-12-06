begin;

-- Keep a trace's economic allocation when a witness line disappears or a new estimate inherits its quantities.
create table takeoff_internal.geometry_price_allocations (
  version_id uuid not null references public.estimate_versions(id) on delete cascade,
  job_id uuid not null,
  page_id uuid not null,
  geometry_id uuid not null,
  contribution_id uuid not null,
  part integer not null check (part >= 0),
  shape_revision text not null,
  base_line_id uuid,
  quantity numeric not null check (quantity > 0),
  mode text not null check (mode in ('option','deduction')),
  primary key(version_id,job_id,page_id,geometry_id,part)
);
alter table takeoff_internal.geometry_price_allocations enable row level security;
alter table takeoff_internal.geometry_price_allocations force row level security;
revoke all on takeoff_internal.geometry_price_allocations from public,anon,authenticated,service_role;
grant select on takeoff_internal.geometry_price_allocations to service_role;
create index geometry_price_base_line on takeoff_internal.geometry_price_allocations(version_id,base_line_id) where mode='deduction';

-- A native send retains the gross measured parts. Its next preview and confirmation apply the
-- commercial deduction only while the same contribution is still included in that base line.
create function public.takeoff_geometry_price_offsets(p_tenant uuid,p_version uuid)
returns table(line_id uuid,deductions jsonb) language sql stable security invoker set search_path=pg_catalog as $$
  with sources as (
    select l.id, a.job_id, a.contribution_id, o.id observation, sum(a.quantity) amount
      from public.estimate_items l join takeoff_internal.geometry_price_allocations a
        on a.version_id=l.version_id and a.base_line_id=l.id and a.mode='deduction'
      left join public.takeoff_item_answer_observations o on o.takeoff_item_id=a.contribution_id
        and o.job_id=a.job_id and o.tenant_id=l.tenant_id and o.role='contribution'
      where l.version_id=p_version and l.tenant_id=p_tenant group by l.id,a.job_id,a.contribution_id,o.id
  )
  select id,jsonb_agg(jsonb_build_object('job',job_id,'source',contribution_id,'observation',observation,'quantity',amount)
    order by job_id,contribution_id) from sources group by id;
$$;
revoke all on function public.takeoff_geometry_price_offsets(uuid,uuid) from public,anon,authenticated;
grant execute on function public.takeoff_geometry_price_offsets(uuid,uuid) to service_role;

create function private.geometry_net_send_quantity(p_line public.estimate_items,p_gross numeric,p_job uuid,p_replace uuid[],p_incoming jsonb)
returns numeric language plpgsql stable security invoker set search_path=pg_catalog as $$
declare held numeric; policy jsonb:=p_line.source_metadata->'takeoff_quantity_policy';
begin
  if p_gross is null or not exists(select 1 from takeoff_internal.geometry_price_allocations a
    where a.version_id=p_line.version_id and a.base_line_id=p_line.id and a.mode='deduction') then return p_gross; end if;
  with groups as (
    select 'stored-'||n as key, val->>'job_id' as job, val->'item_ids' as ids, (val->>'quantity')::numeric as quantity
      from jsonb_array_elements(case when policy->'version'='2'::jsonb and jsonb_typeof(policy->'contributions')='array'
          then policy->'contributions' when jsonb_typeof(policy->'measured_quantity')='number' and jsonb_typeof(policy->'priced_quantity')='number'
          then jsonb_build_array(policy||jsonb_build_object('quantity',policy->'measured_quantity')) else '[]'::jsonb end)
        with ordinality as original(val,n)
      where p_line.source_provider='dpgf' and val->>'job_id'<>p_job::text and jsonb_typeof(val->'quantity')='number'
    union all
    select 'held-'||p.id, p.job_id::text, to_jsonb(p.takeoff_item_ids),p.quantity
      from public.takeoff_item_send_parts p join public.takeoff_item_send_targets t on t.id=p.target_id
      where t.estimate_item_id=p_line.id and p.tenant_id=p_line.tenant_id and p.version_id=p_line.version_id
        and p.state='live' and p.kind='measured' and not(p.id=any(p_replace))
    union all
    select 'incoming-'||n,p_job::text,coalesce(val->'observation_ids',jsonb_build_array(val->'observation_id')),
      (val->>'quantity')::numeric from jsonb_array_elements(p_incoming) with ordinality as incoming(val,n)
      where val->>'kind'='measured'
  ), matches as (
    select distinct on (a.job_id,a.geometry_id,a.part) g.key,g.quantity as maximum,a.quantity as amount
      from takeoff_internal.geometry_price_allocations a join groups g on g.job=a.job_id::text
      left join public.takeoff_item_answer_observations o on o.takeoff_item_id=a.contribution_id and o.job_id=a.job_id
        and o.tenant_id=p_line.tenant_id and o.role='contribution'
      where a.version_id=p_line.version_id and a.base_line_id=p_line.id and a.mode='deduction'
        and (g.ids ? a.contribution_id::text or g.ids ? o.id::text)
      order by a.job_id,a.geometry_id,a.part,(g.key like 'stored-%') desc,g.key
  )
  select coalesce(sum(amount),0) into held from (select least(max(maximum),sum(amount)) as amount from matches group by key) sums;
  return greatest(0,p_gross-held);
end;
$$;
revoke all on function private.geometry_net_send_quantity(public.estimate_items,numeric,uuid,uuid[],jsonb) from public,anon,authenticated,service_role;

-- Only the estimating server may authorize a strictly specified native command. The single-use permit
-- contains hashes only and is consumed in the monetary transaction. Abandoned permits expire.
create table takeoff_internal.geometry_price_permits (
  id uuid primary key default gen_random_uuid(), version_id uuid not null references public.estimate_versions(id) on delete cascade,
  actor_id uuid not null, operation_key uuid not null, version_token timestamptz not null,
  seal bytea not null, expires_at timestamptz not null default (clock_timestamp()+interval '5 minutes')
);
create index geometry_price_permit_expiry on takeoff_internal.geometry_price_permits(expires_at);
create index geometry_price_permit_version on takeoff_internal.geometry_price_permits(version_id);
alter table takeoff_internal.geometry_price_permits enable row level security;
alter table takeoff_internal.geometry_price_permits force row level security;
revoke all on takeoff_internal.geometry_price_permits from public,anon,authenticated,service_role;

create function public.authorize_takeoff_geometry_price(p_version uuid,p_actor uuid,p_key uuid,p_token timestamptz,p_proof jsonb,p_operations jsonb)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare permit uuid;
begin
  delete from takeoff_internal.geometry_price_permits where expires_at<=clock_timestamp();
  insert into takeoff_internal.geometry_price_permits(version_id,actor_id,operation_key,version_token,seal)
    values(p_version,p_actor,p_key,p_token,sha256(convert_to(jsonb_build_array(p_proof,private.canonical_estimate_batch_operations(p_operations))::text,'UTF8')))
    returning id into permit;
  return permit;
end;
$$;
revoke all on function public.authorize_takeoff_geometry_price(uuid,uuid,uuid,timestamptz,jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.authorize_takeoff_geometry_price(uuid,uuid,uuid,timestamptz,jsonb,jsonb) to service_role;

-- The estimate records the contribution selected on the answer, even when its contour belongs to a vector alternative.
create function public.takeoff_geometry_price_bindings(p_tenant uuid,p_job uuid,p_page uuid)
returns table(geometry_id uuid,contribution_id uuid,label text) language sql stable security invoker set search_path=pg_catalog as $$
  with candidates as (
    select distinct g.takeoff_item_id, i.id as contribution, i.designation
      from public.takeoff_vector_pages p
      join public.takeoff_jobs j on j.id=p.job_id and j.tenant_id=p.tenant_id
      join public.takeoff_item_geometries g on g.vector_page_id=p.id and g.job_id=j.id and g.tenant_id=j.tenant_id
      join public.takeoff_item_answer_observations v on v.vector_item_id=g.takeoff_item_id and v.role='alternative'
        and v.job_id=j.id and v.tenant_id=j.tenant_id and v.page=p.source_page
      join public.takeoff_item_answers a on a.id=v.answer_id and a.job_id=j.id and a.tenant_id=j.tenant_id
        and a.project_id=j.project_id and a.plan_file_id=p.plan_file_id and a.outcome='measured' and not a.comparison_only
      join public.takeoff_item_answer_observations c on c.answer_id=a.id and c.role='contribution' and c.page=p.source_page
      join public.takeoff_items i on i.id=c.takeoff_item_id and i.job_id=j.id and i.tenant_id=j.tenant_id
      where p.tenant_id=p_tenant and p.job_id=p_job and p.id=p_page and g.geometry->>'kind'='surface'
        and not i.is_excluded and i.quantity_entry_category is null and i.unit='m2' and i.source_page=p.source_page
        and i.metadata #>> '{surface_deductions,geometry_id}'=g.takeoff_item_id::text
        and i.metadata #>> '{surface_deductions,page_id}'=p.id::text
        and i.metadata #>> '{surface_deductions,source_hash}'=a.plan_content_sha256
        and i.metadata #> '{surface_deductions,revision}'=g.surface_deductions->'revision'
        and i.metadata #>> '{surface_deductions,dossier_stamp}'=takeoff_internal.rule_dossier_revision_stamp(j.tenant_id,j.project_id)
        and to_jsonb(i.quantity)=g.surface_deductions->'net_m2' and i.quantity>0
        and not exists (select 1 from public.takeoff_item_answers newer where newer.tenant_id=a.tenant_id
          and newer.project_id=a.project_id and newer.item_id=a.item_id and newer.plan_logical_id=a.plan_logical_id
          and not newer.comparison_only and newer.reading_revision>a.reading_revision)
  )
  select takeoff_item_id,(array_agg(contribution))[1],min(designation) from candidates
    group by takeoff_item_id having count(*)=1;
$$;
revoke all on function public.takeoff_geometry_price_bindings(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.takeoff_geometry_price_bindings(uuid,uuid,uuid) to service_role;

-- Called after normal job access has been established, before reading geometry, then inside the estimate transaction.
create function public.takeoff_geometry_price_stamp(p_tenant uuid,p_job uuid,p_page uuid,p_item uuid)
returns text language sql stable security invoker set search_path=pg_catalog as $$
  select encode(sha256(convert_to(jsonb_build_array(j.status,j.estimate_version_id,j.plan_set_id,j.preparation_snapshot,
    p.plan_file_id,p.source_page,p.reading,i.designation,i.exclusion_reason,i.is_excluded,
    g.geometry,g.surface_deductions,b.contribution_id,takeoff_internal.rule_dossier_revision_stamp(j.tenant_id,j.project_id))::text,'UTF8')),'hex')
    from public.takeoff_jobs j join public.takeoff_vector_pages p on p.job_id=j.id and p.tenant_id=j.tenant_id
    join public.takeoff_item_geometries g on g.tenant_id=p.tenant_id and g.job_id=p.job_id and g.vector_page_id=p.id
    join public.takeoff_items i on i.tenant_id=g.tenant_id and i.job_id=g.job_id and i.id=g.takeoff_item_id
    left join public.takeoff_geometry_price_bindings(p_tenant,p_job,p_page) b on b.geometry_id=i.id
    where j.tenant_id=p_tenant and j.id=p_job and p.id=p_page and i.id=p_item and (not i.is_excluded or b.contribution_id is not null);
$$;
create function public.takeoff_geometry_price_balance(p_tenant uuid,p_version uuid,p_job uuid,p_page uuid,p_item uuid,p_part integer,p_base uuid,p_sources uuid[],p_shape text)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('allocated',coalesce(bool_or(a.geometry_id=p_item and a.page_id=p_page and a.part=p_part),false),
    'changed',coalesce(bool_or(a.geometry_id=p_item and a.page_id=p_page and a.shape_revision<>p_shape),false),
    'deducted',coalesce(sum(a.quantity) filter(where a.mode='deduction' and a.base_line_id=p_base and a.contribution_id=any(p_sources)),0))
  from public.estimate_versions v left join takeoff_internal.geometry_price_allocations a on a.version_id=v.id and a.job_id=p_job
  where v.id=p_version and v.tenant_id=p_tenant;
$$;
revoke all on function public.takeoff_geometry_price_stamp(uuid,uuid,uuid,uuid),
  public.takeoff_geometry_price_balance(uuid,uuid,uuid,uuid,uuid,integer,uuid,uuid[],text) from public,anon,authenticated;
grant execute on function public.takeoff_geometry_price_stamp(uuid,uuid,uuid,uuid),
  public.takeoff_geometry_price_balance(uuid,uuid,uuid,uuid,uuid,integer,uuid,uuid[],text) to service_role;

-- Native estimate authorization, lease, item locks, pricing projection and idempotency have already passed.
-- Rejecting this receipt rolls the entire batch back, including every monetary write.
create function private.record_geometry_price_allocation() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare witness public.estimate_items; proof jsonb; job public.takeoff_jobs; sheet public.takeoff_vector_pages;
  item_id uuid; price_source uuid; base uuid; amount numeric; mode text; state text;
  line public.estimate_items; policy jsonb; price_target_id uuid; groups_count integer; held_quantity numeric;
begin
  select * into witness from public.estimate_items where id=new.operation_key and tenant_id=new.tenant_id and version_id=new.version_id;
  proof:=witness.source_metadata->'geometry_price';
  if proof is null then return new; end if;
  delete from takeoff_internal.geometry_price_permits where id=(witness.source_metadata->>'geometry_price_permit')::uuid
    and version_id=new.version_id and actor_id=new.actor_id and operation_key=new.operation_key and expires_at>clock_timestamp()
    and version_token=(new.canonical_request->>'expectedUpdatedAt')::timestamptz
    and seal=sha256(convert_to(jsonb_build_array(proof,new.canonical_request->'operations')::text,'UTF8'));
  if not found then perform private.estimate_batch_error('STALE'); end if;
  item_id:=(proof->>'geometry')::uuid; price_source:=(proof->>'contribution')::uuid; base:=(proof->>'line_id')::uuid;
  amount:=(proof->>'quantity')::numeric; mode:=proof->>'mode';
  select * into job from public.takeoff_jobs where id=(proof->>'job')::uuid and tenant_id=new.tenant_id and project_id=new.project_id for share nowait;
  if not found or witness.source_job_id is distinct from job.id then perform private.estimate_batch_error('STALE'); end if;
  if job.estimate_version_id is distinct from new.version_id then
    perform 1 from public.takeoff_version_links where takeoff_job_id=job.id and target_version_id=new.version_id and tenant_id=new.tenant_id for share nowait;
    if not found then perform private.estimate_batch_error('STALE'); end if;
  end if;
  select * into sheet from public.takeoff_vector_pages where id=(proof->>'page')::uuid and job_id=job.id and tenant_id=new.tenant_id for share nowait;
  if not found then perform private.estimate_batch_error('STALE'); end if;
  perform 1 from public.takeoff_preparations where tenant_id=new.tenant_id and project_id=new.project_id for share nowait;
  perform 1 from public.plan_sets s join public.plan_files f on f.plan_set_id=s.id and f.tenant_id=s.tenant_id
    where s.project_id=new.project_id and s.tenant_id=new.tenant_id order by f.id for share of s,f nowait;
  perform 1 from public.takeoff_items i join public.takeoff_item_geometries g on g.takeoff_item_id=i.id and g.job_id=i.job_id and g.tenant_id=i.tenant_id
    where i.id=item_id and i.job_id=job.id and g.vector_page_id=sheet.id and i.tenant_id=new.tenant_id for share of i,g nowait;
  if not found then perform private.estimate_batch_error('STALE'); end if;
  perform 1 from public.takeoff_items where id=price_source and job_id=job.id and tenant_id=new.tenant_id and not is_excluded for share nowait;
  if not found or price_source is distinct from coalesce((select b.contribution_id
    from public.takeoff_geometry_price_bindings(new.tenant_id,job.id,sheet.id) b where b.geometry_id=item_id),item_id)
    then perform private.estimate_batch_error('STALE'); end if;
  state:=public.takeoff_geometry_price_stamp(new.tenant_id,job.id,sheet.id,item_id);
  if state is null or proof->>'source_stamp' is distinct from state or
    (mode='option' and (base is not null or witness.quantity is distinct from amount)) or
    (mode='deduction' and (base is null or witness.quantity is distinct from 0 or not exists(select 1 from public.estimate_items
      where id=base and tenant_id=new.tenant_id and version_id=new.version_id and item_type='line')))
    then perform private.estimate_batch_error('STALE'); end if;
  if mode='deduction' then
    select * into line from public.estimate_items where id=base and tenant_id=new.tenant_id and version_id=new.version_id;
  end if;
  if line.source_metadata ? 'takeoff_item_send' and proof->>'sent_part' is not null then
    perform 1 from public.takeoff_item_send_parts p join public.takeoff_item_send_targets t on t.id=p.target_id
      and t.tenant_id=p.tenant_id and t.project_id=p.project_id and t.version_id=p.version_id
      where p.id=(proof->>'sent_part')::uuid and p.tenant_id=new.tenant_id and p.project_id=new.project_id
        and p.version_id=new.version_id and p.job_id=job.id and p.state='live' and p.kind='measured'
        and price_source=any(p.takeoff_item_ids) and p.quantity>=amount and t.estimate_item_id=base for share of p,t nowait;
    if not found then perform private.estimate_batch_error('STALE'); end if;
  elsif line.source_metadata ? 'takeoff_item_send' then
    -- The native DPGF writer keeps the policy's measured groups from earlier jobs. Once this job
    -- has supplied a native part to this target, its old policy cannot authorize a second deduction.
    select t.id into price_target_id from public.takeoff_item_send_targets t where t.estimate_item_id=line.id
      and t.tenant_id=new.tenant_id and t.project_id=new.project_id and t.version_id=new.version_id
      and t.line_kind='dpgf_line' and t.breakdown='dpgf' for share nowait;
    policy:=line.source_metadata->'takeoff_quantity_policy';
    if price_target_id is null or line.source_metadata #>> '{takeoff_item_send,breakdown}' is distinct from 'dpgf'
      or policy->>'job_id' is distinct from line.source_job_id::text or exists (select 1 from public.takeoff_item_send_parts p
        where p.target_id=price_target_id and p.job_id=job.id and p.version_id=new.version_id and p.tenant_id=new.tenant_id)
      then perform private.estimate_batch_error('STALE'); end if;
    select count(*),min((part->>'quantity')::numeric) into groups_count,held_quantity from jsonb_array_elements(
      case when policy->'version'='2'::jsonb and jsonb_typeof(policy->'contributions')='array' then policy->'contributions'
        when jsonb_typeof(policy->'measured_quantity')='number' and jsonb_typeof(policy->'priced_quantity')='number'
        then jsonb_build_array(policy||jsonb_build_object('quantity',policy->'measured_quantity')) else '[]'::jsonb end) part
      where part->>'job_id'=job.id::text and jsonb_typeof(part->'item_ids')='array' and (part->'item_ids') ? price_source::text
        and jsonb_typeof(part->'quantity')='number';
    if groups_count<>1 or held_quantity<amount then perform private.estimate_batch_error('STALE'); end if;
  end if;
  if exists(select 1 from takeoff_internal.geometry_price_allocations a where a.version_id=new.version_id
    and a.job_id=job.id and a.page_id=sheet.id and a.geometry_id=item_id and a.shape_revision<>proof->>'shape_revision')
    then perform private.estimate_batch_error('STALE'); end if;
  insert into takeoff_internal.geometry_price_allocations(version_id,job_id,page_id,geometry_id,contribution_id,part,shape_revision,base_line_id,quantity,mode)
    values(new.version_id,job.id,sheet.id,item_id,price_source,(proof->>'part')::integer,proof->>'shape_revision',base,amount,mode)
    on conflict do nothing;
  if not found then perform private.estimate_batch_error('STALE'); end if;
  return new;
end;
$$;
revoke all on function private.record_geometry_price_allocation() from public,anon,authenticated,service_role;
create trigger record_geometry_price_allocation after insert on private.estimate_batch_receipts
  for each row execute function private.record_geometry_price_allocation();

-- The outer copy command holds the affaire and both versions. Sibling positions are unique, so a path
-- names exactly one source line and its corresponding line in the copy, as it does for the native send ledger.
create function private.carry_geometry_price_allocations(p_source uuid,p_copy uuid) returns void
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if not exists(select 1 from takeoff_internal.geometry_price_allocations where version_id=p_source) then return; end if;
  with recursive tree as (
    select i.version_id,i.id,array[i.position] as path from public.estimate_items i
      where i.version_id in (p_source,p_copy) and i.parent_id is null
    union all
    select child.version_id,child.id,tree.path||child.position from public.estimate_items child
      join tree on child.parent_id=tree.id and child.version_id=tree.version_id
  )
  insert into takeoff_internal.geometry_price_allocations(version_id,job_id,page_id,geometry_id,contribution_id,part,shape_revision,base_line_id,quantity,mode)
    select p_copy,a.job_id,a.page_id,a.geometry_id,a.contribution_id,a.part,a.shape_revision,c.id,a.quantity,a.mode
      from takeoff_internal.geometry_price_allocations a left join tree s on s.version_id=p_source and s.id=a.base_line_id
      left join tree c on c.version_id=p_copy and c.path=s.path where a.version_id=p_source;
end;
$$;
revoke all on function private.carry_geometry_price_allocations(uuid,uuid) from public,anon,authenticated,service_role;

do $migration$
declare proc regprocedure:='public.duplicate_estimate_version(uuid,boolean)'::regprocedure;
  body text:=pg_get_functiondef(proc); anchor text:='  perform private.takeoff_item_send_carry_copy(source_version_id, new_version_id);';
begin
  if (length(body)-length(replace(body,anchor,'')))/length(anchor)<>1 then raise exception 'Unexpected estimate duplication function'; end if;
  execute replace(body,anchor,anchor || chr(10) || '  perform private.carry_geometry_price_allocations(source_version_id, new_version_id);');
end;
$migration$;

-- Keep the gross observations and their evidence in all three native send calculations. Only the
-- quantity priced on the base line changes. Every anchor must match once on the current catalog.
do $migration$
declare change record; body text;
  writer regprocedure:='private.apply_takeoff_item_send_plan(uuid,uuid,boolean,jsonb,uuid,jsonb,boolean)'::regprocedure;
  exclusion regprocedure:='private.takeoff_item_send_exclusion_choice(jsonb,jsonb,jsonb,jsonb,jsonb,text,integer,integer,uuid)'::regprocedure;
  revision regprocedure:='public.preview_takeoff_contribution_revision(uuid,uuid,uuid,uuid,uuid,boolean,jsonb)'::regprocedure;
begin
  for change in select * from (values
    (writer,'  retained numeric;', '  retained numeric; gross_retained numeric;'),
    (writer,'      typed := case when expected_before is null', $s$      expected_before := private.geometry_net_send_quantity(line,expected_before,target_job_id,'{}','[]');
      typed := case when expected_before is null$s$),
    (writer,'      after := retained;', $s$      gross_retained := retained;
      retained := private.geometry_net_send_quantity(line,retained,target_job_id,target_replaced,target->'contributions');
      after := retained;$s$),
    (writer,'    if (after > 0 and after <= 999999999.999', $s$    if ((after > 0 or (after=0 and retained=0 and gross_retained>0 and target #>> '{line,kind}'<>'new_line')) and after <= 999999999.999$s$),
    (exclusion,'  earlier_count integer;', '  earlier_count integer; held_replaced uuid[]; gross_retained numeric;'),
    (exclusion,'      into earlier_count,prior_,kept_,cut_part,incompatible_part from history;', $s$      ,coalesce(array_agg(id) filter(where replaced),'{}')
      into earlier_count,prior_,kept_,cut_part,incompatible_part,held_replaced from history;$s$),
    (exclusion,'    after_:=retained_;', $s$    gross_retained:=retained_;
    expected_:=private.geometry_net_send_quantity(line_,expected_,job_,'{}','[]');
    retained_:=private.geometry_net_send_quantity(line_,retained_,job_,held_replaced,
      (select coalesce(jsonb_agg(s),'[]') from jsonb_array_elements(p_parts) s where s->>'item_id'=item::text
        and cardinality(private.takeoff_item_send_waiting_pages(p_plan,s,p_held))=0));
    after_:=retained_;$s$),
    (exclusion,'(after_<=0 or after_>999999999.999', '(after_<0 or (after_=0 and not coalesce(gross_retained>0 and retained_=0,false)) or after_>999999999.999'),
    (revision,'  after_qty numeric;', '  after_qty numeric; gross_desired numeric;'),
    (revision,'    after_qty:=desired;', $s$    gross_desired:=desired;
    expected:=private.geometry_net_send_quantity(line,expected,job,'{}','[]');
    desired:=private.geometry_net_send_quantity(line,desired,job,own_ids,change->'parts');
    after_qty:=desired;$s$),
    (revision,'(after_qty<=0 or after_qty>999999999.999','(after_qty<0 or (after_qty=0 and not coalesce(gross_desired>0 and desired=0,false)) or after_qty>999999999.999')
  ) as patches(proc,anchor,replacement) loop
    body:=pg_get_functiondef(change.proc);
    if (length(body)-length(replace(body,change.anchor,'')))/length(change.anchor)<>1 then
      raise exception 'Unexpected geometry deduction integration in %',change.proc;
    end if;
    execute replace(body,change.anchor,change.replacement);
  end loop;
end;
$migration$;

commit;
