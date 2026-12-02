-- Members who can read the marks of an affaire may only see the plans
-- they can access. Keep the report, without names of plans that have no reading
-- to attest them, for readers with limited access to the dossier.

create or replace function public.read_takeoff_symbol_search(p_tenant_id uuid, p_project_id uuid, p_item_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when public.can_access_takeoff_project(p_project_id, p_tenant_id) is true
    then c.result - 'symbol_item_id'
    else (c.result - 'symbol_item_id') #- '{report,unreadPlans}'
  end
  from public.takeoff_count_mark_commands c
  where private.can_access_takeoff_scope(p_tenant_id, p_project_id, null, false) is true
    and c.tenant_id = p_tenant_id and c.project_id = p_project_id and c.kind = 'edit'
    and c.result ? 'symbol_item_id' and c.result ->> 'symbol_item_id' = p_item_id::text
  order by c.created_at desc, c.id desc limit 1
$$;
