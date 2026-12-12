alter table public.affaire_intake_documents
  drop constraint affaire_intake_documents_document_kind_check,
  add constraint affaire_intake_documents_document_kind_check check (
    document_kind in ('dpgf', 'accepted_quote', 'plans', 'cctp', 'bpu_dqe', 'annexes', 'emails', 'a_classer')
  );

-- External evidence is not an issuance or a portal decision. A new sale
-- requires a new source document. The frozen prices survive later triage.
create table public.affaire_accepted_quotes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  document_id uuid not null unique,
  document_updated_at timestamptz not null,
  file_name text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  currency text not null check (currency in ('EUR','GBP','USD')),
  total_ht_cents integer not null check (total_ht_cents > 0),
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 2000),
  confirmed_at timestamptz not null default now(),
  confirmed_by uuid not null,
  foreign key (project_id, tenant_id) references public.estimate_projects (id, tenant_id) on delete cascade
);
create index affaire_accepted_quotes_project_idx on public.affaire_accepted_quotes(project_id, tenant_id);
alter table public.affaire_accepted_quotes enable row level security;
revoke all on public.affaire_accepted_quotes from public, anon, authenticated, service_role;
grant select on public.affaire_accepted_quotes to authenticated;
grant select, insert on public.affaire_accepted_quotes to service_role;
create policy affaire_accepted_quotes_read on public.affaire_accepted_quotes for select to authenticated
  using ((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)));

-- Serialize confirmation against a document being reclassified or removed.
create function private.check_accepted_quote_source() returns trigger
  language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.affaire_intake_documents d
    join public.estimate_projects p on p.id = d.project_id and p.tenant_id = d.tenant_id
    join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = new.confirmed_by
    where d.id = new.document_id and d.project_id = new.project_id and d.tenant_id = new.tenant_id
      and d.file_name = new.file_name and d.updated_at = new.document_updated_at
      and d.upload_status = 'uploaded' and d.classification_status = 'classified'
      and d.document_kind = 'accepted_quote' and d.deleted_at is null and d.deletion_token is null
      and (d.classification_source = 'manual' or d.manually_overridden_at is not null)
      and not p.is_archived and (m.role = 'admin' or (m.role = 'engineer' and p.user_id = m.user_id))
    for share of d, p, m;
  if not found then
    raise exception 'Source unavailable' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.check_accepted_quote_source() from public, anon, authenticated;
create trigger check_accepted_quote_source before insert on public.affaire_accepted_quotes
  for each row execute function private.check_accepted_quote_source();
