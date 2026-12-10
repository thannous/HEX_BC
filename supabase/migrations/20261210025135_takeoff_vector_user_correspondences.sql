begin;

-- « Cette couleur est l’EF » (TI-662, source « user »): a takeoff operator says which network the strokes of one pen
-- draw on one page of a plan file, for a page whose legend cannot be read and whose pipes carry no label. The member
-- says it on a job's vector reading of the page; it holds for the plan file's page, so a later reading of the same file
-- reads the page with it (worker-server.ts). A new revision is a new plan file: it starts without correspondences.
-- The server reads the page again with it before anything is kept, and the length reaches the estimate only through
-- the member's own entry. A row is append-only: withdrawing it stamps who and when, so the page keeps its history.
create table takeoff_internal.vector_correspondences (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  plan_file_id uuid not null references public.plan_files(id) on delete cascade,
  source_page integer not null check (source_page > 0),
  -- The reading's page the member said it on (gone with that reading, the row stays with its plan page).
  vector_page_id uuid references public.takeoff_vector_pages(id) on delete set null,
  -- The pen as the reading groups it (page-model.ts groupId): « oc:<layer> » or « c:<colour>|w:<width>|d:<dash> ».
  group_id text not null check (char_length(group_id) between 3 and 300 and group_id ~ '^(oc|c):'),
  network text not null check (network in (
    'EF','EFA','ECS','RECS','EU','EV','EUV','EUG','EP','CS','COND','VP','GAZ','RIA','SPK',
    'CHW','CHW-S','CHW-R','HW','HW-S','HW-R','GLY','GLY-S','GLY-R','HRC','HRC-S','HRC-R','CW','CW-S','CW-R')),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  removed_by uuid,
  removed_at timestamptz,
  check ((removed_by is null) = (removed_at is null))
);
-- One network per pen and plan page at a time.
create unique index takeoff_vector_correspondences_active
  on takeoff_internal.vector_correspondences (plan_file_id, source_page, group_id) where removed_at is null;
create index takeoff_vector_correspondences_plan_page
  on takeoff_internal.vector_correspondences (plan_file_id, source_page, created_at desc, id desc);
create index takeoff_vector_correspondences_tenant on takeoff_internal.vector_correspondences (tenant_id);
create index takeoff_vector_correspondences_vector_page on takeoff_internal.vector_correspondences (vector_page_id);
-- The readings of a plan page, for the policy below.
create index takeoff_vector_pages_plan_page_idx on public.takeoff_vector_pages (tenant_id, plan_file_id, source_page)
  where plan_file_id is not null;
alter table takeoff_internal.vector_correspondences enable row level security;
alter table takeoff_internal.vector_correspondences force row level security;
revoke all on takeoff_internal.vector_correspondences from public, anon, authenticated, service_role;
grant select on takeoff_internal.vector_correspondences to authenticated;
grant select, insert, update on takeoff_internal.vector_correspondences to service_role;
-- Read as the plan page's readings are: the active company's, through a job's estimate access (the page's own RLS).
create policy read_vector_correspondences_of_visible_page on takeoff_internal.vector_correspondences
  for select to authenticated using (
    tenant_id = (select public.current_tenant_id())
    and exists (select 1 from public.takeoff_vector_pages page
      where page.tenant_id = vector_correspondences.tenant_id and page.plan_file_id = vector_correspondences.plan_file_id
        and page.source_page = vector_correspondences.source_page)
  );

create view public.takeoff_vector_correspondences with (security_invoker = true) as
  select id, tenant_id, plan_file_id, source_page, vector_page_id, group_id, network, created_by, created_at, removed_by, removed_at
  from takeoff_internal.vector_correspondences;
revoke all on public.takeoff_vector_correspondences from public, anon, authenticated, service_role;
grant select on public.takeoff_vector_correspondences to authenticated, service_role;

-- The job and page an operator may say a pen of, locked for the write: the operator's active company (as
-- current_tenant_id() picks it), a completed level C job of a plan set, on a live affaire, by an administrator or the
-- affaire's engineer, a page of a plan file still the company's, with a verified or calibrated scale. Two readings of one plan page write
-- its correspondences one after the other (a transaction lock on the plan page).
create function takeoff_internal.vector_correspondence_page(p_tenant uuid, p_job uuid, p_page uuid, p_actor uuid)
returns public.takeoff_vector_pages language plpgsql security invoker set search_path = pg_catalog as $$
declare
  job public.takeoff_jobs;
  page public.takeoff_vector_pages;
begin
  if p_tenant is distinct from (select m.tenant_id from public.tenant_memberships m
      join public.tenants t on t.id = m.tenant_id and t.is_active where m.user_id = p_actor
      order by m.is_default desc, m.created_at asc limit 1 for share of m, t) then return null; end if;
  select j.* into job from public.takeoff_jobs j
    join public.estimate_projects p on p.tenant_id = j.tenant_id and p.id = j.project_id and not p.is_archived
    join public.tenant_memberships m on m.tenant_id = j.tenant_id and m.user_id = p_actor
    join public.tenants t on t.id = j.tenant_id and t.is_active
    where j.tenant_id = p_tenant and j.id = p_job and j.status = 'completed' and j.level = 'C' and j.plan_set_id is not null
      and (m.role = 'admin' or (m.role = 'engineer' and p.user_id = p_actor))
    for share of j, p, m, t;
  if not found then return null; end if;
  select * into page from public.takeoff_vector_pages
    where id = p_page and tenant_id = p_tenant and job_id = p_job for share;
  if not found or page.plan_file_id is null
    or coalesce(page.reading #>> '{scale,status}', '') not in ('calibrated', 'verified') then return null; end if;
  -- The plan file is still the company's (a page keeps the id of a plan file deleted since).
  perform 1 from public.plan_files f where f.id = page.plan_file_id and f.tenant_id = p_tenant for share;
  if not found then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff_vector_correspondences:' || page.plan_file_id || ':' || page.source_page, 0));
  return page;
end;
$$;
revoke all on function takeoff_internal.vector_correspondence_page(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function takeoff_internal.vector_correspondence_page(uuid, uuid, uuid, uuid) to service_role;

-- Keeps « this pen is p_network » on the plan page. The same pen already said with the same network answers its row (a
-- retry); with another network it is refused (withdraw it first). p_kept names the page's kept rows the server read
-- the length with: once another member kept or withdrew one since, the length shown is no longer the page's and the
-- save is refused under the plan page's lock. Null when the job, page or role does not allow it.
create function public.save_takeoff_vector_correspondence(p_tenant uuid, p_job uuid, p_page uuid, p_actor uuid,
  p_group text, p_network text, p_kept uuid[])
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  page public.takeoff_vector_pages;
  kept takeoff_internal.vector_correspondences;
begin
  page := takeoff_internal.vector_correspondence_page(p_tenant, p_job, p_page, p_actor);
  if page.id is null then return null; end if;
  if array(select c.id from takeoff_internal.vector_correspondences c
      where c.plan_file_id = page.plan_file_id and c.source_page = page.source_page and c.removed_at is null order by c.id)
    is distinct from array(select k from unnest(coalesce(p_kept, '{}'::uuid[])) k order by k) then
    raise exception using errcode = '40001', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED';
  end if;
  select * into kept from takeoff_internal.vector_correspondences
    where plan_file_id = page.plan_file_id and source_page = page.source_page and group_id = p_group and removed_at is null;
  if found then
    if kept.network is distinct from p_network then
      raise exception using errcode = '23505', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_TAKEN';
    end if;
  else
    if (select count(*) from takeoff_internal.vector_correspondences
        where plan_file_id = page.plan_file_id and source_page = page.source_page and removed_at is null) >= 40 then
      raise exception using errcode = '54000', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT';
    end if;
    insert into takeoff_internal.vector_correspondences(tenant_id, plan_file_id, source_page, vector_page_id, group_id,
        network, created_by)
      values (p_tenant, page.plan_file_id, page.source_page, p_page, p_group, p_network, p_actor) returning * into kept;
  end if;
  return jsonb_build_object('id', kept.id, 'plan_file_id', kept.plan_file_id, 'source_page', kept.source_page,
    'vector_page_id', kept.vector_page_id, 'group_id', kept.group_id,
    'network', kept.network, 'created_by', kept.created_by, 'created_at', kept.created_at);
end;
$$;
revoke all on function public.save_takeoff_vector_correspondence(uuid, uuid, uuid, uuid, text, text, uuid[]) from public, anon, authenticated;
grant execute on function public.save_takeoff_vector_correspondence(uuid, uuid, uuid, uuid, text, text, uuid[]) to service_role;

-- Withdraws a kept correspondence of the plan page: its row stays, stamped. A row already withdrawn answers as it is;
-- a row not of the plan page answers null. The job, page or role refusing it raises, so the member is told why.
create function public.remove_takeoff_vector_correspondence(p_tenant uuid, p_job uuid, p_page uuid, p_actor uuid, p_id uuid)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  page public.takeoff_vector_pages;
  kept takeoff_internal.vector_correspondences;
begin
  page := takeoff_internal.vector_correspondence_page(p_tenant, p_job, p_page, p_actor);
  if page.id is null then
    raise exception using errcode = '42501', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_REFUSED';
  end if;
  update takeoff_internal.vector_correspondences set removed_by = p_actor, removed_at = clock_timestamp()
    where id = p_id and plan_file_id = page.plan_file_id and source_page = page.source_page and tenant_id = p_tenant
      and removed_at is null
    returning * into kept;
  if not found then
    select * into kept from takeoff_internal.vector_correspondences
      where id = p_id and plan_file_id = page.plan_file_id and source_page = page.source_page and tenant_id = p_tenant;
    if not found then return null; end if;
  end if;
  return jsonb_build_object('id', kept.id, 'removed_at', kept.removed_at);
end;
$$;
revoke all on function public.remove_takeoff_vector_correspondence(uuid, uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.remove_takeoff_vector_correspondence(uuid, uuid, uuid, uuid, uuid) to service_role;

commit;
