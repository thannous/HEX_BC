-- Keys remain stable. Names and grants are tenant-specific, append-only snapshots.
-- An organisation without a revision keeps the existing business rules.
create table private.tenant_role_revisions (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  revision integer not null check (revision > 0),
  roles jsonb not null,
  actor_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id, revision)
);
alter table private.tenant_role_revisions enable row level security;
revoke all on private.tenant_role_revisions from public, anon, authenticated;

create function public.read_role_policy(p_tenant_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_tenant_id is null or p_tenant_id is distinct from public.current_tenant_id() then
    raise insufficient_privilege;
  end if;
  return (select jsonb_build_object('revision', r.revision, 'roles', r.roles)
    from private.tenant_role_revisions r where r.tenant_id = p_tenant_id
    order by r.revision desc limit 1);
end;
$$;

create function public.read_role_history(p_tenant_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_tenant_id is distinct from public.current_tenant_id() or not exists (
    select 1 from public.tenant_memberships m
    where m.tenant_id = p_tenant_id and m.user_id = auth.uid() and m.role = 'admin'
  ) then raise insufficient_privilege; end if;
  -- The eleventh entry is the baseline for the tenth displayed change.
  return (select coalesce(jsonb_agg(jsonb_build_object('revision', h.revision, 'roles', h.roles,
    'at', h.recorded_at, 'by', coalesce(nullif(btrim(p.full_name), ''), 'Administrateur'))
    order by h.revision desc), '[]'::jsonb)
    from (select * from private.tenant_role_revisions
          where tenant_id = p_tenant_id order by revision desc limit 11) h
    left join public.tenant_memberships m on m.tenant_id = h.tenant_id and m.user_id = h.actor_id
    left join public.profiles p on p.id = m.user_id);
end;
$$;

create function public.save_role_policy(p_tenant_id uuid, p_revision integer, p_roles jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  previous private.tenant_role_revisions%rowtype;
  keys constant text[] := array['admin','director','engineer','viewer'];
  actions constant text[] := array['assign','create','remove','dossier','approve','send'];
  fields constant text[] := actions || array['name','open','edit'];
  names text[] := '{}';
  k text;
  a text;
  v jsonb;
  label text;
begin
  if auth.uid() is null or p_tenant_id is distinct from public.current_tenant_id() then
    raise insufficient_privilege;
  end if;
  perform 1 from public.tenant_memberships where user_id = auth.uid() order by id for share;
  perform 1 from public.tenant_memberships m join public.tenants t on t.id = m.tenant_id
    where t.id = p_tenant_id and t.is_active and m.user_id = auth.uid() and m.role = 'admin'
    for update of t;
  if not found or p_tenant_id is distinct from public.current_tenant_id() then raise insufficient_privilege; end if;

  select * into previous from private.tenant_role_revisions
    where tenant_id = p_tenant_id order by revision desc limit 1;
  if coalesce(previous.revision, 0) is distinct from p_revision then
    raise exception using errcode = '40001', message = 'ROLE_POLICY_CHANGED';
  end if;
  if jsonb_typeof(p_roles) is distinct from 'object' or not (p_roles ?& keys)
     or p_roles - keys <> '{}'::jsonb or p_roles = previous.roles then
    raise invalid_parameter_value;
  end if;
  foreach k in array keys loop
    v := p_roles -> k;
    label := v ->> 'name';
    if jsonb_typeof(v) <> 'object' or not (v ?& fields) or v - fields <> '{}'::jsonb
      or jsonb_typeof(v -> 'name') <> 'string' or length(label) not between 1 and 40
      or label <> normalize(btrim(label)) or label ~ '[[:cntrl:]]|^[[:space:]]|[[:space:]]$'
      or label ~ U&'[\00AD\061C\200B-\200F\202A-\202E\2060-\206F\FEFF]'
      or lower(label) = any(names)
      or coalesce(v ->> 'open','') not in ('none','own','all')
      or coalesce(v ->> 'edit','') not in ('none','own','all')
      or (k in ('viewer','engineer') and v ->> 'open' = 'all')
      or (v ->> 'edit' = 'all' and v ->> 'open' <> 'all')
      or (v ->> 'edit' = 'own' and v ->> 'open' = 'none') then
      raise invalid_parameter_value;
    end if;
    names := array_append(names, lower(label));
    foreach a in array actions loop
      if jsonb_typeof(v -> a) <> 'boolean' or (v -> a = 'true'::jsonb and (
        v ->> 'open' = 'none' or
        (a in ('assign','approve') and v ->> 'open' <> 'all') or
        (a = 'approve' and k not in ('admin','director')) or
        (a in ('create','remove','dossier','send') and k not in ('admin','engineer'))
      )) then raise invalid_parameter_value; end if;
    end loop;
  end loop;
  insert into private.tenant_role_revisions(tenant_id, revision, roles, actor_id)
    values (p_tenant_id, p_revision + 1, p_roles, auth.uid());
  return p_revision + 1;
end;
$$;

-- Null is reserved for an unconfigured tenant. A missing membership has no rights.
create function private.affaire_rights(p_tenant_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(r.roles -> (m.role::text), '{}'::jsonb)
  from private.tenant_role_revisions r
  left join public.tenant_memberships m on m.tenant_id = r.tenant_id and m.user_id = auth.uid()
    and m.tenant_id = public.current_tenant_id()
  where r.tenant_id = p_tenant_id order by r.revision desc limit 1;
$$;
revoke all on function private.affaire_rights(uuid) from public, anon;
grant execute on function private.affaire_rights(uuid) to authenticated;

-- Never create a permissive SELECT policy. Only narrow the existing
-- owner/admin/director access to project fiches. Other business areas
-- keep their existing independent access checks.
create policy role_policy_scope on public.estimate_projects
  as restrictive for all to authenticated
  using (
    private.affaire_rights(tenant_id) is null or
    private.affaire_rights(tenant_id) ->> 'open' = 'all' or
    (private.affaire_rights(tenant_id) ->> 'open' = 'own' and user_id = (select auth.uid()))
  );
create policy role_policy_create on public.estimate_projects
  as restrictive for insert to authenticated with check (
    private.affaire_rights(tenant_id) is null or private.affaire_rights(tenant_id) -> 'create' = 'true'::jsonb
  );
create policy role_policy_remove on public.estimate_projects
  as restrictive for delete to authenticated using (
    private.affaire_rights(tenant_id) is null or private.affaire_rights(tenant_id) -> 'remove' = 'true'::jsonb
  );

-- Existing policies can allow direct updates. Delegated transfers must go through
-- the compare-and-swap RPC. A metadata grant never grants broader UPDATE access.
create function private.guard_affaire_fields()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  rights jsonb := private.affaire_rights(old.tenant_id);
begin
  if old.tenant_id is distinct from new.tenant_id then raise insufficient_privilege; end if;
  if rights is null then return new; end if;
  if old.user_id is distinct from new.user_id then raise insufficient_privilege; end if;
  if row(old.name,old.reference,old.client_name,old.project_type,old.lot_name,old.submission_deadline_at,
         old.site_address,old.site_contacts,old.customer_id,old.customer_contact_id)
     is distinct from
     row(new.name,new.reference,new.client_name,new.project_type,new.lot_name,new.submission_deadline_at,
         new.site_address,new.site_contacts,new.customer_id,new.customer_contact_id)
     and not coalesce(rights ->> 'edit' = 'all' or
        (rights ->> 'edit' = 'own' and old.user_id = auth.uid()), false)
  then raise insufficient_privilege; end if;
  return new;
end;
$$;
revoke all on function private.guard_affaire_fields() from public, anon, authenticated;
create trigger zz_guard_affaire_fields before update on public.estimate_projects
  for each row when (current_user = 'authenticated') execute function private.guard_affaire_fields();

-- The two authorised writes below accept neither a role nor an actor from the client.
-- Lock current membership + tenant across a write, then resolve the latest grants.
create function private.lock_affaire_rights(p_tenant_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare rights jsonb;
begin
  perform 1 from public.tenant_memberships where user_id = auth.uid() order by id for share;
  perform 1 from public.tenants where id = p_tenant_id and is_active for share;
  if not found or p_tenant_id is distinct from public.current_tenant_id() then raise insufficient_privilege; end if;
  rights := private.affaire_rights(p_tenant_id);
  if rights is null or rights = '{}'::jsonb then raise insufficient_privilege; end if;
  return rights;
end;
$$;
revoke all on function private.lock_affaire_rights(uuid) from public, anon, authenticated;

create function public.update_affaire_fiche(p_tenant_id uuid, p_project_id uuid, p_patch jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  rights jsonb := private.lock_affaire_rights(p_tenant_id);
  item public.estimate_projects%rowtype;
begin
  if jsonb_typeof(p_patch) is distinct from 'object' or
     p_patch - array['name','client_name','reference','project_type','lot_name','submission_deadline_at',
                     'site_address','site_contacts','customer_id','customer_contact_id'] <> '{}'::jsonb
  then raise invalid_parameter_value; end if;
  select * into item from public.estimate_projects
    where tenant_id = p_tenant_id and id = p_project_id and not is_archived
      and (rights ->> 'edit' = 'all' or (rights ->> 'edit' = 'own' and user_id = auth.uid()))
    for update;
  if not found then return false; end if;
  item := jsonb_populate_record(item, p_patch);
  if nullif(btrim(item.name),'') is null or length(item.name) > 200 or length(item.reference) > 200
     or length(item.site_address) > 1000 or length(item.lot_name) > 120 or length(item.client_name) > 200
  then raise invalid_parameter_value; end if;
  update public.estimate_projects set
    name = item.name, client_name = item.client_name, reference = item.reference,
    project_type = item.project_type, lot_name = item.lot_name, submission_deadline_at = item.submission_deadline_at,
    site_address = item.site_address, site_contacts = item.site_contacts,
    customer_id = item.customer_id, customer_contact_id = item.customer_contact_id
    where tenant_id = p_tenant_id and id = p_project_id;
  return found;
end;
$$;

create function public.read_affaire_assignment(p_tenant_id uuid, p_project_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  rights jsonb := private.affaire_rights(p_tenant_id);
  owner_id uuid;
  candidates jsonb := '[]'::jsonb;
  current_owner jsonb;
begin
  select user_id into owner_id from public.estimate_projects
    where tenant_id = p_tenant_id and id = p_project_id and not is_archived
    and (rights ->> 'open' = 'all' or (rights ->> 'open' = 'own' and user_id = auth.uid()));
  if not found then raise insufficient_privilege; end if;

  select jsonb_build_object('userId', owner_id, 'role', m.role,
    'label', coalesce(nullif(btrim(p.full_name), ''), 'Nom non renseigné'))
  into current_owner from public.tenant_memberships m left join public.profiles p on p.id = m.user_id
  where m.tenant_id = p_tenant_id and m.user_id = owner_id;
  if rights -> 'assign' = 'true'::jsonb then
    select coalesce(jsonb_agg(jsonb_build_object('userId', m.user_id, 'role', m.role,
        'label', coalesce(nullif(btrim(p.full_name), ''), 'Nom non renseigné')) order by p.full_name, m.user_id), '[]'::jsonb)
    into candidates from public.tenant_memberships m join public.profiles p on p.id = m.user_id
    cross join (select roles from private.tenant_role_revisions
                where tenant_id = p_tenant_id order by revision desc limit 1) r
    where m.tenant_id = p_tenant_id and m.user_id <> owner_id and m.role in ('engineer','admin')
      and r.roles -> (m.role::text) ->> 'open' in ('own','all');
  end if;
  return jsonb_build_object('current', coalesce(current_owner, jsonb_build_object(
    'userId', owner_id, 'role', null, 'label', 'Responsable indisponible')), 'candidates', candidates);
end;
$$;

create function public.transfer_affaire(p_tenant_id uuid, p_project_id uuid, p_owner uuid, p_expected uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  rights jsonb := private.lock_affaire_rights(p_tenant_id);
begin
  if rights -> 'assign' is distinct from 'true'::jsonb or p_owner = p_expected then raise insufficient_privilege; end if;
  perform 1 from public.tenant_memberships m
    cross join (select roles from private.tenant_role_revisions
                where tenant_id = p_tenant_id order by revision desc limit 1) r
    where m.tenant_id = p_tenant_id and m.user_id = p_owner and m.role in ('admin','engineer')
      and r.roles -> (m.role::text) ->> 'open' in ('own','all')
    for share of m;
  if not found then raise exception using errcode = '23503', message = 'AFFAIRE_RECIPIENT_UNAVAILABLE'; end if;
  update public.estimate_projects set user_id = p_owner
    where id = p_project_id and tenant_id = p_tenant_id and user_id = p_expected and not is_archived;
  if not found then return null; end if;
  return jsonb_build_object('user_id', p_owner);
end;
$$;

-- Recheck actual decisions, including direct calls to the existing decision RPCs.
-- Supersession updates are not decisions.
create function private.guard_role_decision()
returns trigger language plpgsql security definer set search_path = '' as $$
declare rights jsonb := private.affaire_rights(new.tenant_id);
begin
  if rights is not null and rights -> 'approve' is distinct from 'true'::jsonb then
    raise insufficient_privilege;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_role_decision() from public, anon, authenticated;
create trigger role_policy_review_decision before update on public.estimate_review_cycles
  for each row when (new.decided_at is not null and old.decided_at is distinct from new.decided_at)
  execute function private.guard_role_decision();
create trigger role_policy_approval_decision before update on public.estimate_approvals
  for each row when (new.decided_at is not null and old.decided_at is distinct from new.decided_at)
  execute function private.guard_role_decision();

-- Dispatch reservations use a service client. Check the original actor, not the
-- service account, before accepting a new reservation. Never rewrite sent mail.
create function private.guard_role_email()
returns trigger language plpgsql security definer set search_path = '' as $$
declare actor_rights jsonb;
begin
  select r.roles -> (m.role::text) into actor_rights
    from private.tenant_role_revisions r
    left join public.tenant_memberships m on m.tenant_id = r.tenant_id and m.user_id = new.created_by
    where r.tenant_id = new.tenant_id order by r.revision desc limit 1;
  if found and (actor_rights -> 'send' is distinct from 'true'::jsonb or not exists (
    select 1 from public.estimate_versions v join public.estimate_projects p
      on p.id = v.project_id and p.tenant_id = v.tenant_id
    where v.tenant_id = new.tenant_id and v.id = new.version_id
      and (actor_rights ->> 'open' = 'all' or p.user_id = new.created_by)
  )) then raise insufficient_privilege; end if;
  return new;
end;
$$;
revoke all on function private.guard_role_email() from public, anon, authenticated;
create trigger role_policy_email_dispatch before insert on public.estimate_emails
  for each row when (new.type = 'initial') execute function private.guard_role_email();
create trigger role_policy_email_rearm before update on public.estimate_emails
  for each row when (new.type = 'initial' and old.status = 'failed' and new.status = 'preparing')
  execute function private.guard_role_email();

revoke all on function public.read_role_policy(uuid), public.read_role_history(uuid),
  public.save_role_policy(uuid,integer,jsonb), public.read_affaire_assignment(uuid,uuid),
  public.transfer_affaire(uuid,uuid,uuid,uuid), public.update_affaire_fiche(uuid,uuid,jsonb)
  from public, anon, authenticated;
grant execute on function public.read_role_policy(uuid), public.read_role_history(uuid),
  public.save_role_policy(uuid,integer,jsonb), public.read_affaire_assignment(uuid,uuid),
  public.transfer_affaire(uuid,uuid,uuid,uuid), public.update_affaire_fiche(uuid,uuid,jsonb)
  to authenticated;
