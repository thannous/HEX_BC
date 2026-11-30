-- #620: scope the order references held by articles, quotes, sends and material allocations.
-- The original names and delete actions keep the PostgREST relationships and existing callers.
-- The composite SET NULL actions name only the optional reference so the article keeps its company.
begin;

set local lock_timeout = '2s';
lock table public.products, public.purchase_orders, public.purchase_order_items, public.purchase_order_devis,
  public.purchase_order_sends, private.material_request_line_orders in access exclusive mode;

-- The order already has its unique tenant key from 20261130122750.
create unique index purchase_order_items_id_tenant_key on public.purchase_order_items (id, tenant_id);

alter table public.products
  add constraint products_reference_price_source_order_company_fkey
    foreign key (tenant_id, reference_price_source_order_id) references public.purchase_orders (tenant_id, id)
    on delete set null (reference_price_source_order_id) not valid,
  add constraint products_reference_price_source_item_company_fkey
    foreign key (tenant_id, reference_price_source_item_id) references public.purchase_order_items (tenant_id, id)
    on delete set null (reference_price_source_item_id) not valid;
alter table public.purchase_order_devis
  add constraint purchase_order_devis_purchase_order_company_fkey
    foreign key (tenant_id, purchase_order_id) references public.purchase_orders (tenant_id, id)
    on delete cascade not valid;
alter table public.purchase_order_sends
  add constraint purchase_order_sends_purchase_order_company_fkey
    foreign key (tenant_id, purchase_order_id) references public.purchase_orders (tenant_id, id)
    on delete cascade not valid;
alter table private.material_request_line_orders
  add constraint material_request_line_orders_purchase_order_company_fkey
    foreign key (tenant_id, purchase_order_id) references public.purchase_orders (tenant_id, id)
    on delete cascade not valid;

-- A mismatch aborts the transaction before any existing key is removed.
alter table public.products validate constraint products_reference_price_source_order_company_fkey;
alter table public.products validate constraint products_reference_price_source_item_company_fkey;
alter table public.purchase_order_devis validate constraint purchase_order_devis_purchase_order_company_fkey;
alter table public.purchase_order_sends validate constraint purchase_order_sends_purchase_order_company_fkey;
alter table private.material_request_line_orders validate constraint material_request_line_orders_purchase_order_company_fkey;

alter table public.products
  drop constraint products_reference_price_source_order_id_fkey,
  drop constraint products_reference_price_source_item_id_fkey;
alter table public.products rename constraint products_reference_price_source_order_company_fkey
  to products_reference_price_source_order_id_fkey;
alter table public.products rename constraint products_reference_price_source_item_company_fkey
  to products_reference_price_source_item_id_fkey;

alter table public.purchase_order_devis drop constraint purchase_order_devis_purchase_order_id_fkey;
alter table public.purchase_order_devis rename constraint purchase_order_devis_purchase_order_company_fkey
  to purchase_order_devis_purchase_order_id_fkey;

alter table public.purchase_order_sends drop constraint purchase_order_sends_purchase_order_id_fkey;
alter table public.purchase_order_sends rename constraint purchase_order_sends_purchase_order_company_fkey
  to purchase_order_sends_purchase_order_id_fkey;

alter table private.material_request_line_orders drop constraint material_request_line_orders_purchase_order_id_fkey;
alter table private.material_request_line_orders rename constraint material_request_line_orders_purchase_order_company_fkey
  to material_request_line_orders_purchase_order_id_fkey;

commit;
