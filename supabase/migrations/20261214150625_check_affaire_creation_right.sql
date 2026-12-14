-- The canonical creation RPC runs as service_role and sets user_id from
-- the authenticated actor. Serialize this write with membership/policy changes.
-- Existing projects (including additional versions) are unaffected.
create function private.check_affaire_creation_right()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  rights jsonb;
begin
  perform 1 from public.tenant_memberships
    where tenant_id = new.tenant_id and user_id = new.user_id for share;
  perform 1 from public.tenants where id = new.tenant_id for share;
  select r.roles -> (m.role::text) into rights
    from private.tenant_role_revisions r
    left join public.tenant_memberships m on m.tenant_id = r.tenant_id and m.user_id = new.user_id
    where r.tenant_id = new.tenant_id order by r.revision desc limit 1;
  if found and rights -> 'create' is distinct from 'true'::jsonb then
    raise exception using errcode = '42501', message = 'AFFAIRE_CREATION_FORBIDDEN';
  end if;
  return new;
end;
$$;
revoke all on function private.check_affaire_creation_right() from public, anon, authenticated, service_role;
create trigger role_policy_service_creation before insert on public.estimate_projects
  for each row when (current_user = 'service_role') execute function private.check_affaire_creation_right();
