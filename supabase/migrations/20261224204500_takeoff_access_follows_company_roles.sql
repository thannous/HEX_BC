-- Takeoff access follows the roles set by the company, as access to the affaires does (policy role_policy_scope of
-- public.estimate_projects). A company that never set its roles keeps the same access, and nobody gains any.
-- The rule of private.affaire_in_scope is restated here: the policies ask this function for each row, and the nested
-- call multiplied the time of a read. supabase/tests/database/takeoff-access-company-roles.test.sql keeps them equal.
create or replace function private.can_access_takeoff_scope(p_tenant_id uuid, p_project_id uuid, p_version_id uuid, p_write boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and p_tenant_id = (select public.current_tenant_id())
    -- The latest roles set by the company, if any, open this affaire to the member.
    and not exists (
      select 1
      from (select roles from private.tenant_role_revisions where tenant_id = p_tenant_id order by revision desc limit 1) latest
      where not exists (
        select 1
        from public.estimate_projects p
        join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = (select auth.uid())
        where p.id = p_project_id and p.tenant_id = p_tenant_id
          and case latest.roles -> m.role::text ->> 'open' when 'all' then true when 'own' then p.user_id = m.user_id else false end
      )
    )
    and case
      when p_version_id is not null then
        public.can_access_takeoff_estimate_version(p_version_id, p_tenant_id)
        and exists (select 1 from public.estimate_versions v
          where v.id = p_version_id and v.tenant_id = p_tenant_id and v.project_id = p_project_id)
        and (not p_write or public.has_tenant_role(p_tenant_id, array['admin', 'engineer']::public.tenant_role[]))
      else exists (
        select 1
        from public.estimate_projects p
        join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = (select auth.uid())
        where p.id = p_project_id and p.tenant_id = p_tenant_id and not p.is_archived
          and case when p_write then
            m.role = 'admin' or (m.role = 'engineer' and p.user_id = m.user_id)
          else public.can_read_affaire_intake_project(p_project_id, p_tenant_id)
          end
      )
    end
$$;
