-- The companies that have no supply family receive the seven of the costing practice.
--
-- 027_draft_locks gave them to the companies that existed then, and 20261130082628 to each company created after it.
-- A company created between the two has none: the products and prices template refuses every file naming a family,
-- and each supply line of its estimates falls back to a K FO of 1,02, tubes included.
--
-- Same codes and names as 027_draft_locks and private.seed_default_supply_types. A company that already has at least
-- one family keeps its own list untouched: it chose it. The K FO base is not written here: the insert goes through
-- private.initialize_kfo_company_default, as for a new company (1,13 for the tube, 1,02 for the others, and the
-- transport-included coefficient of the preset).
--
-- Without begin/commit: the migration runner wraps the file in a transaction, and its pgTAP test replays it inside
-- its own.

insert into public.supply_types (tenant_id, code, name)
select tenant.id, family.code, family.name
from public.tenants tenant
cross join (values
  ('tube', 'Tube'),
  ('raccord', 'Raccord'),
  ('robinetterie', 'Robinetterie'),
  ('vanne', 'Vanne'),
  ('calorifuge', 'Calorifuge'),
  ('support', 'Support'),
  ('divers', 'Divers')
) as family(code, name)
where not exists (
  select 1 from public.supply_types existing where existing.tenant_id = tenant.id
)
on conflict (tenant_id, code) do nothing;
