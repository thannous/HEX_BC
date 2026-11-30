-- A new company starts with the seven supply families of the costing practice (TI-739).
--
-- 027_draft_locks gave them once to the companies that existed then; nothing created them afterwards. A company
-- created since had no family: each of its supply lines fell back to a K FO of 1,02 (tubes included), the Excel
-- template refused a file naming a family, and the costing workbook import left its drafts without one.
--
-- Same codes and names as 027_draft_locks. The K FO base is not written here: private.initialize_kfo_company_default
-- gives 1,13 to the tube and 1,02 to the others. Existing companies are not changed.
--
-- Security definer like public.seed_default_estimate_approval_rule: the company is inserted before its first
-- membership (public.handle_new_user), so the caller cannot write the company's families yet.

create function private.seed_default_supply_types()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.supply_types (tenant_id, code, name)
  values
    (new.id, 'tube', 'Tube'),
    (new.id, 'raccord', 'Raccord'),
    (new.id, 'robinetterie', 'Robinetterie'),
    (new.id, 'vanne', 'Vanne'),
    (new.id, 'calorifuge', 'Calorifuge'),
    (new.id, 'support', 'Support'),
    (new.id, 'divers', 'Divers')
  on conflict (tenant_id, code) do nothing;

  return new;
end;
$$;

revoke all on function private.seed_default_supply_types() from public, anon, authenticated;

create trigger seed_default_supply_types
  after insert on public.tenants
  for each row
  execute function private.seed_default_supply_types();
