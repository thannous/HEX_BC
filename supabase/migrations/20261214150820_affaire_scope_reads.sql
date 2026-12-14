-- These two optimized readers repeat the project SELECT policy. Share its
-- restrictive predicate with them, preserving the existing membership checks,
-- service-role path, signatures, privileges and return types.
create function private.affaire_in_scope(p_tenant_id uuid, p_owner uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select case when rights is null then true
    when rights ->> 'open' = 'all' then true
    when rights ->> 'open' = 'own' then p_owner = (select auth.uid())
    else false end
  from (select private.affaire_rights(p_tenant_id) as rights) r;
$$;
revoke all on function private.affaire_in_scope(uuid,uuid) from public, anon;
grant execute on function private.affaire_in_scope(uuid,uuid) to authenticated;

alter policy role_policy_scope on public.estimate_projects
  using (private.affaire_in_scope(tenant_id, user_id));

create or replace function public.read_estimate_version_items(p_tenant_id uuid, p_version_id uuid)
returns setof public.estimate_items
language sql
stable
security definer
set search_path = ''
as $$
  select item.*
  from public.estimate_items item
  where item.tenant_id = p_tenant_id
    and item.version_id = p_version_id
    and (select exists (
      select 1 from public.estimate_versions version
      where version.id = p_version_id and version.tenant_id = p_tenant_id
        and version.calc_engine_version in (1, 3)
    ))
    and (
      (select pg_catalog.current_setting('role', true)) = 'service_role'
      or (select exists (
        select 1
        from public.estimate_versions version
        join public.estimate_projects project
          on project.id = version.project_id and project.tenant_id = version.tenant_id
        where version.id = p_version_id
          and version.tenant_id = p_tenant_id
          and (select public.is_tenant_member(p_tenant_id))
          and (select private.affaire_in_scope(project.tenant_id, project.user_id))
          and (
            project.user_id = (select auth.uid())
            or (select public.has_tenant_role(p_tenant_id, array['admin', 'director']::public.tenant_role[]))
          )
      ))
    );
$$;

create or replace function public.read_takeoff_risk_alerts(p_tenant_id uuid, p_version_id uuid, p_job_id uuid)
returns setof public.estimate_risk_alerts
language sql
stable
security definer
set search_path = ''
as $$
  select alert.*
  from public.estimate_risk_alerts alert
  where alert.tenant_id = p_tenant_id
    and alert.version_id = p_version_id
    and (select exists (
      select 1 from public.estimate_versions version
      where version.id = p_version_id and version.tenant_id = p_tenant_id
        and version.calc_engine_version in (1, 3)
    ))
    and alert.takeoff_job_id = p_job_id
    and (
      (select pg_catalog.current_setting('role', true)) = 'service_role'
      -- One row at most (the job and the version by their keys): the project of the version when the caller passes.
      or alert.project_id = (
        select target.project_id
        from public.takeoff_jobs job
        join public.estimate_versions target on target.id = p_version_id
        where job.id = p_job_id
          and job.tenant_id = p_tenant_id
          and p_tenant_id = (select public.current_tenant_id())
          -- The select policy of takeoff_jobs.
          and (
            (select private.can_access_takeoff_scope(job.tenant_id, job.project_id, job.estimate_version_id, false))
            or (select private.can_read_sent_takeoff_job(job.tenant_id, job.project_id, job.id))
          )
          -- The select policies of estimate_versions, through those of estimate_projects.
          and exists (
            select 1
            from public.estimate_projects project
            where project.id = target.project_id
              and project.tenant_id = target.tenant_id
              and (select public.is_tenant_member(project.tenant_id))
              and (select private.affaire_in_scope(project.tenant_id, project.user_id))
              and (
                project.user_id = (select auth.uid())
                or (select public.has_tenant_role(project.tenant_id, array['admin', 'director']::public.tenant_role[]))
              )
          )
          and (
            job.estimate_version_id = p_version_id
            -- The select policy of takeoff_version_links: its job is `job`, whose tenant and policy are checked here.
            or exists (
              select 1
              from public.takeoff_version_links link
              where link.tenant_id = p_tenant_id
                and link.target_version_id = p_version_id
                and link.takeoff_job_id = p_job_id
                and link.source_version_id = job.estimate_version_id
                and (select public.can_access_takeoff_estimate_version(link.source_version_id, link.tenant_id))
                and (select public.can_access_takeoff_estimate_version(link.target_version_id, link.tenant_id))
            )
          )
          and (select public.can_access_takeoff_estimate_version(p_version_id, p_tenant_id))
          and (select public.can_access_takeoff_estimate_version(job.estimate_version_id, p_tenant_id))
      )
    );
$$;
