-- #620: a purchase order and its lines reference rows of their own company only.
--
-- Each reference of public.purchase_orders and public.purchase_order_items to a company-owned row was a single-column
-- foreign key, and the row policies of both tables check the role and the author only: a member of two companies
-- could, with a direct Data API write, point an order of company A at a supplier, a site, an affaire, an estimate, an
-- article, a price or a material request line of company B (create_purchase_order_draft and
-- replace_purchase_order_draft check the header; nothing checked a direct write). Here each of those eleven foreign
-- keys becomes a composite key (tenant_id, <reference>) to (tenant_id, id) of its table, under its own name: the
-- database refuses a row whose reference belongs to another company, whoever writes it, and refuses moving a
-- referenced row to another company.
--
-- One key per pair of tables, under the name it had: an embedding of the Data API with or without a hint
-- (estimate_projects!purchase_orders_project_id_fkey) resolves the same before and after, so the application deployed
-- before this migration and the one after it both read their orders. Each key keeps its delete action; ON DELETE SET
-- NULL names the reference only, so that tenant_id is never set to null. No row is changed: the composite keys are
-- validated before the single-column ones are dropped, and the shared database had no row pointing at another company
-- (pre-apply check in the pull request).
--
-- Locks. Every table the migration touches is locked once, first, in ACCESS EXCLUSIVE mode, in one statement: the
-- referenced tables before the two order tables, the order in which the order functions (create_purchase_order_draft,
-- create_estimate_purchase_order_drafts, create_material_request_purchase_orders) and the deletions that set a line's
-- reference to null take theirs. No lock is upgraded afterwards, so the migration cannot deadlock half-way; a
-- transaction that holds one of these tables makes it wait lock_timeout (2 s) at most, then fail (55P03, or 40P01 if
-- the deadlock detector chooses it), with nothing applied: rerun it. The tables are small (×10 the shared volumes, and
-- 500,000 estimate lines, take well under a second from the lock to the commit; measured in the pull request). Then:
--  1. the referenced tables get a unique index on (id, tenant_id) where they had none (estimate_projects has
--     estimate_projects_id_tenant_key): an index, not a constraint, which the keys reference as well;
--  2. the composite keys are added NOT VALID under a temporary name, then validated;
--  3. public.material_request_order_summary, security definer, read the supplier of an order without its company: its
--     supplier and its ordered lines are now read in the request's company only;
--  4. each single-column key is dropped and its composite key takes its name.

begin;

set local lock_timeout = '2s';

lock table public.suppliers, public.delivery_sites, public.estimate_projects, public.estimate_versions,
  public.estimate_items, public.products, public.supply_types, public.supplier_pricebook, public.material_request_lines,
  public.purchase_orders, public.purchase_order_items
  in access exclusive mode;

-- ---------------------------------------------------------------------------
-- 1. The keys referenced: (id, tenant_id), unique.
-- ---------------------------------------------------------------------------
create unique index suppliers_id_tenant_key on public.suppliers (id, tenant_id);
create unique index delivery_sites_id_tenant_key on public.delivery_sites (id, tenant_id);
create unique index estimate_versions_id_tenant_key on public.estimate_versions (id, tenant_id);
create unique index purchase_orders_id_tenant_key on public.purchase_orders (id, tenant_id);
create unique index products_id_tenant_key on public.products (id, tenant_id);
create unique index estimate_items_id_tenant_key on public.estimate_items (id, tenant_id);
create unique index supplier_pricebook_id_tenant_key on public.supplier_pricebook (id, tenant_id);
create unique index material_request_lines_id_tenant_key on public.material_request_lines (id, tenant_id);
create unique index supply_types_id_tenant_key on public.supply_types (id, tenant_id);

-- ---------------------------------------------------------------------------
-- 2a. An order's references: its supplier, its delivery site, its affaire and its estimate (temporary names).
-- ---------------------------------------------------------------------------
alter table public.purchase_orders
  add constraint purchase_orders_supplier_tenant_fkey
    foreign key (tenant_id, supplier_id) references public.suppliers (tenant_id, id)
    on delete restrict not valid,
  add constraint purchase_orders_delivery_site_tenant_fkey
    foreign key (tenant_id, delivery_site_id) references public.delivery_sites (tenant_id, id)
    on delete restrict not valid,
  add constraint purchase_orders_project_tenant_fkey
    foreign key (tenant_id, project_id) references public.estimate_projects (tenant_id, id)
    on delete restrict not valid,
  add constraint purchase_orders_source_estimate_version_tenant_fkey
    foreign key (tenant_id, source_estimate_version_id) references public.estimate_versions (tenant_id, id)
    on delete set null (source_estimate_version_id) not valid;

-- ---------------------------------------------------------------------------
-- 2b. A line's references: its order, its article, its estimate line, its supplier price, its material request line,
--    its affaire and its supply family (temporary names).
-- ---------------------------------------------------------------------------
alter table public.purchase_order_items
  add constraint purchase_order_items_purchase_order_tenant_fkey
    foreign key (tenant_id, purchase_order_id) references public.purchase_orders (tenant_id, id)
    on delete cascade not valid,
  add constraint purchase_order_items_product_tenant_fkey
    foreign key (tenant_id, product_id) references public.products (tenant_id, id)
    on delete set null (product_id) not valid,
  add constraint purchase_order_items_source_estimate_item_tenant_fkey
    foreign key (tenant_id, source_estimate_item_id) references public.estimate_items (tenant_id, id)
    on delete set null (source_estimate_item_id) not valid,
  add constraint purchase_order_items_source_selected_supplier_price_tenant_fkey
    foreign key (tenant_id, source_selected_supplier_price_id) references public.supplier_pricebook (tenant_id, id)
    on delete set null (source_selected_supplier_price_id) not valid,
  add constraint purchase_order_items_material_request_line_tenant_fkey
    foreign key (tenant_id, material_request_line_id) references public.material_request_lines (tenant_id, id)
    on delete set null (material_request_line_id) not valid,
  add constraint purchase_order_items_project_tenant_fkey
    foreign key (tenant_id, project_id) references public.estimate_projects (tenant_id, id)
    on delete restrict not valid,
  add constraint purchase_order_items_supply_type_tenant_fkey
    foreign key (tenant_id, supply_type_id) references public.supply_types (tenant_id, id)
    on delete set null (supply_type_id) not valid;

-- ---------------------------------------------------------------------------
-- 2c. Every existing row is checked (no row is changed: a row of another company fails the migration).
-- ---------------------------------------------------------------------------
alter table public.purchase_orders validate constraint purchase_orders_supplier_tenant_fkey;
alter table public.purchase_orders validate constraint purchase_orders_delivery_site_tenant_fkey;
alter table public.purchase_orders validate constraint purchase_orders_project_tenant_fkey;
alter table public.purchase_orders validate constraint purchase_orders_source_estimate_version_tenant_fkey;
alter table public.purchase_order_items validate constraint purchase_order_items_purchase_order_tenant_fkey;
alter table public.purchase_order_items validate constraint purchase_order_items_product_tenant_fkey;
alter table public.purchase_order_items validate constraint purchase_order_items_source_estimate_item_tenant_fkey;
alter table public.purchase_order_items validate constraint purchase_order_items_source_selected_supplier_price_tenant_fkey;
alter table public.purchase_order_items validate constraint purchase_order_items_material_request_line_tenant_fkey;
alter table public.purchase_order_items validate constraint purchase_order_items_project_tenant_fkey;
alter table public.purchase_order_items validate constraint purchase_order_items_supply_type_tenant_fkey;

-- ---------------------------------------------------------------------------
-- 3. The order summary of a material request reads its company's orders and suppliers only.
-- ---------------------------------------------------------------------------
-- Copied from its latest definition (20261122175145) with only the two lines marked « #620 » changed. CREATE OR
-- REPLACE keeps the signature, the owner and the grants.
create or replace function public.material_request_order_summary(p_request_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  tenant_value uuid := public.current_tenant_id();
  request_row record;
  caller uuid := (select auth.uid());
  caller_is_admin boolean;
  answer jsonb;
begin
  if (select auth.uid()) is null or tenant_value is null then
    raise exception using errcode = '42501', message = 'MATERIAL_REQUEST_ORDER_ACCESS_DENIED';
  end if;
  select request.id, request.project_id into request_row
  from public.material_requests request where request.id = p_request_id and request.tenant_id = tenant_value;
  if not found then
    raise exception using errcode = 'P0002', message = 'MATERIAL_REQUEST_ORDER_NOT_FOUND';
  end if;
  if not public.can_read_affaire_intake_project(request_row.project_id, tenant_value) then
    raise exception using errcode = '42501', message = 'MATERIAL_REQUEST_ORDER_ACCESS_DENIED';
  end if;
  -- An order is read by its author and the admins (its RLS): can_open tells the screen whether to link it.
  caller_is_admin := coalesce(public.has_tenant_role(tenant_value, array['admin'::public.tenant_role]), false);
  answer := (
    with states as (select * from private.material_request_order_lines(tenant_value, p_request_id))
    select jsonb_build_object(
      'ready_line_ids', coalesce((
        select jsonb_agg(s.line_id order by s.line_position, s.line_id) from states s where s.state = 'ready'), '[]'::jsonb),
      'not_ready', coalesce((
        select jsonb_agg(jsonb_build_object('line_id', s.line_id, 'reason', s.state) order by s.line_position, s.line_id)
        from states s where s.state in ('not_validated', 'no_supplier', 'not_priced')), '[]'::jsonb),
      -- charges: validated lines that wait for the other lines of their discounted quote; a key of its own, so that a
      -- reader of « not_ready » that knows its three reasons only is not handed a fourth, and given only when a line
      -- waits (null here, removed below): the answer is otherwise the one the version in production reads.
      'waiting_quote_line_ids', (
        select jsonb_agg(s.line_id order by s.line_position, s.line_id) from states s where s.state = 'waiting_quote'),
      'ordered', coalesce((
        select jsonb_agg(jsonb_build_object('line_id', s.line_id, 'purchase_order_id', po.id,
          'purchase_order_reference', po.reference, 'status', po.status,
          'can_open', caller_is_admin or po.user_id = caller) order by s.line_position, s.line_id)
        -- #620: an order of the request's company only.
        from states s join public.purchase_orders po on po.id = s.purchase_order_id and po.tenant_id = tenant_value
        where s.state = 'ordered'), '[]'::jsonb),
      'orders', coalesce((
        select jsonb_agg(jsonb_build_object('id', o.id, 'reference', o.reference, 'supplier_name', o.supplier_name,
          'status', o.status, 'total_ht_cents', o.total_ht_cents, 'line_count', o.line_count,
          'can_open', caller_is_admin or o.user_id = caller)
          order by o.created_at, o.order_number)
        from (
          select po.id, po.reference, coalesce(supplier.name, '') as supplier_name, po.status, po.total_ht_cents,
            po.created_at, po.order_number, po.user_id, count(*)::integer as line_count
          from public.purchase_order_items oi
          join public.material_request_lines line on line.id = oi.material_request_line_id
          join public.purchase_orders po on po.id = oi.purchase_order_id and po.tenant_id = tenant_value
          -- #620: the order's company's supplier only; another company's name is never read here.
          left join public.suppliers supplier on supplier.id = po.supplier_id and supplier.tenant_id = po.tenant_id
          where line.request_id = p_request_id and line.tenant_id = tenant_value and oi.tenant_id = tenant_value
          group by po.id, supplier.name
        ) o), '[]'::jsonb),
      -- The caller may create orders here: a writer of the request who may buy.
      'can_create', public.can_access_affaire_intake_project(request_row.project_id, tenant_value)
        and public.has_tenant_role(tenant_value, array['admin'::public.tenant_role, 'engineer'::public.tenant_role])
    )
  );
  -- charges: the key of the waiting lines only when one waits.
  if answer->'waiting_quote_line_ids' = 'null'::jsonb then
    answer := answer - 'waiting_quote_line_ids';
  end if;
  return answer;
end;
$$;

comment on function public.material_request_order_summary(uuid) is
  'TI-691: where each line of a material request stands for ordering (ready; not ready and why; waiting for the other lines of its discounted quote, waiting_quote_line_ids; ordered, in which order), the orders holding its lines (canceled included: reference, supplier, status, total HT, lines of the request, and whether the caller may open it: its author or an admin, can_open, also on each ordered line) and whether the caller may create orders (can_create). For the readers of the request (owner of the affaire, admin, director): MATERIAL_REQUEST_ORDER_NOT_FOUND, _ACCESS_DENIED. Security definer: an order is otherwise visible to its author and the admins only.';

-- ---------------------------------------------------------------------------
-- 4. One key per reference, under its name: the single-column keys go, the composite keys take their names.
-- ---------------------------------------------------------------------------
alter table public.purchase_orders
  drop constraint purchase_orders_supplier_id_fkey,
  drop constraint purchase_orders_delivery_site_id_fkey,
  drop constraint purchase_orders_project_id_fkey,
  drop constraint purchase_orders_source_estimate_version_id_fkey;
alter table public.purchase_order_items
  drop constraint purchase_order_items_purchase_order_id_fkey,
  drop constraint purchase_order_items_product_id_fkey,
  drop constraint purchase_order_items_source_estimate_item_id_fkey,
  drop constraint purchase_order_items_source_selected_supplier_price_id_fkey,
  drop constraint purchase_order_items_material_request_line_id_fkey,
  drop constraint purchase_order_items_project_id_fkey,
  drop constraint purchase_order_items_supply_type_id_fkey;
alter table public.purchase_orders rename constraint purchase_orders_supplier_tenant_fkey to purchase_orders_supplier_id_fkey;
alter table public.purchase_orders rename constraint purchase_orders_delivery_site_tenant_fkey to purchase_orders_delivery_site_id_fkey;
alter table public.purchase_orders rename constraint purchase_orders_project_tenant_fkey to purchase_orders_project_id_fkey;
alter table public.purchase_orders rename constraint purchase_orders_source_estimate_version_tenant_fkey to purchase_orders_source_estimate_version_id_fkey;
alter table public.purchase_order_items rename constraint purchase_order_items_purchase_order_tenant_fkey to purchase_order_items_purchase_order_id_fkey;
alter table public.purchase_order_items rename constraint purchase_order_items_product_tenant_fkey to purchase_order_items_product_id_fkey;
alter table public.purchase_order_items rename constraint purchase_order_items_source_estimate_item_tenant_fkey to purchase_order_items_source_estimate_item_id_fkey;
alter table public.purchase_order_items rename constraint purchase_order_items_source_selected_supplier_price_tenant_fkey to purchase_order_items_source_selected_supplier_price_id_fkey;
alter table public.purchase_order_items rename constraint purchase_order_items_material_request_line_tenant_fkey to purchase_order_items_material_request_line_id_fkey;
alter table public.purchase_order_items rename constraint purchase_order_items_project_tenant_fkey to purchase_order_items_project_id_fkey;
alter table public.purchase_order_items rename constraint purchase_order_items_supply_type_tenant_fkey to purchase_order_items_supply_type_id_fkey;

commit;
