-- TI-768, lot 1 « Fiche client réutilisable et préremplissage du devis »: the customers of a tenant, their interlocutors,
-- the link of an affaire to one of each, and the interlocutor frozen in the issued offer. No remote application is
-- authorized here.
--
-- 1. public.customers (a fiche client): one name per tenant, whatever its case and spacing (the office picks the fiche
--    that exists instead of making a twin, as for material_request_technicians). Read by the members of the active
--    tenant, added and renamed by its admins and engineers; never deleted by a member (no DELETE grant): the affaires
--    linked to it keep it.
-- 2. public.customer_contacts (its interlocutors): last name required, first name, job title, phone and e-mail
--    optional, an order. Every text is stored trimmed (the offer contract's whitespace class) or null. Same readers and
--    writers, who may also delete one. Its customer and tenant never change after creation (column grants: neither is
--    updatable by a member).
-- 3. public.estimate_projects.customer_id and customer_contact_id, null by default (every existing affaire stays as it
--    is, with its free client_name). Composite keys tie the fiche to the affaire's tenant and the interlocutor to the
--    fiche; a CHECK forbids an interlocutor without a fiche. Deleting an interlocutor clears it on its affaires
--    (ON DELETE SET NULL (customer_contact_id)); a fiche referenced by an affaire cannot be deleted (the default
--    NO ACTION).
-- 4. client_name stays the column every reader uses. While an affaire is linked to a fiche, a BEFORE trigger sets it to
--    the fiche's name (private.sync_estimate_project_customer_name, reading the fiche FOR SHARE when the link is made, so
--    that a concurrent rename is waited for); a rename of the fiche rewrites it on every linked affaire, archived ones
--    included, whoever owns them (private.propagate_customer_name, AFTER UPDATE OF name, security definer). Unlinking
--    keeps the last name as free text.
-- 5. The offer contract: public.estimate_offer_identity_valid accepts an optional project.clientContact
--    { name, jobTitle, phone, email } (name non-empty, the others text or null, no other key), and
--    public.capture_estimate_offer_identity captures the affaire's interlocutor in the same statement image as the
--    affaire and the issuer; the key is absent when the affaire has none, so a copy captured before keeps its bytes and
--    its seal. Both are copied from 20261013130248 (no later migration redefines them); apart from CREATE becoming
--    CREATE OR REPLACE, which keeps their owners and ACLs (service_role only), only the lines under a « TI-768 » comment
--    changed.
-- Regression: supabase/tests/database/customer-records.test.sql

begin;
set local lock_timeout = '10s';

do $preflight$
begin
  if to_regclass('public.estimate_projects') is null
    or to_regclass('public.tenants') is null
    or to_regprocedure('public.estimate_offer_trim(text)') is null
    or to_regprocedure('public.estimate_offer_keys(jsonb,text[],text[])') is null
    or to_regprocedure('public.estimate_offer_text(jsonb,boolean)') is null
    or to_regprocedure('public.estimate_offer_identity_valid(jsonb)') is null
    or to_regprocedure('public.capture_estimate_offer_identity(public.estimate_versions,uuid,jsonb)') is null
    or to_regprocedure('public.set_updated_at()') is null
  then
    raise exception 'TI768_CUSTOMER_RECORDS_PREREQUISITE_MISSING';
  end if;
  if to_regclass('public.customers') is not null or to_regclass('public.customer_contacts') is not null
    or exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'estimate_projects'
        and column_name in ('customer_id', 'customer_contact_id')
    )
  then
    raise exception 'TI768_CUSTOMER_RECORDS_PREFLIGHT: the tables or the columns already exist';
  end if;
end;
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. Fiches clients and their interlocutors.
-- ---------------------------------------------------------------------------
-- A stored text is trimmed with the offer contract's class (public.estimate_offer_trim): it neither starts nor ends with
-- [\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]. Written as a regular expression rather than a
-- call to that function, which members may not execute.
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  name text not null,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customers_name_check check (
    char_length(name) between 1 and 200
    and name !~ U&'^[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]|[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]$'
  ),
  -- The target of the affaire's composite key: a fiche of the affaire's own tenant.
  constraint customers_id_tenant_key unique (id, tenant_id)
);
-- One fiche per name and tenant, whatever its case and spacing: « SCI Les Pins » retyped « sci lespins » is the same.
create unique index customers_tenant_name_key
  on public.customers (tenant_id, lower(regexp_replace(name, '\s+', '', 'g')));
create index customers_created_by_idx on public.customers (created_by);

comment on table public.customers is
  'TI-768: a fiche client of the tenant, linked to affaires (estimate_projects.customer_id). One name per tenant, whatever its case and spacing. Read by the active tenant''s members, added and renamed by its admins and engineers, never deleted by a member. A rename rewrites client_name on every linked affaire.';

create table public.customer_contacts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null default public.current_tenant_id() references public.tenants(id) on delete cascade,
  customer_id uuid not null,
  last_name text not null,
  first_name text,
  job_title text,
  phone text,
  email text,
  position integer not null default 0,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_contacts_customer_tenant_fkey foreign key (customer_id, tenant_id)
    references public.customers (id, tenant_id) on delete cascade,
  -- The target of the affaire's composite key: an interlocutor of the affaire's own fiche.
  constraint customer_contacts_id_customer_key unique (id, customer_id),
  constraint customer_contacts_position_check check (position between 0 and 1000000),
  constraint customer_contacts_last_name_check check (
    char_length(last_name) between 1 and 120
    and last_name !~ U&'^[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]|[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]$'
  ),
  constraint customer_contacts_first_name_check check (first_name is null or (
    char_length(first_name) between 1 and 120
    and first_name !~ U&'^[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]|[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]$'
  )),
  constraint customer_contacts_job_title_check check (job_title is null or (
    char_length(job_title) between 1 and 120
    and job_title !~ U&'^[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]|[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]$'
  )),
  constraint customer_contacts_phone_check check (phone is null or (
    char_length(phone) between 1 and 40
    and phone !~ U&'^[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]|[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]$'
  )),
  constraint customer_contacts_email_check check (email is null or (
    char_length(email) between 5 and 254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ))
);
create index customer_contacts_customer_idx on public.customer_contacts (customer_id, tenant_id, position);
create index customer_contacts_tenant_idx on public.customer_contacts (tenant_id);
create index customer_contacts_created_by_idx on public.customer_contacts (created_by);

comment on table public.customer_contacts is
  'TI-768: the interlocutors of a fiche client (last name required; first name, job title, phone, e-mail optional; trimmed or null). Same readers and writers as the fiche, who may also delete one; its fiche and tenant never change. The affaire''s chosen one (estimate_projects.customer_contact_id) is frozen in the issued offer (project.clientContact).';

create trigger set_customers_updated_at
  before update on public.customers
  for each row execute function public.set_updated_at();
create trigger set_customer_contacts_updated_at
  before update on public.customer_contacts
  for each row execute function public.set_updated_at();

alter table public.customers enable row level security;
alter table public.customers force row level security;
alter table public.customer_contacts enable row level security;
alter table public.customer_contacts force row level security;

revoke all on public.customers, public.customer_contacts from public, anon, authenticated;
-- A fiche is never deleted by a member; only its name changes. An interlocutor keeps its fiche and tenant.
grant select, insert on public.customers to authenticated;
grant update (name) on public.customers to authenticated;
grant select, insert, delete on public.customer_contacts to authenticated;
grant update (last_name, first_name, job_title, phone, email, position) on public.customer_contacts to authenticated;
grant select, insert, update, delete on public.customers, public.customer_contacts to service_role;

create policy "Tenant members read customers"
  on public.customers for select to authenticated
  using (tenant_id = (select public.current_tenant_id()));
create policy "Writers add customers"
  on public.customers for insert to authenticated
  with check (
    tenant_id = (select public.current_tenant_id())
    and created_by = (select auth.uid())
    and (select public.has_tenant_role((select public.current_tenant_id()),
      array['admin'::public.tenant_role, 'engineer'::public.tenant_role]))
  );
create policy "Writers rename customers"
  on public.customers for update to authenticated
  using (
    tenant_id = (select public.current_tenant_id())
    and (select public.has_tenant_role((select public.current_tenant_id()),
      array['admin'::public.tenant_role, 'engineer'::public.tenant_role]))
  )
  with check (
    tenant_id = (select public.current_tenant_id())
    and (select public.has_tenant_role((select public.current_tenant_id()),
      array['admin'::public.tenant_role, 'engineer'::public.tenant_role]))
  );

create policy "Tenant members read customer contacts"
  on public.customer_contacts for select to authenticated
  using (tenant_id = (select public.current_tenant_id()));
create policy "Writers add customer contacts"
  on public.customer_contacts for insert to authenticated
  with check (
    tenant_id = (select public.current_tenant_id())
    and created_by = (select auth.uid())
    and (select public.has_tenant_role((select public.current_tenant_id()),
      array['admin'::public.tenant_role, 'engineer'::public.tenant_role]))
  );
create policy "Writers change customer contacts"
  on public.customer_contacts for update to authenticated
  using (
    tenant_id = (select public.current_tenant_id())
    and (select public.has_tenant_role((select public.current_tenant_id()),
      array['admin'::public.tenant_role, 'engineer'::public.tenant_role]))
  )
  with check (
    tenant_id = (select public.current_tenant_id())
    and (select public.has_tenant_role((select public.current_tenant_id()),
      array['admin'::public.tenant_role, 'engineer'::public.tenant_role]))
  );
create policy "Writers delete customer contacts"
  on public.customer_contacts for delete to authenticated
  using (
    tenant_id = (select public.current_tenant_id())
    and (select public.has_tenant_role((select public.current_tenant_id()),
      array['admin'::public.tenant_role, 'engineer'::public.tenant_role]))
  );

-- ---------------------------------------------------------------------------
-- 2. The affaire's fiche and interlocutor.
-- ---------------------------------------------------------------------------
alter table public.estimate_projects
  add column customer_id uuid,
  add column customer_contact_id uuid,
  add constraint estimate_projects_customer_fkey foreign key (customer_id, tenant_id)
    references public.customers (id, tenant_id),
  add constraint estimate_projects_customer_contact_fkey foreign key (customer_contact_id, customer_id)
    references public.customer_contacts (id, customer_id) on delete set null (customer_contact_id),
  add constraint estimate_projects_customer_contact_requires_customer_check
    check (customer_contact_id is null or customer_id is not null);
create index estimate_projects_customer_idx on public.estimate_projects (customer_id, tenant_id)
  where customer_id is not null;
create index estimate_projects_customer_contact_idx on public.estimate_projects (customer_contact_id, customer_id)
  where customer_contact_id is not null;

comment on column public.estimate_projects.customer_id is
  'TI-768: the fiche client of the affaire (public.customers, same tenant), or null for a free client_name. While set, client_name is the fiche''s name (private.sync_estimate_project_customer_name, private.propagate_customer_name).';
comment on column public.estimate_projects.customer_contact_id is
  'TI-768: the interlocutor of the offer, one of the fiche''s contacts, or null; cleared when the contact is deleted. Captured in the issued offer as project.clientContact.';

-- While linked, the affaire's client is its fiche's name. The fiche is read FOR SHARE when the link is made or changed:
-- a rename under way is waited for, and the name read is the one it commits. When the link does not change (the affaire
-- saved again with the same fiche), a plain read is enough: a concurrent rename rewrites this affaire after it, and a
-- share lock there would deadlock with that rename (which holds the fiche, then waits for this affaire's row).
-- Security definer so that whoever may write the affaire (its owner, an admin, a server path) reads the fiche without
-- its RLS: it is a fiche of the affaire's own tenant, which the composite key checks anyway. A fiche not found leaves
-- client_name alone and the key refuses the row.
create function private.sync_estimate_project_customer_name()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  fiche_name text;
begin
  if new.customer_id is null then
    return new;
  end if;
  if tg_op = 'INSERT' or new.customer_id is distinct from old.customer_id then
    select customer.name into fiche_name from public.customers customer
    where customer.id = new.customer_id and customer.tenant_id = new.tenant_id
    for share;
  else
    select customer.name into fiche_name from public.customers customer
    where customer.id = new.customer_id and customer.tenant_id = new.tenant_id;
  end if;
  if found then
    new.client_name := fiche_name;
  end if;
  return new;
end;
$$;
revoke all on function private.sync_estimate_project_customer_name() from public, anon, authenticated;
create trigger sync_estimate_project_customer_name
  before insert or update of customer_id, client_name on public.estimate_projects
  for each row execute function private.sync_estimate_project_customer_name();

-- A rename reaches every affaire linked to the fiche, archived ones included (the link holds while archived, and a
-- linked affaire shows its fiche's name), whoever owns them: the renamer may write none of them. Issued offers keep
-- their frozen copy.
create function private.propagate_customer_name()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.estimate_projects project
  set client_name = new.name
  where project.customer_id = new.id and project.tenant_id = new.tenant_id
    and project.client_name is distinct from new.name;
  return null;
end;
$$;
revoke all on function private.propagate_customer_name() from public, anon, authenticated;
create trigger propagate_customer_name
  after update of name on public.customers
  for each row when (old.name is distinct from new.name)
  execute function private.propagate_customer_name();

-- ---------------------------------------------------------------------------
-- 3. The interlocutor in the offer contract.
-- ---------------------------------------------------------------------------
create or replace function public.estimate_offer_identity_valid(value jsonb)
returns boolean language plpgsql immutable security invoker set search_path='' as $$
declare part jsonb; k text;
begin
  if not public.estimate_offer_keys(value,array['schemaVersion','version','project','issuer','company'])
    or value->'schemaVersion' is distinct from '1'::jsonb or not public.estimate_offer_company_valid(value->'company') then return false; end if;
  part:=value->'version';
  if not public.estimate_offer_keys(part,array['id','tenantId','projectId','contentRevision'])
    or not public.estimate_offer_uuid(part->'id') or not public.estimate_offer_uuid(part->'tenantId')
    or not public.estimate_offer_uuid(part->'projectId') or not public.estimate_offer_number(part->'contentRevision',1,9007199254740991) then return false; end if;
  part:=value->'project';
  -- TI-768: clientContact is optional, absent from every copy captured without an interlocutor.
  if not public.estimate_offer_keys(part,array['name','reference','estimateReference','clientName','siteAddress'],array['clientContact']) or not public.estimate_offer_text(part->'name') then return false; end if;
  foreach k in array array['reference','estimateReference','clientName','siteAddress'] loop
    if not public.estimate_offer_text(part->k,true) then return false; end if;
  end loop;
  -- TI-768: { name, jobTitle, phone, email }, a non-empty name, the others text or null, no other key.
  if part ? 'clientContact' then
    if not public.estimate_offer_keys(part->'clientContact',array['name','jobTitle','phone','email'])
      or not public.estimate_offer_text(part->'clientContact'->'name') then return false; end if;
    foreach k in array array['jobTitle','phone','email'] loop
      if not public.estimate_offer_text(part->'clientContact'->k,true) then return false; end if;
    end loop;
  end if;
  part:=value->'issuer';
  if not public.estimate_offer_keys(part,array['userId','displayName','displayRole','phone','email'])
    or not public.estimate_offer_uuid(part->'userId') or not public.estimate_offer_text(part->'displayName') then return false; end if;
  foreach k in array array['displayRole','phone','email'] loop
    if not public.estimate_offer_text(part->k,true) then return false; end if;
  end loop;
  return true;
end;
$$;

create or replace function public.capture_estimate_offer_identity(version public.estimate_versions,p_actor_user_id uuid,p_company_snapshot jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare project public.estimate_projects; issuer public.profiles; captured_source jsonb; raw_name text; raw_role text; raw_email text;
  name_source text; display_name text; display_email text; display_role text; identity_snapshot jsonb; reference text;
  -- TI-768: the interlocutor read and the project part built before the snapshot.
  contact jsonb; contact_name text; project_snapshot jsonb;
begin
  if current_user<>'service_role' then raise exception using errcode='42501',message='SERVICE_ROLE_REQUIRED'; end if;
  if not public.estimate_offer_company_valid(p_company_snapshot) then raise exception using errcode='22023',message='OFFER_COMPANY_SNAPSHOT_INVALID'; end if;
  -- Both rows are captured by ONE statement image. The issuer is the actual
  -- renderer actor, never project.user_id; sent resend does not call this path.
  -- TI-768: the affaire's interlocutor joins the same image (null without one).
  select jsonb_build_object('project',to_jsonb(p),'issuer',to_jsonb(a),'contact',to_jsonb(c)) into captured_source from public.estimate_projects p cross join public.profiles a
    left join public.customer_contacts c on c.id=p.customer_contact_id and c.customer_id=p.customer_id and c.tenant_id=p.tenant_id
    where p.id=version.project_id and p.tenant_id=version.tenant_id and a.id=p_actor_user_id;
  project:=jsonb_populate_record(null::public.estimate_projects,captured_source->'project');
  issuer:=jsonb_populate_record(null::public.profiles,captured_source->'issuer');
  if project.id is null or issuer.id is null then raise exception using errcode='23514',message='OFFER_IDENTITY_SOURCE_MISSING'; end if;
  raw_name:=public.estimate_offer_trim(coalesce(issuer.full_name,'')); raw_role:=public.estimate_offer_trim(coalesce(issuer.job_title,'')); raw_email:=public.estimate_offer_trim(coalesce(issuer.work_email,''));
  name_source:=coalesce(nullif(raw_name,''),raw_email);
  display_email:=coalesce(nullif(raw_email,''),case when name_source ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then name_source else null end);
  if name_source ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    select string_agg(case when n=1 then upper(left(lower(part),1))||substring(lower(part) from 2) else upper(part) end,' ' order by n)
      into display_name from regexp_split_to_table(split_part(name_source,'@',1),'[._-]+') with ordinality s(part,n) where part<>'';
    display_name:=coalesce(display_name,'Utilisateur');
  else display_name:=coalesce(nullif(name_source,''),p_company_snapshot->>'name'); end if;
  display_role:=case when raw_role<>'' and raw_role !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'
    and raw_role<>raw_name and raw_role is distinct from display_email then raw_role else null end;
  reference:=nullif(public.estimate_offer_trim(project.estimate_reference),'');
  if reference is not null and version.version_number>1 then reference:=reference||'_V'||version.version_number; end if;
  -- TI-768: the project part, unchanged, built here (inline before) so that clientContact can join it.
  project_snapshot:=jsonb_build_object('name',project.name,'reference',project.reference,'estimateReference',reference,
    'clientName',nullif(public.estimate_offer_trim(project.client_name),''),'siteAddress',nullif(public.estimate_offer_trim(project.site_address),''));
  -- TI-768: name = « first_name last_name », every run of the trim class made one space, then trimmed; the other fields
  -- trimmed, empty as null. No interlocutor (or an empty name): no key.
  contact:=captured_source->'contact';
  if jsonb_typeof(contact)='object' then
    contact_name:=public.estimate_offer_trim(regexp_replace(concat_ws(' ',contact->>'first_name',contact->>'last_name'),
      U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',' ','g'));
    if contact_name<>'' then
      project_snapshot:=project_snapshot||jsonb_build_object('clientContact',jsonb_build_object('name',contact_name,
        'jobTitle',nullif(public.estimate_offer_trim(contact->>'job_title'),''),
        'phone',nullif(public.estimate_offer_trim(contact->>'phone'),''),
        'email',nullif(public.estimate_offer_trim(contact->>'email'),'')));
    end if;
  end if;
  identity_snapshot:=jsonb_build_object('schemaVersion',1,'version',jsonb_build_object('id',version.id,'tenantId',version.tenant_id,
    'projectId',version.project_id,'contentRevision',version.content_revision),
    -- TI-768: the project part built above.
    'project',project_snapshot,
    'issuer',jsonb_build_object('userId',p_actor_user_id,'displayName',display_name,'displayRole',display_role,
      'phone',nullif(public.estimate_offer_trim(issuer.phone),''),'email',display_email),'company',p_company_snapshot);
  if not public.estimate_offer_identity_valid(identity_snapshot) then raise exception using errcode='23514',message='OFFER_IDENTITY_SNAPSHOT_INVALID'; end if;
  return identity_snapshot;
end;
$$;

commit;
