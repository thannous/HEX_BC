-- Kits built from articles, lot A: an ouvrage line of the library may name the article (products) it is made of.
--
-- A linked line is priced at its article's current reference price (products.unit_price_cents; an article without a
-- reference price, unit_price_cents = 0 and no validation, prices it at 0 and the screens flag it). A free line
-- (product_id null) keeps its manual cost. Inserting an ouvrage into an estimate still copies the costs (snapshot,
-- 20260722132425); the estimate line now also carries the article.
--
-- Mechanism: the line's stored unit_cost_ht_cents is kept equal to its article's reference price, so every reader
-- that already uses it (refresh_estimate_assembly_rollup and the stored ds_cents, estimate_assemblies_page, the
-- library and the editor, materialize_estimate_assembly_tree, the takeoff apply) stays truthful without a join:
-- 1. a BEFORE trigger on estimate_assembly_items sets the cost of a linked line from its article, whatever the
--    writer sent, and refuses an article of another company;
-- 2. an AFTER trigger on products re-prices the linked lines when a reference price changes (validation,
--    withdrawal, import), and their ouvrages' ds_cents follow through the existing rollup triggers.
-- Tenant scope is enforced twice in the database: a composite foreign key (product_id, tenant_id) to
-- products (id, tenant_id), and the BEFORE trigger. ON DELETE RESTRICT: articles are archived, not deleted; the two
-- catalogue undos already keep an article a row still references (foreign_key_violation / restrict_violation).
--
-- replace_estimate_assembly_contents extends 20260722132425 with product_id and restricts replacement to the
-- active company. materialize_estimate_assembly_tree has been patched in place since 20261017225906 (20261112093830,
-- 20261112234606); it is patched the same way here, against anchors that must match.
begin;

alter table public.estimate_assembly_items add column product_id uuid;

comment on column public.estimate_assembly_items.product_id is
  'Article the line is made of (same company). A linked line is priced at the article''s current reference price; null: free line, manual cost.';

alter table public.estimate_assembly_items
  add constraint estimate_assembly_items_product_tenant_fkey
  foreign key (product_id, tenant_id) references public.products (id, tenant_id) on delete restrict;

-- A labour line carries an hourly rate in unit_cost_ht_cents, never an article price.
alter table public.estimate_assembly_items
  add constraint estimate_assembly_items_product_not_labor_check
  check (product_id is null or cost_type <> 'labor');

create index estimate_assembly_items_product_id_idx
  on public.estimate_assembly_items (product_id)
  where product_id is not null;

create function private.price_estimate_assembly_item_from_product()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  reference_price integer;
begin
  if new.product_id is null then
    return new;
  end if;

  -- FOR SHARE waits for a reference price change in progress and then reads its committed value: a line written
  -- meanwhile cannot keep the price that change replaced (the products trigger below would not have seen it).
  select product.unit_price_cents
    into reference_price
  from public.products product
  where product.id = new.product_id
    and product.tenant_id = new.tenant_id
  for share;

  if not found then
    raise exception using errcode = '23514', message = 'ESTIMATE_ASSEMBLY_ITEM_PRODUCT_TENANT_MISMATCH';
  end if;

  new.unit_cost_ht_cents := reference_price;
  return new;
end;
$$;

revoke all on function private.price_estimate_assembly_item_from_product() from public, anon, authenticated;

-- After set_estimate_assembly_items_tenant_id (triggers of one timing fire by name): the line's company is settled.
create trigger zz_price_estimate_assembly_item_from_product
  before insert or update on public.estimate_assembly_items
  for each row execute function private.price_estimate_assembly_item_from_product();

-- Definer: whoever changes a reference price (an RPC, an import, the service) re-prices every linked line of the
-- article's company, whatever their own write rights on the ouvrage library.
create function private.sync_estimate_assembly_items_reference_price()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.estimate_assembly_items item
  set unit_cost_ht_cents = new.unit_price_cents
  where item.product_id = new.id
    and item.tenant_id = new.tenant_id
    and item.unit_cost_ht_cents is distinct from new.unit_price_cents;
  return null;
end;
$$;

revoke all on function private.sync_estimate_assembly_items_reference_price() from public, anon, authenticated;

create trigger sync_estimate_assembly_items_reference_price
  after update of unit_price_cents on public.products
  for each row
  when (old.unit_price_cents is distinct from new.unit_price_cents)
  execute function private.sync_estimate_assembly_items_reference_price();

create or replace function public.replace_estimate_assembly_contents(
  p_assembly_id uuid,
  p_items jsonb,
  p_members jsonb
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  target_assembly public.estimate_assemblies%rowtype;
  normalized_items jsonb := coalesce(p_items, '[]'::jsonb);
  normalized_members jsonb := coalesce(p_members, '[]'::jsonb);
  inserted_count integer := 0;
begin
  if jsonb_typeof(normalized_items) <> 'array'
    or jsonb_typeof(normalized_members) <> 'array'
  then
    raise exception 'Assembly contents must be JSON arrays';
  end if;

  if jsonb_array_length(normalized_items) + jsonb_array_length(normalized_members) = 0 then
    raise exception 'Estimate assembly must contain at least one item or member';
  end if;

  if jsonb_array_length(normalized_items) > 50
    or jsonb_array_length(normalized_members) > 20
  then
    raise exception 'Estimate assembly content limit exceeded';
  end if;

  if exists (
    select position
    from (
      select item.position
      from jsonb_to_recordset(normalized_items) as item(position integer)
      union all
      select member.position
      from jsonb_to_recordset(normalized_members) as member(position integer)
    ) contents
    group by position
    having count(*) > 1
  ) then
    raise exception 'Estimate assembly content positions must be unique';
  end if;

  select assembly.*
    into target_assembly
  from public.estimate_assemblies assembly
  where assembly.id = p_assembly_id
    and assembly.tenant_id = (select public.current_tenant_id())
    and (select public.is_tenant_member(assembly.tenant_id));

  if not found then
    raise exception 'Estimate assembly not found or access denied';
  end if;

  delete from public.estimate_assembly_items
  where assembly_id = target_assembly.id
    and tenant_id = target_assembly.tenant_id;

  delete from public.estimate_assembly_members
  where parent_assembly_id = target_assembly.id
    and tenant_id = target_assembly.tenant_id;

  -- product_id: the line's article, checked and priced by zz_price_estimate_assembly_item_from_product.
  insert into public.estimate_assembly_items (
    tenant_id, assembly_id, title, unit, k_fo, k_mo, labor_role_id,
    supply_type_id, default_quantity, h_mo, position, cost_type,
    unit_cost_ht_cents, loss_coeff_bp, yield_value, yield_unit,
    source_metadata, product_id
  )
  select
    target_assembly.tenant_id,
    target_assembly.id,
    item.title,
    nullif(btrim(coalesce(item.unit, '')), ''),
    coalesce(item.k_fo, 1),
    coalesce(item.k_mo, 1),
    item.labor_role_id,
    item.supply_type_id,
    item.default_quantity,
    coalesce(item.h_mo, 0),
    item.position,
    coalesce(item.cost_type, 'material'),
    coalesce(item.unit_cost_ht_cents, 0),
    coalesce(item.loss_coeff_bp, 0),
    item.yield_value,
    nullif(btrim(coalesce(item.yield_unit, '')), ''),
    coalesce(item.source_metadata, '{}'::jsonb),
    item.product_id
  from jsonb_to_recordset(normalized_items) as item(
    title text, unit text, k_fo numeric, k_mo numeric, labor_role_id uuid,
    supply_type_id uuid, default_quantity numeric, h_mo numeric,
    position integer, cost_type text, unit_cost_ht_cents integer,
    loss_coeff_bp integer, yield_value numeric, yield_unit text,
    source_metadata jsonb, product_id uuid
  );

  get diagnostics inserted_count = row_count;

  insert into public.estimate_assembly_members (
    tenant_id, parent_assembly_id, child_assembly_id, quantity, position
  )
  select
    target_assembly.tenant_id,
    target_assembly.id,
    member.child_assembly_id,
    coalesce(member.quantity, 1),
    member.position
  from jsonb_to_recordset(normalized_members) as member(
    child_assembly_id uuid,
    quantity numeric,
    position integer
  );

  inserted_count := inserted_count + jsonb_array_length(normalized_members);
  perform public.refresh_estimate_assembly_rollup(target_assembly.id);
  return inserted_count;
end;
$$;

-- The estimate line carries the library line's article: its cost stays the copied snapshot, and an engine 3 line
-- records it as a reference price origin (private.derive_estimate_item_fo_provision), like a line priced from the
-- catalogue in the estimate.
do $carry_article$
declare
  definition text;
  previous text;
begin
  select pg_get_functiondef('public.materialize_estimate_assembly_tree(uuid,uuid,uuid,integer,numeric,integer)'::regprocedure)
    into definition;
  previous := definition;
  definition := replace(definition,
    E'        line_total_ttc_cents, source_provider, source_metadata, h_mo_per_unit\n      )',
    E'        line_total_ttc_cents, source_provider, source_metadata, h_mo_per_unit, product_id\n      )');
  definition := replace(definition,
    E'        hours_per_unit\n      )',
    E'        hours_per_unit,\n        assembly_item.product_id\n      )');
  if definition = previous or position('assembly_item.product_id' in definition) = 0
    or position('h_mo_per_unit, product_id' in definition) = 0
  then
    raise exception 'KIT_ARTICLE_LINK_MATERIALIZE_ANCHOR';
  end if;
  execute definition;
end;
$carry_article$;

commit;
