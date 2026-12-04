begin;

-- Keep the cancellation for the lifetime of the version. An HTTP acquisition
-- may arrive arbitrarily late. Ordinary releases do not add a row.
create table private.retired_draft_lock_sessions (
  version_id uuid not null references public.estimate_versions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  primary key (version_id, user_id, session_id)
);
-- Support the cascade on account deletion as well as the version-first primary key.
create index retired_draft_lock_sessions_user_id_idx on private.retired_draft_lock_sessions (user_id);
alter table private.retired_draft_lock_sessions enable row level security;
revoke all on private.retired_draft_lock_sessions from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.assign_draft_lock_tenant_id()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  parent_tenant_id uuid;
begin
  if tg_op = 'UPDATE' and (
    old.version_id is distinct from new.version_id
    or old.user_id is distinct from new.user_id
    or old.session_id is distinct from new.session_id
    or old.tenant_id is distinct from new.tenant_id
    or old.locked_at is distinct from new.locked_at
    or old.created_at is distinct from new.created_at
  ) then
    raise exception using
      errcode = '23514',
      message = 'DRAFT_LOCK_IDENTITY_IMMUTABLE';
  end if;

  if tg_op = 'INSERT' then
    -- Same key as public.takeover_estimate_draft_lock.
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(new.version_id::text, 0)
    );
    if exists (
      select 1 from private.retired_draft_lock_sessions s
      where s.version_id = new.version_id and s.user_id = new.user_id and s.session_id = new.session_id
    ) then
      raise exception using errcode = 'P0001', message = 'DRAFT_LOCK_SESSION_RETIRED';
    end if;
  end if;

  select ev.tenant_id into parent_tenant_id
  from public.estimate_versions ev
  where ev.id = new.version_id;

  if parent_tenant_id is null then
    raise exception using
      errcode = '23503',
      message = 'DRAFT_LOCK_VERSION_NOT_FOUND';
  end if;

  new.tenant_id := parent_tenant_id;
  return new;
end;
$function$;

create function public.retire_estimate_draft_lock_session(p_version_id uuid, p_session_id uuid)
returns setof public.draft_locks
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  tenant uuid := public.current_tenant_id();
begin
  if actor is null or not exists (
    select 1 from public.estimate_versions v
    join public.estimate_projects p on p.id = v.project_id and p.tenant_id = v.tenant_id
    where v.id = p_version_id and v.tenant_id = tenant
      and (p.user_id = actor or exists (
        select 1 from public.tenant_memberships m where m.user_id = actor and m.tenant_id = tenant and m.role = 'admin'
      ))
  ) then
    raise exception using errcode = '42501', message = 'DRAFT_LOCK_ACCESS_DENIED';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_version_id::text, 0));
  insert into private.retired_draft_lock_sessions(version_id, user_id, session_id)
  values (p_version_id, actor, p_session_id) on conflict do nothing;
  return query delete from public.draft_locks l
    where l.version_id = p_version_id and l.tenant_id = tenant
      and l.user_id = actor and l.session_id = p_session_id
    returning l.*;
end;
$$;
revoke all on function public.retire_estimate_draft_lock_session(uuid, uuid) from public, anon;
grant execute on function public.retire_estimate_draft_lock_session(uuid, uuid) to authenticated;

commit;
