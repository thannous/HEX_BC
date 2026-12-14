-- PostgREST computed field. Fetch the policy in the same statement as the
-- active membership, without another network trip or a client-side cache.
-- Use the same caller and tenant checks as the standalone settings reader.
create function public.affaire_role_policy(m public.tenant_memberships)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select case when m.user_id = (select auth.uid())
                   and m.tenant_id = (select public.current_tenant_id())
    then public.read_role_policy(m.tenant_id) end;
$$;
revoke all on function public.affaire_role_policy(public.tenant_memberships) from public, anon;
grant execute on function public.affaire_role_policy(public.tenant_memberships) to authenticated;
