-- TI-859, client mail of a quote. No remote application is authorized here.
-- From a « Préchiffrage » or a « Devis », the office prepares the subject and the body of the mail that goes with the
-- PDF, and copies them into its own mailbox: nothing is sent from the application. Each text follows, in this order,
-- the member's own template, the company's, then the standard French text
-- (src/lib/client-mail/template.ts). A text left NULL is not written at that level.
--
-- 1. public.customer_contacts.civility ('madame', 'monsieur' or NULL): how the mail greets the interlocutor
--    (« Bonjour Madame Martin, »); NULL greets with « Bonjour, ». Same readers and writers as the other columns of an
--    interlocutor. It is not part of the issued offer: public.capture_estimate_offer_identity is unchanged.
-- 2. public.client_mail_personal_templates: one row per membership (tenant, member), which nobody else reads or
--    changes, an admin included: a subject and a body per document type, and a signature. Bounded to 200, 4000 and
--    600 characters, never blank, a subject on one line, one text at least.
--    - The keys are the database's: at insert the member is auth.uid(), whoever the caller named, and the tenant
--      public.current_tenant_id(); a caller that names another tenant is refused (CLIENT_MAIL_TENANT_CHANGED),
--      not refiled. Afterwards they never change (CLIENT_MAIL_PERSONAL_TEMPLATE_KEY_IMMUTABLE).
--      Writes need a user session (CLIENT_MAIL_PERSONAL_TEMPLATE_USER_ONLY): the service role writes none.
--    - RLS, forced: a member reads, adds, changes and deletes only their own row in their active tenant.
--    - It belongs to the membership (composite FK, ON DELETE CASCADE). Deleting the row is « Revenir aux modèles de
--      l'entreprise ».
-- 3. public.tenant_client_mail_templates: the company's templates, one row per tenant.
--    - Read by the members of the active tenant: tenant_id and the four texts only (column grants); never its author.
--    - Written only through public.save_tenant_client_mail_templates (atomic upsert of the four texts) and
--      public.reset_tenant_client_mail_templates (idempotent delete), by an admin of the caller's ACTIVE tenant: a
--      tenant_memberships row (active tenant, auth.uid(), admin). public.has_tenant_role is not used here: it also
--      admits the platform's global admins. The tenant is never passed by the caller.
-- Regression: supabase/tests/database/client-mail-templates.test.sql.

begin;
set local lock_timeout = '10s';

do $preflight$
begin
  if to_regprocedure('public.current_tenant_id()') is null
    or to_regclass('public.tenants') is null
    or to_regclass('public.tenant_memberships') is null
    or to_regclass('public.profiles') is null
    or to_regclass('public.customer_contacts') is null
    or not exists (
      select 1 from pg_constraint constraint_
      where constraint_.conrelid = 'public.tenant_memberships'::regclass
        and constraint_.contype in ('u', 'p')
        and (
          select array_agg(attribute.attname::text order by attribute.attname)
          from pg_attribute attribute
          where attribute.attrelid = constraint_.conrelid and attribute.attnum = any(constraint_.conkey)
        ) = array['tenant_id', 'user_id']
    )
  then
    raise exception 'TI859_CLIENT_MAIL_TEMPLATES_PREREQUISITE_MISSING';
  end if;
  if to_regclass('public.client_mail_personal_templates') is not null
    or to_regclass('public.tenant_client_mail_templates') is not null
    or exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'customer_contacts' and column_name = 'civility'
    )
  then
    raise exception 'TI859_CLIENT_MAIL_TEMPLATES_PREFLIGHT: a table or the column already exists';
  end if;
end;
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. The civility of an interlocutor.
-- ---------------------------------------------------------------------------
alter table public.customer_contacts
  add column civility text,
  add constraint customer_contacts_civility_check check (civility is null or civility in ('madame', 'monsieur'));

comment on column public.customer_contacts.civility is
  'TI-859: how a client mail greets the interlocutor (madame, monsieur); NULL greets without a name. Not part of the issued offer.';

grant update (civility) on public.customer_contacts to authenticated;

-- ---------------------------------------------------------------------------
-- 2. A member's own templates.
-- ---------------------------------------------------------------------------
create table public.client_mail_personal_templates (
  tenant_id uuid not null,
  user_id uuid not null,
  preliminary_subject text,
  preliminary_body text,
  quote_subject text,
  quote_body text,
  signature text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint client_mail_personal_templates_pkey primary key (tenant_id, user_id),
  constraint client_mail_personal_templates_membership_fkey foreign key (tenant_id, user_id)
    references public.tenant_memberships (tenant_id, user_id) on delete cascade,
  constraint client_mail_personal_templates_preliminary_subject_check check (preliminary_subject is null or (
    char_length(preliminary_subject) between 1 and 200 and preliminary_subject ~ '[^[:space:]]'
    and preliminary_subject !~ E'[\n\r]')),
  constraint client_mail_personal_templates_preliminary_body_check check (preliminary_body is null or (
    char_length(preliminary_body) between 1 and 4000 and preliminary_body ~ '[^[:space:]]')),
  constraint client_mail_personal_templates_quote_subject_check check (quote_subject is null or (
    char_length(quote_subject) between 1 and 200 and quote_subject ~ '[^[:space:]]'
    and quote_subject !~ E'[\n\r]')),
  constraint client_mail_personal_templates_quote_body_check check (quote_body is null or (
    char_length(quote_body) between 1 and 4000 and quote_body ~ '[^[:space:]]')),
  constraint client_mail_personal_templates_signature_check check (signature is null or (
    char_length(signature) between 1 and 600 and signature ~ '[^[:space:]]')),
  constraint client_mail_personal_templates_not_empty_check check (
    num_nonnulls(preliminary_subject, preliminary_body, quote_subject, quote_body, signature) > 0)
);

comment on table public.client_mail_personal_templates is
  'TI-859: a member''s own templates of the client mail of a quote, per membership. Keys set by trigger from auth.uid() and current_tenant_id(), then frozen; only the member reads or writes it. A NULL text follows the company''s template, else the standard text.';

create index client_mail_personal_templates_user_idx on public.client_mail_personal_templates (user_id);

-- The member and the tenant are the database's, never the client's. Runs as the caller.
create function private.enforce_client_mail_personal_template_write()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  actor_user_id uuid := (select auth.uid());
  active_tenant_id uuid;
begin
  if actor_user_id is null then
    raise exception using errcode = '42501', message = 'CLIENT_MAIL_PERSONAL_TEMPLATE_USER_ONLY';
  end if;
  if tg_op = 'INSERT' then
    active_tenant_id := (select public.current_tenant_id());
    if active_tenant_id is null then
      raise exception using errcode = '42501', message = 'CLIENT_MAIL_PERSONAL_TEMPLATE_NO_TENANT';
    end if;
    -- A writer may name the tenant its screen read. Another than the active one is refused, never refiled: the
    -- texts typed for one company are not stored in another one the member switched to meanwhile.
    if new.tenant_id is not null and new.tenant_id is distinct from active_tenant_id then
      raise exception using errcode = 'P0001', message = 'CLIENT_MAIL_TENANT_CHANGED';
    end if;
    new.user_id := actor_user_id;
    new.tenant_id := active_tenant_id;
    new.created_at := now();
  else
    if new.user_id is distinct from old.user_id or new.tenant_id is distinct from old.tenant_id then
      raise exception using errcode = '42501', message = 'CLIENT_MAIL_PERSONAL_TEMPLATE_KEY_IMMUTABLE';
    end if;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.enforce_client_mail_personal_template_write() from public, anon, authenticated;

create trigger enforce_client_mail_personal_template_write
  before insert or update on public.client_mail_personal_templates
  for each row execute function private.enforce_client_mail_personal_template_write();

alter table public.client_mail_personal_templates enable row level security;
alter table public.client_mail_personal_templates force row level security;

revoke all on public.client_mail_personal_templates from public, anon, authenticated;
grant select, insert, update, delete on public.client_mail_personal_templates to authenticated;
grant select, delete on public.client_mail_personal_templates to service_role;

create policy "Members read their own client mail templates"
  on public.client_mail_personal_templates for select to authenticated
  using (user_id = (select auth.uid()) and tenant_id = (select public.current_tenant_id()));

create policy "Members add their own client mail templates"
  on public.client_mail_personal_templates for insert to authenticated
  with check (user_id = (select auth.uid()) and tenant_id = (select public.current_tenant_id()));

create policy "Members change their own client mail templates"
  on public.client_mail_personal_templates for update to authenticated
  using (user_id = (select auth.uid()) and tenant_id = (select public.current_tenant_id()))
  with check (user_id = (select auth.uid()) and tenant_id = (select public.current_tenant_id()));

create policy "Members delete their own client mail templates"
  on public.client_mail_personal_templates for delete to authenticated
  using (user_id = (select auth.uid()) and tenant_id = (select public.current_tenant_id()));

-- ---------------------------------------------------------------------------
-- 3. The company's templates.
-- ---------------------------------------------------------------------------
create table public.tenant_client_mail_templates (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  preliminary_subject text,
  preliminary_body text,
  quote_subject text,
  quote_body text,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint tenant_client_mail_templates_preliminary_subject_check check (preliminary_subject is null or (
    char_length(preliminary_subject) between 1 and 200 and preliminary_subject ~ '[^[:space:]]'
    and preliminary_subject !~ E'[\n\r]')),
  constraint tenant_client_mail_templates_preliminary_body_check check (preliminary_body is null or (
    char_length(preliminary_body) between 1 and 4000 and preliminary_body ~ '[^[:space:]]')),
  constraint tenant_client_mail_templates_quote_subject_check check (quote_subject is null or (
    char_length(quote_subject) between 1 and 200 and quote_subject ~ '[^[:space:]]'
    and quote_subject !~ E'[\n\r]')),
  constraint tenant_client_mail_templates_quote_body_check check (quote_body is null or (
    char_length(quote_body) between 1 and 4000 and quote_body ~ '[^[:space:]]')),
  constraint tenant_client_mail_templates_not_empty_check check (
    num_nonnulls(preliminary_subject, preliminary_body, quote_subject, quote_body) > 0)
);

comment on table public.tenant_client_mail_templates is
  'TI-859: the company''s templates of the client mail of a quote, used where a member wrote none. Read by the members of the active tenant (tenant_id and the texts); written only by public.save_tenant_client_mail_templates and public.reset_tenant_client_mail_templates (admins of the active tenant).';
comment on column public.tenant_client_mail_templates.updated_by is
  'TI-859: admin who last saved it. Never readable by members.';

create index tenant_client_mail_templates_updated_by_idx on public.tenant_client_mail_templates (updated_by);

alter table public.tenant_client_mail_templates enable row level security;
alter table public.tenant_client_mail_templates force row level security;

revoke all on public.tenant_client_mail_templates from public, anon, authenticated;
grant select (tenant_id, preliminary_subject, preliminary_body, quote_subject, quote_body)
  on public.tenant_client_mail_templates to authenticated;
grant select, insert, update, delete on public.tenant_client_mail_templates to service_role;

create policy "Members read their active tenant's client mail templates"
  on public.tenant_client_mail_templates for select to authenticated
  using (tenant_id = (select public.current_tenant_id()));

-- The caller's active tenant when they are one of its admins (a membership row), else null.
create function private.client_mail_template_admin_tenant()
returns uuid language sql stable security definer set search_path = '' as $$
  select membership.tenant_id
  from public.tenant_memberships membership
  where membership.tenant_id = (select public.current_tenant_id())
    and membership.user_id = (select auth.uid())
    and membership.role = 'admin'::public.tenant_role
$$;

revoke all on function private.client_mail_template_admin_tenant() from public, anon, authenticated;

create function public.save_tenant_client_mail_templates(
  p_preliminary_subject text,
  p_preliminary_body text,
  p_quote_subject text,
  p_quote_body text,
  p_expected_tenant_id uuid default null
)
returns table (
  tenant_id uuid,
  preliminary_subject text,
  preliminary_body text,
  quote_subject text,
  quote_body text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  admin_tenant_id uuid := private.client_mail_template_admin_tenant();
begin
  if admin_tenant_id is null then
    raise exception using errcode = '42501', message = 'TENANT_CLIENT_MAIL_TEMPLATES_ADMIN_ONLY';
  end if;
  -- The screen names the company it read: an admin who meanwhile works in another one writes nothing there.
  if p_expected_tenant_id is not null and p_expected_tenant_id is distinct from admin_tenant_id then
    raise exception using errcode = 'P0001', message = 'CLIENT_MAIL_TENANT_CHANGED';
  end if;

  return query
  insert into public.tenant_client_mail_templates as company (
    tenant_id, preliminary_subject, preliminary_body, quote_subject, quote_body, updated_by, updated_at
  ) values (
    admin_tenant_id, p_preliminary_subject, p_preliminary_body, p_quote_subject, p_quote_body, (select auth.uid()), now()
  )
  on conflict on constraint tenant_client_mail_templates_pkey do update
    set preliminary_subject = excluded.preliminary_subject,
        preliminary_body = excluded.preliminary_body,
        quote_subject = excluded.quote_subject,
        quote_body = excluded.quote_body,
        updated_by = excluded.updated_by,
        updated_at = excluded.updated_at
  returning company.tenant_id, company.preliminary_subject, company.preliminary_body, company.quote_subject,
    company.quote_body;
end;
$$;

comment on function public.save_tenant_client_mail_templates(text, text, text, text, uuid) is
  'TI-859: an admin of the caller''s active tenant saves its client mail templates (the four texts at once, NULL for a text left to the standard). TENANT_CLIENT_MAIL_TEMPLATES_ADMIN_ONLY otherwise; CLIENT_MAIL_TENANT_CHANGED when p_expected_tenant_id names another tenant than the active one; bounds by the table''s checks (23514).';

create function public.reset_tenant_client_mail_templates(p_expected_tenant_id uuid default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  admin_tenant_id uuid := private.client_mail_template_admin_tenant();
begin
  if admin_tenant_id is null then
    raise exception using errcode = '42501', message = 'TENANT_CLIENT_MAIL_TEMPLATES_ADMIN_ONLY';
  end if;
  if p_expected_tenant_id is not null and p_expected_tenant_id is distinct from admin_tenant_id then
    raise exception using errcode = 'P0001', message = 'CLIENT_MAIL_TENANT_CHANGED';
  end if;
  delete from public.tenant_client_mail_templates company where company.tenant_id = admin_tenant_id;
  return found;
end;
$$;

comment on function public.reset_tenant_client_mail_templates(uuid) is
  'TI-859: an admin of the caller''s active tenant removes its client mail templates (the standard texts apply); repeating it is harmless. CLIENT_MAIL_TENANT_CHANGED when p_expected_tenant_id names another tenant than the active one. Answers whether templates were removed.';

revoke all on function public.save_tenant_client_mail_templates(text, text, text, text, uuid) from public, anon;
revoke all on function public.reset_tenant_client_mail_templates(uuid) from public, anon;
grant execute on function public.save_tenant_client_mail_templates(text, text, text, text, uuid) to authenticated, service_role;
grant execute on function public.reset_tenant_client_mail_templates(uuid) to authenticated, service_role;

commit;
