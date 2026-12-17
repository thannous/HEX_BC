-- Private editable state. A version belongs to exactly one project. No estimate lock or price write.
create table public.supplier_consultation_workspaces (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  project_id uuid not null references public.estimate_projects(id) on delete cascade,
  version_id uuid not null references public.estimate_versions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  workspace jsonb not null check (jsonb_typeof(workspace) = 'object' and octet_length(workspace::text) <= 8388608),
  primary key (version_id, user_id)
);
create index supplier_consultation_owner on public.supplier_consultation_workspaces (user_id, tenant_id, project_id);
create index supplier_consultation_project on public.supplier_consultation_workspaces (project_id);
create index supplier_consultation_tenant on public.supplier_consultation_workspaces (tenant_id);
alter table public.supplier_consultation_workspaces enable row level security;
revoke all on public.supplier_consultation_workspaces from public, anon, authenticated;
grant select, insert, update (workspace) on public.supplier_consultation_workspaces to authenticated;

-- The same predicate is implicitly applied WITH CHECK. The joins also obey project RLS.
create policy personal_consultations on public.supplier_consultation_workspaces
for all to authenticated using (
  user_id = (select auth.uid())
  and tenant_id = (select public.current_tenant_id())
  and exists (
    select 1 from public.estimate_versions v
    join public.estimate_projects p on p.id = v.project_id and p.tenant_id = v.tenant_id
    join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = (select auth.uid())
    where v.id = supplier_consultation_workspaces.version_id
      and p.id = supplier_consultation_workspaces.project_id
      and p.tenant_id = supplier_consultation_workspaces.tenant_id
      and v.status = 'draft' and v.calc_engine_version = 3 and not p.is_archived
      and public.is_tenant_member(p.tenant_id)
      and (m.role = 'admin' or (m.role = 'engineer' and p.user_id = (select auth.uid())))
  )
);

create function private.rotate_consultation_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.revision := gen_random_uuid();
  return new;
end;
$$;
revoke all on function private.rotate_consultation_revision() from public, anon, authenticated;
create trigger rotate_consultation_revision before update on public.supplier_consultation_workspaces
  for each row execute function private.rotate_consultation_revision();
