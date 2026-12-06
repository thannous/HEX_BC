begin;

-- Keep a trace's economic allocation when a witness line disappears or a new estimate inherits its quantities.
create table takeoff_internal.geometry_price_allocations (
  version_id uuid not null references public.estimate_versions(id) on delete cascade,
  job_id uuid not null,
  page_id uuid not null,
  geometry_id uuid not null,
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

-- Called after normal job access has been established, before reading geometry, then inside the estimate transaction.
create function public.takeoff_geometry_price_stamp(p_tenant uuid,p_job uuid,p_page uuid,p_item uuid)
returns text language sql stable security invoker set search_path=pg_catalog as $$
  select encode(sha256(convert_to(jsonb_build_array(j.status,j.estimate_version_id,j.plan_set_id,j.preparation_snapshot,
    p.plan_file_id,p.source_page,p.reading,i.designation,i.exclusion_reason,i.is_excluded,
    g.geometry,g.surface_deductions,takeoff_internal.rule_dossier_revision_stamp(j.tenant_id,j.project_id))::text,'UTF8')),'hex')
    from public.takeoff_jobs j join public.takeoff_vector_pages p on p.job_id=j.id and p.tenant_id=j.tenant_id
    join public.takeoff_item_geometries g on g.tenant_id=p.tenant_id and g.job_id=p.job_id and g.vector_page_id=p.id
    join public.takeoff_items i on i.tenant_id=g.tenant_id and i.job_id=g.job_id and i.id=g.takeoff_item_id
    where j.tenant_id=p_tenant and j.id=p_job and p.id=p_page and i.id=p_item and i.is_excluded is false;
$$;
create function public.takeoff_geometry_price_balance(p_tenant uuid,p_version uuid,p_job uuid,p_page uuid,p_item uuid,p_part integer,p_base uuid,p_sources uuid[],p_shape text)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('allocated',coalesce(bool_or(a.geometry_id=p_item and a.page_id=p_page and a.part=p_part),false),
    'changed',coalesce(bool_or(a.geometry_id=p_item and a.page_id=p_page and a.shape_revision<>p_shape),false),
    'deducted',coalesce(sum(a.quantity) filter(where a.mode='deduction' and a.base_line_id=p_base and a.geometry_id=any(p_sources)),0))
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
  item_id uuid; base uuid; amount numeric; mode text; state text;
begin
  select * into witness from public.estimate_items where id=new.operation_key and tenant_id=new.tenant_id and version_id=new.version_id;
  proof:=witness.source_metadata->'geometry_price';
  if proof is null then return new; end if;
  delete from takeoff_internal.geometry_price_permits where id=(witness.source_metadata->>'geometry_price_permit')::uuid
    and version_id=new.version_id and actor_id=new.actor_id and operation_key=new.operation_key and expires_at>clock_timestamp()
    and version_token=(new.canonical_request->>'expectedUpdatedAt')::timestamptz
    and seal=sha256(convert_to(jsonb_build_array(proof,new.canonical_request->'operations')::text,'UTF8'));
  if not found then perform private.estimate_batch_error('STALE'); end if;
  item_id:=(proof->>'geometry')::uuid; base:=(proof->>'line_id')::uuid;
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
    where i.id=item_id and i.job_id=job.id and g.vector_page_id=sheet.id and i.tenant_id=new.tenant_id and i.is_excluded is false for share of i,g nowait;
  if not found then perform private.estimate_batch_error('STALE'); end if;
  state:=public.takeoff_geometry_price_stamp(new.tenant_id,job.id,sheet.id,item_id);
  if state is null or proof->>'source_stamp' is distinct from state or
    (mode='option' and (base is not null or witness.quantity is distinct from amount)) or
    (mode='deduction' and (base is null or witness.quantity is distinct from 0 or not exists(select 1 from public.estimate_items
      where id=base and tenant_id=new.tenant_id and version_id=new.version_id and item_type='line')))
    then perform private.estimate_batch_error('STALE'); end if;
  if exists(select 1 from takeoff_internal.geometry_price_allocations a where a.version_id=new.version_id
    and a.job_id=job.id and a.page_id=sheet.id and a.geometry_id=item_id and a.shape_revision<>proof->>'shape_revision')
    then perform private.estimate_batch_error('STALE'); end if;
  insert into takeoff_internal.geometry_price_allocations(version_id,job_id,page_id,geometry_id,part,shape_revision,base_line_id,quantity,mode)
    values(new.version_id,job.id,sheet.id,item_id,(proof->>'part')::integer,proof->>'shape_revision',base,amount,mode)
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
  insert into takeoff_internal.geometry_price_allocations(version_id,job_id,page_id,geometry_id,part,shape_revision,base_line_id,quantity,mode)
    select p_copy,a.job_id,a.page_id,a.geometry_id,a.part,a.shape_revision,c.id,a.quantity,a.mode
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

commit;
