-- Kits built from articles, lot 0: an article carries its laying values (products).
--
-- In a costing workbook, a kit line holds two entries only, the article and its quantity: the laying time per unit
-- of the article (h MO), its labour type (Type MO), its K FO and its K MO come from the article. The catalogue now
-- keeps them on the article, so that an ouvrage line linked to it copies them (the ouvrage editor, at the link: a
-- copy, not a live follow-up like the reference price) and the estimator types them once.
--
-- Four nullable columns; null says « not filled in », never a value: nothing is backfilled, nothing is invented.
--  - labor_hours_per_unit: hours per unit of the article, at the precision engine 3 stores them on an estimate line
--    (estimate_items.h_mo_per_unit, numeric(12,4)). Stored per unit, not for a quantity: an ouvrage line computes
--    its own hours from its quantity, and nothing here is rounded to an ouvrage line's three decimals.
--  - labor_role_id: the article's labour role, of the article's company. Tenant scope is enforced by a composite
--    foreign key (labor_role_id, tenant_id) to labor_roles (id, tenant_id), which gets the unique index it needs;
--    ON DELETE SET NULL names the role only, so that tenant_id is never set to null.
--  - default_k_fo, default_k_mo: the coefficients, at the precision of estimate_assembly_items.k_fo (numeric(15,6),
--    20261112093830) and k_mo (numeric(12,3)), non-negative as there.
--
-- No trigger, no function, no policy changes: the products policies already decide who writes an article, and the
-- new columns follow them. No existing row and no estimate calculation changes.
begin;

set local lock_timeout = '2s';

create unique index labor_roles_id_tenant_key on public.labor_roles (id, tenant_id);

alter table public.products
  add column labor_hours_per_unit numeric(12,4),
  add column labor_role_id uuid,
  add column default_k_fo numeric(15,6),
  add column default_k_mo numeric(12,3);

alter table public.products
  add constraint products_labor_hours_per_unit_check check (labor_hours_per_unit is null or labor_hours_per_unit >= 0),
  add constraint products_default_k_fo_check check (default_k_fo is null or default_k_fo >= 0),
  add constraint products_default_k_mo_check check (default_k_mo is null or default_k_mo >= 0),
  add constraint products_labor_role_tenant_fkey
    foreign key (labor_role_id, tenant_id) references public.labor_roles (id, tenant_id)
    on delete set null (labor_role_id);

create index products_labor_role_id_idx
  on public.products (labor_role_id)
  where labor_role_id is not null;

comment on column public.products.labor_hours_per_unit is
  'Laying time of the article, hours per unit (engine 3 precision). Null: not filled in. Copied to an ouvrage line when it is linked to the article.';
comment on column public.products.labor_role_id is
  'Labour role of the article (same company). Null: not filled in. Copied to an ouvrage line when it is linked to the article.';
comment on column public.products.default_k_fo is
  'Default K FO of the article. Null: not filled in. Copied to an ouvrage line when it is linked to the article.';
comment on column public.products.default_k_mo is
  'Default K MO of the article. Null: not filled in. Copied to an ouvrage line when it is linked to the article.';

commit;
