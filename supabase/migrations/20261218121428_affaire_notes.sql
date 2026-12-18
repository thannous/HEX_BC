-- Independent of estimate_projects.notes, which can carry pricing rules and AI inputs.
create table public.affaire_notes (
  tenant_id uuid not null,
  project_id uuid not null,
  body text not null check (char_length(body) <= 20000),
  revision uuid not null default gen_random_uuid(),
  primary key (tenant_id, project_id),
  foreign key (tenant_id, project_id) references public.estimate_projects (tenant_id, id) on delete cascade
);
alter table public.affaire_notes enable row level security;
revoke all on public.affaire_notes from public, anon, authenticated;
grant select, insert (tenant_id, project_id, body), update (body) on public.affaire_notes to authenticated;

-- Both paths use the parent project's RLS, including the active role's opening scope.
create policy read_affaire_notes on public.affaire_notes for select to authenticated using (
  tenant_id = (select public.current_tenant_id()) and exists (
    select 1 from public.estimate_projects p
    where (p.tenant_id, p.id) = (affaire_notes.tenant_id, affaire_notes.project_id)
      and not p.is_archived
  )
);

-- The fiche can be delegated independently of estimate writes. Only the original
-- role defaults apply when the tenant has never configured a policy.
create policy edit_affaire_notes on public.affaire_notes for all to authenticated using (
  tenant_id = (select public.current_tenant_id()) and exists (
    select 1 from public.estimate_projects p
    join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = (select auth.uid())
    where (p.tenant_id, p.id) = (affaire_notes.tenant_id, affaire_notes.project_id)
      and not p.is_archived
      and case
        when private.affaire_rights(p.tenant_id) is null then
          m.role = 'admin' or (m.role = 'engineer' and p.user_id = m.user_id)
        when private.affaire_rights(p.tenant_id) ->> 'edit' = 'all' then true
        when private.affaire_rights(p.tenant_id) ->> 'edit' = 'own' then p.user_id = m.user_id
        else false
      end
  )
);

-- Clearing the body keeps the row. Older tabs cannot accidentally recreate the previous text.
create function private.rotate_affaire_notes_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.revision := gen_random_uuid();
  return new;
end;
$$;
revoke all on function private.rotate_affaire_notes_revision() from public, anon, authenticated;
create trigger rotate_affaire_notes_revision before update on public.affaire_notes
  for each row execute function private.rotate_affaire_notes_revision();
