-- Access to the file of an affaire (received documents, brief, register, Drive folder, assistant conversations, material
-- requests and their quotes, supply cost) follows the roles set by the company, as access to the affaires does (policy
-- role_policy_scope of public.estimate_projects). A company that never set its roles keeps the same access, and nobody
-- gains any.
-- The rule of private.affaire_in_scope is restated in both functions: the policies ask them for each row, and the nested
-- call multiplied the time of a read. supabase/tests/database/affaire-file-access-company-roles.test.sql keeps them equal.
create or replace function public.can_read_affaire_intake_project(p_project_id uuid, p_tenant_id uuid default public.current_tenant_id())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.estimate_projects p
    where p.id = p_project_id
      and p.tenant_id = p_tenant_id
      and (
        p.user_id = (select auth.uid())
        or (select public.has_tenant_role(p_tenant_id, array['admin'::public.tenant_role, 'director'::public.tenant_role]))
      )
      -- The latest roles set by the company, if any, open this affaire to the member.
      and coalesce((
        select case latest.roles -> (
            select m.role::text from public.tenant_memberships m
            where m.tenant_id = p.tenant_id and m.user_id = (select auth.uid())
          ) ->> 'open' when 'all' then true when 'own' then p.user_id = (select auth.uid()) else false end
        from private.tenant_role_revisions latest where latest.tenant_id = p.tenant_id order by latest.revision desc limit 1
      ), true)
  );
$$;

create or replace function public.can_access_affaire_intake_project(p_project_id uuid, p_tenant_id uuid default public.current_tenant_id())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.estimate_projects p
    where p.id = p_project_id
      and p.tenant_id = p_tenant_id
      and (
        p.user_id = (select auth.uid())
        or (select public.has_tenant_role(p_tenant_id, array['admin'::public.tenant_role]))
      )
      -- The latest roles set by the company, if any, open this affaire to the member.
      and coalesce((
        select case latest.roles -> (
            select m.role::text from public.tenant_memberships m
            where m.tenant_id = p.tenant_id and m.user_id = (select auth.uid())
          ) ->> 'open' when 'all' then true when 'own' then p.user_id = (select auth.uid()) else false end
        from private.tenant_role_revisions latest where latest.tenant_id = p.tenant_id order by latest.revision desc limit 1
      ), true)
  );
$$;
