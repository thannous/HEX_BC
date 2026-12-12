-- A personal overlay on a specific sheet. No count page, measured trace, scale, price or
-- item is created, modified or locked by an annotation. The original PDF is never altered.
begin;
set local lock_timeout = '5s';

create table private.takeoff_plan_annotations (
  tenant_id uuid not null,
  project_id uuid not null,
  author_id uuid not null references auth.users(id) on delete cascade,
  plan_id uuid not null,
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  page integer not null check (page between 1 and 100000),
  revision integer not null check (revision > 0),
  marks jsonb not null check (jsonb_typeof(marks) = 'array' and jsonb_array_length(marks) <= 1000
    and octet_length(marks::text) <= 2097152),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, project_id, author_id, plan_id, digest, page),
  foreign key (project_id, tenant_id) references public.estimate_projects (id, tenant_id) on delete cascade
);
create index takeoff_plan_annotations_author_idx on private.takeoff_plan_annotations (author_id);
alter table private.takeoff_plan_annotations enable row level security;
revoke all on private.takeoff_plan_annotations from public, anon, authenticated, service_role;

-- Only the server supplies the authenticated member, tenant, module default and validated
-- annotations. Null marks mean read, [] means a deliberately blank sheet (keep its revision).
create function private.personal_plan_annotations(p_tenant_id uuid, p_actor_id uuid, p_project_id uuid,
  p_sheet jsonb, p_module_default boolean, p_seen integer, p_marks jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  logical_id uuid := (p_sheet->>'plan')::uuid;
  file_id uuid := (p_sheet->>'file')::uuid;
  sha text := p_sheet->>'digest';
  sheet_number integer := (p_sheet->>'page')::integer;
  writing boolean := p_marks is not null;
  prep integer;
  last_page integer;
  saved private.takeoff_plan_annotations%rowtype;
begin
  if (auth.uid() is not null and auth.uid() is distinct from p_actor_id)
    or private.takeoff_plan_shape_scope(p_tenant_id, p_actor_id, p_project_id, writing) is not true
    or private.takeoff_module_enabled(p_tenant_id, p_module_default) is not true then
    raise exception 'ANNOTATIONS_FORBIDDEN' using errcode = '42501';
  end if;
  if writing then
    perform 1 from public.estimate_projects where id = p_project_id and tenant_id = p_tenant_id for share;
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.concat_ws(':',
      'personal-annotations', p_tenant_id, p_actor_id, p_project_id, logical_id, sha, sheet_number), 0));
  end if;
  -- Same source checks as hand measures, without registering any evidence on their behalf.
  if exists (select 1 from public.takeoff_item_answers a where a.tenant_id = p_tenant_id and a.project_id = p_project_id
    and a.plan_logical_id = logical_id and a.plan_file_id = file_id and a.plan_content_sha256 = sha) then
    select private.takeoff_plan_trace_last_page(p_tenant_id, p_project_id, logical_id, file_id, sha)
      into last_page from private.takeoff_plan_trace_sealed_copy(p_tenant_id, p_project_id, logical_id, file_id,
        p_sheet->>'generation', sha);
  else
    select revision into prep from public.takeoff_preparations where tenant_id = p_tenant_id and project_id = p_project_id for share;
    select c.page_count into last_page from private.takeoff_plan_trace_confirmed_copy(
      p_tenant_id, p_project_id, prep, logical_id, file_id, sha) c
      where (p_sheet->>'generation' is null or c.plan_generation = p_sheet->>'generation');
  end if;
  if sheet_number is null or sheet_number not between 1 and coalesce(last_page, 0) then
    raise exception 'ANNOTATIONS_NOT_FOUND' using errcode = 'P0002';
  end if;
  if writing then
    perform 1 from public.tenant_memberships where user_id = p_actor_id order by tenant_id for share;
    perform 1 from public.tenants where id = p_tenant_id for share;
    perform 1 from public.feature_flags where tenant_id = p_tenant_id and flag_key = 'TAKEOFF_MODULE_ENABLED' for share;
  end if;
  if private.takeoff_plan_shape_scope(p_tenant_id, p_actor_id, p_project_id, writing) is not true
    or private.takeoff_module_enabled(p_tenant_id, p_module_default) is not true then
    raise exception 'ANNOTATIONS_FORBIDDEN' using errcode = '42501';
  end if;
  select * into saved from private.takeoff_plan_annotations a
    where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.author_id = p_actor_id
      and a.plan_id = logical_id and a.digest = sha and a.page = sheet_number;
  if not writing then
    return pg_catalog.jsonb_build_object('revision', coalesce(saved.revision, 0),
      'marks', coalesce(saved.marks, '[]'::jsonb), 'viewer', p_actor_id,
      'editable', private.takeoff_plan_shape_scope(p_tenant_id, p_actor_id, p_project_id, true));
  end if;
  -- Also acknowledges an identical retry after a lost response. Never replace unseen changes.
  if saved.marks = p_marks then
    return pg_catalog.jsonb_build_object('revision', saved.revision);
  end if;
  if p_seen is distinct from coalesce(saved.revision, 0) then
    raise exception 'ANNOTATIONS_STALE' using errcode = '40001';
  end if;
  insert into private.takeoff_plan_annotations (tenant_id, project_id, author_id, plan_id, digest, page, revision, marks)
    values (p_tenant_id, p_project_id, p_actor_id, logical_id, sha, sheet_number, p_seen + 1, p_marks)
    on conflict (tenant_id, project_id, author_id, plan_id, digest, page)
    do update set marks = excluded.marks, revision = excluded.revision, updated_at = now();
  return pg_catalog.jsonb_build_object('revision', p_seen + 1);
end;
$$;

-- Bind the private function at definition time. No schema or table privileges for clients.
create function public.takeoff_personal_plan_annotations(p_tenant_id uuid, p_actor_id uuid, p_project_id uuid,
  p_sheet jsonb, p_module_default boolean, p_seen integer default null, p_marks jsonb default null)
returns jsonb language sql security invoker set search_path = ''
return private.personal_plan_annotations(p_tenant_id, p_actor_id, p_project_id, p_sheet, p_module_default, p_seen, p_marks);

revoke all on function private.personal_plan_annotations(uuid,uuid,uuid,jsonb,boolean,integer,jsonb) from public, anon, authenticated;
revoke all on function public.takeoff_personal_plan_annotations(uuid,uuid,uuid,jsonb,boolean,integer,jsonb) from public, anon, authenticated;
grant execute on function private.personal_plan_annotations(uuid,uuid,uuid,jsonb,boolean,integer,jsonb) to service_role;
grant execute on function public.takeoff_personal_plan_annotations(uuid,uuid,uuid,jsonb,boolean,integer,jsonb) to service_role;
commit;
