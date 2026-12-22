begin;
set local lock_timeout = '5s';

-- A declared sale is independent of catalogue costs, authorisations to open
-- source quotes and system-verified snapshots. No source project FK or lookup.
create table public.estimate_sale_references (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  author_id uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  visibility text not null default 'personal' check (visibility in ('personal', 'company')),
  subject_kind text not null check (subject_kind in ('product', 'assembly')),
  subject_id uuid not null,
  scope_hash text not null check (scope_hash ~ '^[0-9a-f]{64}$'),
  scope_confirmed boolean not null default false,
  scope_note text not null check (char_length(btrim(scope_note)) between 1 and 400),
  project_label text not null check (char_length(btrim(project_label)) between 1 and 120),
  source_label text not null check (char_length(btrim(source_label)) between 1 and 160),
  sale_status text not null check (sale_status in ('accepted', 'sent', 'internal')),
  sale_date date not null check (sale_date between date '1900-01-01' and current_date + 1),
  currency text not null check (currency in ('EUR','GBP','USD')),
  unit text not null check (char_length(btrim(unit)) between 1 and 64),
  quantity numeric(12,3) not null check (quantity > 0 and quantity < 1000000000),
  pu_ht_cents integer not null check (pu_ht_cents > 0)
);
create index estimate_sale_references_history on public.estimate_sale_references
  (tenant_id, subject_kind, subject_id, currency, sale_date desc, created_at desc, id);

alter table public.estimate_sale_references enable row level security;
revoke all on public.estimate_sale_references from public, anon, authenticated;
grant select, insert (tenant_id, visibility, subject_kind, subject_id, scope_hash,
  scope_confirmed, scope_note, project_label, source_label, sale_status, sale_date,
  currency, unit, quantity, pu_ht_cents) on public.estimate_sale_references to authenticated;

-- A polymorphic catalogue key. Check that the active member can see the actual
-- object in this tenant on both reads and inserts, including direct REST access.
create policy sale_reference_target on public.estimate_sale_references as restrictive
  for all to authenticated using (
    tenant_id = (select public.current_tenant_id())
    and exists (select 1 from public.tenant_memberships m
      where m.tenant_id = estimate_sale_references.tenant_id
        and m.user_id = (select auth.uid()) and m.role in ('admin','engineer'))
    and case subject_kind
      when 'assembly' then exists (select 1 from public.estimate_assemblies a
        where (a.tenant_id, a.id) = (estimate_sale_references.tenant_id, subject_id))
      when 'product' then exists (select 1 from public.products p
        where (p.tenant_id, p.id) = (estimate_sale_references.tenant_id, subject_id))
      else false end
  );
create policy sale_reference_read on public.estimate_sale_references for select to authenticated
  using (author_id = (select auth.uid()) or visibility = 'company');
create policy sale_reference_record on public.estimate_sale_references for insert to authenticated
  with check (author_id = (select auth.uid()));

commit;
