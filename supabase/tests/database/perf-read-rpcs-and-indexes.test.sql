-- Behavioral, cross-tenant isolation, and query-plan tests for
-- 20261201103600_perf_read_rpcs_and_indexes.sql:
--  1. public.get_affaires_counters single-pass aggregation & tenant/owner isolation.
--  2. public.catalogue_products_page fast-path pagination, price-path filtering/sorting,
--     active-tenant scoping, and cross-tenant isolation; the reference price filter and the suppliers count of
--     20261209212400_catalogue_reference_price_filter.sql stay on the fast path.
--  3. Ordered composite index usage on public.estimate_items without an explicit Sort.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.perf_id(n integer) returns uuid language sql immutable as $$
  select ('7f410000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Users: 1 = engineer (Tenant A active + non-default member of Tenant B),
--        2 = admin (Tenant A), 3 = other engineer (Tenant A), 4 = admin (Tenant B).
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
select
  '00000000-0000-0000-0000-000000000000',
  pg_temp.perf_id(n),
  'authenticated',
  'authenticated',
  'perf-read-rpc-' || n || '@example.test',
  crypt('test-password', gen_salt('bf')),
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb,
  now(),
  now(),
  '', '', '', ''
from generate_series(1, 4) as n;

delete from public.tenant_memberships
where user_id in (
  pg_temp.perf_id(1),
  pg_temp.perf_id(2),
  pg_temp.perf_id(3),
  pg_temp.perf_id(4)
);

insert into public.tenants (id, name, slug)
values
  (pg_temp.perf_id(10), 'Perf Fictional Tenant A', 'perf-read-rpc-tenant-a'),
  (pg_temp.perf_id(11), 'Perf Fictional Tenant B', 'perf-read-rpc-tenant-b');

insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
values
  (pg_temp.perf_id(10), pg_temp.perf_id(1), 'engineer', true),
  (pg_temp.perf_id(11), pg_temp.perf_id(1), 'engineer', false),
  (pg_temp.perf_id(10), pg_temp.perf_id(2), 'admin', true),
  (pg_temp.perf_id(10), pg_temp.perf_id(3), 'engineer', true),
  (pg_temp.perf_id(11), pg_temp.perf_id(4), 'admin', true);

-- ============================================================================
-- 1. get_affaires_counters fixture & assertions
-- ============================================================================

insert into public.estimate_projects (id, tenant_id, user_id, name, client_name, is_archived)
values
  (pg_temp.perf_id(101), pg_temp.perf_id(10), pg_temp.perf_id(1), 'Chantier Alpha', 'Client Horizon', false),
  (pg_temp.perf_id(102), pg_temp.perf_id(10), pg_temp.perf_id(1), 'Chantier Beta', 'Client Nord', false),
  (pg_temp.perf_id(103), pg_temp.perf_id(10), pg_temp.perf_id(1), 'Chantier Gamma', 'Client Sud', false),
  (pg_temp.perf_id(104), pg_temp.perf_id(10), pg_temp.perf_id(1), 'Chantier Archive', 'Client Horizon', true),
  (pg_temp.perf_id(105), pg_temp.perf_id(10), pg_temp.perf_id(1), 'Chantier Delta', 'Client Ouest', false),
  (pg_temp.perf_id(106), pg_temp.perf_id(10), pg_temp.perf_id(3), 'Chantier Autre Ing', 'Client Horizon', false),
  (pg_temp.perf_id(107), pg_temp.perf_id(11), pg_temp.perf_id(4), 'Chantier Tenant B', 'Client Horizon', false);

-- Project 101 has 3 versions; latest (v3) is 'accepted' (must not double count older versions).
-- Project 102 has no version (counts as 'draft').
-- Project 103 has latest 'sending'.
-- Project 104 is archived (must be excluded).
-- Project 105 has active project with latest version status 'archived'.
-- Project 106 belongs to engineer 3 in Tenant A with latest 'sent'.
-- Project 107 belongs to Tenant B with latest 'accepted'.
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version)
values
  (pg_temp.perf_id(201), pg_temp.perf_id(10), pg_temp.perf_id(101), 1, 'draft', 1),
  (pg_temp.perf_id(202), pg_temp.perf_id(10), pg_temp.perf_id(101), 2, 'sent', 1),
  (pg_temp.perf_id(203), pg_temp.perf_id(10), pg_temp.perf_id(101), 3, 'accepted', 1),
  (pg_temp.perf_id(204), pg_temp.perf_id(10), pg_temp.perf_id(103), 1, 'sending', 1),
  (pg_temp.perf_id(205), pg_temp.perf_id(10), pg_temp.perf_id(104), 1, 'accepted', 1),
  (pg_temp.perf_id(206), pg_temp.perf_id(10), pg_temp.perf_id(105), 1, 'archived', 1),
  (pg_temp.perf_id(207), pg_temp.perf_id(10), pg_temp.perf_id(106), 1, 'sent', 1),
  (pg_temp.perf_id(208), pg_temp.perf_id(11), pg_temp.perf_id(107), 1, 'accepted', 1);

insert into public.user_favorite_projects (tenant_id, user_id, project_id)
values
  (pg_temp.perf_id(10), pg_temp.perf_id(1), pg_temp.perf_id(101)),
  (pg_temp.perf_id(10), pg_temp.perf_id(1), pg_temp.perf_id(103));

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.perf_id(1)::text, true);
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', pg_temp.perf_id(1), 'role', 'authenticated')::text,
  true
);

select results_eq(
  $$select total_count, filtered_count, draft_count, sending_count, sent_count, accepted_count, archived_count
    from public.get_affaires_counters(pg_temp.perf_id(10), pg_temp.perf_id(1), null, null, false)$$,
  $$values (4, 4, 1, 1, 0, 1, 1)$$,
  'engineer sees exact single-pass counters across latest versions, versionless drafts, and archived-version projects'
);

select results_eq(
  $$select total_count, filtered_count, draft_count, sending_count, sent_count, accepted_count, archived_count
    from public.get_affaires_counters(pg_temp.perf_id(10), pg_temp.perf_id(1), null, null, true)$$,
  $$values (4, 2, 0, 1, 0, 1, 0)$$,
  'favorites filter keeps total_count across all scoped projects while narrowing filtered and status buckets'
);

select results_eq(
  $$select total_count, filtered_count, draft_count, sending_count, sent_count, accepted_count, archived_count
    from public.get_affaires_counters(
      pg_temp.perf_id(10),
      pg_temp.perf_id(1),
      'horizon',
      array['draft'::public.estimate_status],
      false
    )$$,
  $$values (4, 0, 0, 0, 0, 1, 0)$$,
  'search matches client_name into status buckets while p_statuses narrows only filtered_count'
);

select throws_ok(
  $$select * from public.get_affaires_counters(pg_temp.perf_id(11), pg_temp.perf_id(1), null, null, false)$$,
  'AFFAIRES_TENANT_MISMATCH',
  'engineer cannot query counters for a non-active tenant'
);

select throws_ok(
  $$select * from public.get_affaires_counters(pg_temp.perf_id(10), pg_temp.perf_id(3), null, null, false)$$,
  'AFFAIRES_OWNER_SCOPE_INVALID',
  'non-admin cannot query counters scoped to another owner'
);

-- Switch to Tenant A admin: sees all 5 active projects in Tenant A, none from Tenant B.
select set_config('request.jwt.claim.sub', pg_temp.perf_id(2)::text, true);
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', pg_temp.perf_id(2), 'role', 'authenticated')::text,
  true
);

select results_eq(
  $$select total_count, filtered_count, draft_count, sending_count, sent_count, accepted_count, archived_count
    from public.get_affaires_counters(pg_temp.perf_id(10), null, null, null, false)$$,
  $$values (5, 5, 1, 1, 1, 1, 1)$$,
  'tenant admin sees all 5 active tenant projects and zero cross-tenant projects'
);

-- Switch to Tenant B admin: isolated to Tenant B only.
select set_config('request.jwt.claim.sub', pg_temp.perf_id(4)::text, true);
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', pg_temp.perf_id(4), 'role', 'authenticated')::text,
  true
);

select results_eq(
  $$select total_count, filtered_count, draft_count, sending_count, sent_count, accepted_count, archived_count
    from public.get_affaires_counters(pg_temp.perf_id(11), null, null, null, false)$$,
  $$values (1, 1, 0, 0, 0, 1, 0)$$,
  'tenant B admin sees only tenant B projects'
);

-- ============================================================================
-- 2. catalogue_products_page fast-path, price-path & tenant-isolation tests
-- ============================================================================
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

insert into public.supply_types (id, tenant_id, code, name)
values
  (pg_temp.perf_id(301), pg_temp.perf_id(10), 'perf_tube', 'Tuberie Perf'),
  (pg_temp.perf_id(302), pg_temp.perf_id(10), 'perf_vanne', 'Robinetterie Perf'),
  (pg_temp.perf_id(303), pg_temp.perf_id(11), 'perf_tube', 'Tuberie Perf');

insert into public.suppliers (id, tenant_id, name, is_active)
values
  (pg_temp.perf_id(311), pg_temp.perf_id(10), 'Fournisseur A1', true),
  (pg_temp.perf_id(312), pg_temp.perf_id(10), 'Fournisseur A2', true),
  (pg_temp.perf_id(313), pg_temp.perf_id(11), 'Fournisseur B1', true);

insert into public.products (
  id, tenant_id, reference, designation, unit_price_cents, is_active,
  material, unit, supply_type_id, catalogue_status
)
values
  (pg_temp.perf_id(401), pg_temp.perf_id(10), 'PRF-01', 'PRF Alpha tube', 1000, true, 'Acier', 'ml', pg_temp.perf_id(301), 'validated'),
  (pg_temp.perf_id(402), pg_temp.perf_id(10), 'PRF-02', 'PRF Bravo vanne', 2000, true, 'Inox', 'u', pg_temp.perf_id(302), 'validated'),
  (pg_temp.perf_id(403), pg_temp.perf_id(10), 'PRF-03', 'PRF Charlie joint', 500, true, 'EPDM', 'u', pg_temp.perf_id(302), 'validated'),
  (pg_temp.perf_id(404), pg_temp.perf_id(10), 'PRF-04', 'PRF Delta archive', 900, false, 'Acier', 'u', pg_temp.perf_id(301), 'validated'),
  (pg_temp.perf_id(405), pg_temp.perf_id(11), 'PRF-B1', 'PRF Alpha tenant B', 100, true, 'Acier', 'ml', pg_temp.perf_id(303), 'validated');

insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku, is_active)
values
  (pg_temp.perf_id(421), pg_temp.perf_id(10), pg_temp.perf_id(311), pg_temp.perf_id(401), 'SKU-A1', true),
  (pg_temp.perf_id(422), pg_temp.perf_id(10), pg_temp.perf_id(312), pg_temp.perf_id(401), 'SKU-A2', true),
  (pg_temp.perf_id(423), pg_temp.perf_id(10), pg_temp.perf_id(311), pg_temp.perf_id(402), 'SKU-B1', true),
  (pg_temp.perf_id(424), pg_temp.perf_id(11), pg_temp.perf_id(313), pg_temp.perf_id(405), 'SKU-TB', true);

-- PRF-01: 2 active offers (bar of 3 ml at 2700 -> 900/ml beats 1500/ml), fresh.
-- PRF-02: 1 active offer at 2500, stale (> 90 days old).
-- PRF-03: no offer -> price_status 'none'.
-- PRF-B1: Tenant B product with cheap 100c offer (must never leak to user 1 even though user 1 is non-default member of Tenant B).
insert into public.supplier_pricebook (
  id, tenant_id, supplier_catalog_item_id, supplier_id, product_id, supplier_sku,
  unit, min_quantity, unit_price_cents, currency, valid_from, valid_to, is_active,
  updated_at, estimate_unit_code, estimate_units_per_purchase_unit, purchase_rounding
)
values
  (pg_temp.perf_id(431), pg_temp.perf_id(10), pg_temp.perf_id(421), pg_temp.perf_id(311), pg_temp.perf_id(401), 'SKU-A1',
   'ml', 1, 1500, 'EUR', current_date - 5, current_date + 30, true, now() - interval '2 days', null, null, null),
  (pg_temp.perf_id(432), pg_temp.perf_id(10), pg_temp.perf_id(422), pg_temp.perf_id(312), pg_temp.perf_id(401), 'SKU-A2',
   'barre', 1, 2700, 'EUR', current_date - 5, current_date + 30, true, now() - interval '1 day', 'ml', 3, 'ceil'),
  (pg_temp.perf_id(433), pg_temp.perf_id(10), pg_temp.perf_id(423), pg_temp.perf_id(311), pg_temp.perf_id(402), 'SKU-B1',
   'u', 1, 2500, 'EUR', current_date - 120, current_date + 30, true, now() - interval '100 days', null, null, null),
  (pg_temp.perf_id(434), pg_temp.perf_id(11), pg_temp.perf_id(424), pg_temp.perf_id(313), pg_temp.perf_id(405), 'SKU-TB',
   'ml', 1, 100, 'EUR', current_date - 1, current_date + 30, true, now(), null, null, null);

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.perf_id(1)::text, true);
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', pg_temp.perf_id(1), 'role', 'authenticated')::text,
  true
);

-- Fast path: designation asc, active only, page 1 of size 2; never leaks Tenant B.
select results_eq(
  $$select reference, best_supplier_price_cents, supplier_price_count::integer, price_status, total_count::integer
    from public.catalogue_products_page(
      p_q => 'PRF',
      p_statuses => array['active'],
      p_sort => 'designation',
      p_dir => 'asc',
      p_page => 1,
      p_size => 2
    )$$,
  $$values
    ('PRF-01'::text, 900, 2, 'fresh'::text, 3),
    ('PRF-02'::text, 2500, 1, 'stale'::text, 3)$$,
  'fast-path pagination returns exact active-tenant page, converted best price, offer count, status and total_count without Tenant B leakage'
);

-- Fast path page 2: returns the 3rd active product ('none').
select results_eq(
  $$select reference, best_supplier_price_cents, price_status, total_count::integer
    from public.catalogue_products_page(
      p_q => 'PRF',
      p_statuses => array['active'],
      p_sort => 'designation',
      p_dir => 'asc',
      p_page => 2,
      p_size => 2
    )$$,
  $$values ('PRF-03'::text, null::integer, 'none'::text, 3)$$,
  'fast-path page 2 returns remaining active product cleanly'
);

-- Fast path: the reference price filter and the count of linked suppliers (20261209212400).
select results_eq(
  $$select reference, supplier_count::integer, total_count::integer
    from public.catalogue_products_page(
      p_q => 'PRF',
      p_statuses => array['active'],
      p_reference_price_states => array['set'],
      p_sort => 'designation',
      p_dir => 'asc'
    )$$,
  $$values ('PRF-01'::text, 2, 3), ('PRF-02'::text, 1, 3), ('PRF-03'::text, 0, 3)$$,
  'fast path filters on the reference price and counts each article''s linked suppliers of the active tenant'
);
select is(
  (select count(*)::integer from public.catalogue_products_page(p_q => 'PRF', p_reference_price_states => array['missing'])),
  0,
  'every PRF article of the active tenant has a reference price: none listed as missing'
);

-- Fast path family filter + family-name search.
select results_eq(
  $$select reference, supply_type_name
    from public.catalogue_products_page(
      p_q => 'robinetterie perf',
      p_supply_type_ids => array[pg_temp.perf_id(302)]
    )$$,
  $$values
    ('PRF-02'::text, 'Robinetterie Perf'::text),
    ('PRF-03'::text, 'Robinetterie Perf'::text)$$,
  'family filter and supply_type_name search combine accurately in the fast path'
);

-- Price-dependent path: filter by price_status = fresh.
select results_eq(
  $$select reference, best_supplier_price_cents, price_status, total_count::integer
    from public.catalogue_products_page(
      p_q => 'PRF',
      p_statuses => array['active'],
      p_price_statuses => array['fresh']
    )$$,
  $$values ('PRF-01'::text, 900, 'fresh'::text, 1)$$,
  'price_status filter evaluates after product filters and returns exact total_count'
);

-- Price-dependent path: sort by best_supplier_price_cents asc (nulls last).
select results_eq(
  $$select reference, best_supplier_price_cents
    from public.catalogue_products_page(
      p_q => 'PRF',
      p_statuses => array['active'],
      p_sort => 'best_supplier_price_cents',
      p_dir => 'asc'
    )$$,
  $$values
    ('PRF-01'::text, 900),
    ('PRF-02'::text, 2500),
    ('PRF-03'::text, null::integer)$$,
  'sorting by best_supplier_price_cents ranks cheapest eligible offers first and nulls last'
);

-- Tenant B user sees only Tenant B product.
select set_config('request.jwt.claim.sub', pg_temp.perf_id(4)::text, true);
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', pg_temp.perf_id(4), 'role', 'authenticated')::text,
  true
);

select results_eq(
  $$select reference, best_supplier_price_cents, total_count::integer
    from public.catalogue_products_page(p_q => 'PRF')$$,
  $$values ('PRF-B1'::text, 100, 1)$$,
  'tenant B user sees only tenant B products and offers'
);

-- Suspended tenant returns 0 rows.
reset role;
update public.tenants set is_active = false where id = pg_temp.perf_id(11);
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.perf_id(4)::text, true);
select set_config(
  'request.jwt.claims',
  jsonb_build_object('sub', pg_temp.perf_id(4), 'role', 'authenticated')::text,
  true
);

select is(
  public.current_tenant_id(),
  null::uuid,
  'suspended tenant yields null current_tenant_id when no fallback membership exists'
);

select is(
  (select count(*)::integer from public.catalogue_products_page(p_q => 'PRF')),
  0,
  'suspended tenant receives zero catalogue rows'
);

reset role;
update public.tenants set is_active = true where id = pg_temp.perf_id(11);

-- ============================================================================
-- 3. estimate_items composite index behavior via EXPLAIN (ANALYZE, FORMAT JSON)
-- ============================================================================
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, max_section_depth)
values
  (pg_temp.perf_id(501), pg_temp.perf_id(10), pg_temp.perf_id(102), 1, 'draft', 1, 2),
  (pg_temp.perf_id(502), pg_temp.perf_id(11), pg_temp.perf_id(107), 2, 'draft', 1, 2);

insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title)
values
  (pg_temp.perf_id(600), pg_temp.perf_id(10), pg_temp.perf_id(501), null, 'section', 1, 'Lot Perf A'),
  (pg_temp.perf_id(601), pg_temp.perf_id(11), pg_temp.perf_id(502), null, 'section', 1, 'Lot Perf B');

-- 200 lines in version 501 (Tenant A) and 2,000 lines in version 502 (Tenant B)
-- so tenant + version + item_type predicates are selective for the planner.
insert into public.estimate_items (
  id, tenant_id, version_id, parent_id, item_type, line_nature, position, title,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
)
select
  pg_temp.perf_id(1000 + n),
  pg_temp.perf_id(10),
  pg_temp.perf_id(501),
  pg_temp.perf_id(600),
  'line',
  'supply_only',
  n,
  'Ligne Perf A ' || n,
  1, 100, 2000, 1, 0, 1,
  100, 100, 20, 120
from generate_series(1, 200) as n;

insert into public.estimate_items (
  id, tenant_id, version_id, parent_id, item_type, line_nature, position, title,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
)
select
  pg_temp.perf_id(5000 + n),
  pg_temp.perf_id(11),
  pg_temp.perf_id(502),
  pg_temp.perf_id(601),
  'line',
  'supply_only',
  n,
  'Ligne Perf B ' || n,
  1, 100, 2000, 1, 0, 1,
  100, 100, 20, 120
from generate_series(1, 2000) as n;

analyze public.estimate_items;

create function pg_temp.perf_explain(query text)
returns jsonb language plpgsql as $$
declare
  explained jsonb;
begin
  execute 'explain (analyze, format json) ' || query into explained;
  return explained -> 0;
end;
$$;

create function pg_temp.plan_uses_index(plan jsonb, target_index text)
returns boolean language sql as $$
  with recursive nodes(node) as (
    select plan -> 'Plan'
    union all
    select child from nodes cross join lateral jsonb_array_elements(nodes.node -> 'Plans') as children(child)
  )
  select exists (
    select 1 from nodes where node ->> 'Index Name' = target_index
  )
$$;

create function pg_temp.plan_has_sort(plan jsonb)
returns boolean language sql as $$
  with recursive nodes(node) as (
    select plan -> 'Plan'
    union all
    select child from nodes cross join lateral jsonb_array_elements(nodes.node -> 'Plans') as children(child)
  )
  select exists (
    select 1 from nodes where node ->> 'Node Type' = 'Sort'
  )
$$;

-- Verify ordered estimate_items slice on the 2,001-item version uses the composite index without a Sort node.
-- (On the 201-item version, Postgres's column-independence estimate for tenant_id+version_id falls below LIMIT 50,
--  whereas a realistic large version exceeds LIMIT 50 and benefits directly from an ordered index scan.)
select ok(
  (
    with explained as (
      select pg_temp.perf_explain(format(
        'select id, position, title from public.estimate_items where tenant_id = %L and version_id = %L order by position asc, id asc limit 50',
        pg_temp.perf_id(11), pg_temp.perf_id(502)
      )) as plan
    )
    select pg_temp.plan_uses_index(plan, 'estimate_items_tenant_version_position_id_idx')
      and not pg_temp.plan_has_sort(plan)
    from explained
  ),
  'ordered estimate_items query on large version uses estimate_items_tenant_version_position_id_idx without a Sort node'
);

-- Verify item_type filter returns exact counts and uses the composite item_type index.
select results_eq(
  $$select
      count(*) filter (where item_type = 'line')::integer,
      count(*) filter (where item_type = 'section')::integer
    from public.estimate_items
    where tenant_id = pg_temp.perf_id(10)
      and version_id = pg_temp.perf_id(501)$$,
  $$values (200, 1)$$,
  'composite version scope returns exact 200 lines and 1 section for version 501'
);

select ok(
  pg_temp.plan_uses_index(
    pg_temp.perf_explain(format(
      'select count(*) from public.estimate_items where tenant_id = %L and version_id = %L and item_type = ''section''',
      pg_temp.perf_id(10), pg_temp.perf_id(501)
    )),
    'estimate_items_tenant_version_item_type_idx'
  ),
  'selective item_type query uses estimate_items_tenant_version_item_type_idx'
);

select * from finish();
rollback;
