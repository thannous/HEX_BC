-- Keep the existing draft policy as the only policy allowing writes.
create policy own_accepted_consultations on public.supplier_consultation_workspaces
for select to authenticated using (
  user_id = (select auth.uid())
  and tenant_id = (select public.current_tenant_id())
  and exists (
    select 1 from public.estimate_versions v
    join public.estimate_projects p on p.id = v.project_id and p.tenant_id = v.tenant_id
    join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = (select auth.uid())
    where v.id = supplier_consultation_workspaces.version_id
      and p.id = supplier_consultation_workspaces.project_id
      and p.tenant_id = supplier_consultation_workspaces.tenant_id
      and v.status = 'accepted' and v.calc_engine_version = 3 and not p.is_archived
      and public.is_tenant_member(p.tenant_id)
      and (m.role = 'admin' or (m.role = 'engineer' and p.user_id = (select auth.uid())))
  )
);
