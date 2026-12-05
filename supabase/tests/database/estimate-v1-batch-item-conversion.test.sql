-- Engine 1 line <-> section conversion inside public.commit_estimate_batch (migration
-- 20261205101937_estimate_v1_batch_item_conversion): the item, the projected lines and the footer are written in one
-- transaction, a refused batch writes nothing, and a converted section meets estimate_items_item_type_payload_check
-- (h_mo_majoration back to 1, never null).
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('73000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token,
  email_change, email_change_token_new, recovery_token
)
values ('00000000-0000-0000-0000-000000000000', pg_temp.fx(1), 'authenticated', 'authenticated',
  'conversion-owner@example.test', 'unused', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(),
  '', '', '', '');

select set_config('test.tenant_id', tenant_id::text, true)
from public.tenant_memberships where user_id = pg_temp.fx(1) and is_default;
delete from public.margin_tiers where tenant_id = current_setting('test.tenant_id')::uuid;

insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.fx(10), current_setting('test.tenant_id')::uuid, pg_temp.fx(1), 'Conversion fictive');

-- 101: tiered draft; 102: fixed draft; 103: tiered draft limited to one section level.
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, margin_mode,
  margin_multiplier, tax_rate_bp, max_section_depth, total_ht_cents, total_tax_cents, total_ttc_cents)
select pg_temp.fx(fixture.id), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), fixture.number, 1,
  fixture.mode::public.estimate_margin_mode, 1, 0, fixture.depth, fixture.total, 0, fixture.total
from (values (101, 1, 'tiered', 3, 1100), (102, 2, 'fixed', 3, 550), (103, 3, 'tiered', 1, 550))
  fixture(id, number, mode, depth, total);

-- Sections 200 + n (level 1); 212: an empty sub-section of the fixed draft.
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title)
select pg_temp.fx(fixture.id), current_setting('test.tenant_id')::uuid, pg_temp.fx(fixture.version),
  case when fixture.parent is null then null else pg_temp.fx(fixture.parent) end, 'section', fixture.position, 'Lot fictif'
from (values (201, 101, null, 1), (202, 102, null, 1), (212, 102, 202, 2), (203, 103, null, 1))
  fixture(id, version, parent, position);

-- Lines 300 + n, each stored at 550.
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, description,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents,
  line_total_ttc_cents, line_nature)
select pg_temp.fx(fixture.line), current_setting('test.tenant_id')::uuid, pg_temp.fx(fixture.version),
  pg_temp.fx(fixture.version + 100), 'line', fixture.position, 'Ligne fictive', 'u', 1, 500, 0, 1, 0, 1, 550, 550, 0,
  550, 'supply_only'
from (values (301, 101, 1), (302, 101, 2), (311, 102, 1), (321, 103, 1)) fixture(line, version, position);
-- The line converted below carries a labor majoration, which a section may not keep.
update public.estimate_items set h_mo_majoration = 1.25 where id = pg_temp.fx(302);

-- 105: a fixed draft limited to two chapter levels, lot 205 > kit ouvrage 215 > line 325 (550).
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, margin_mode,
  margin_multiplier, tax_rate_bp, max_section_depth, total_ht_cents, total_tax_cents, total_ttc_cents)
values (pg_temp.fx(105), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), 5, 1, 'fixed', 1, 0, 2, 550, 0, 550);
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, source_metadata)
values (pg_temp.fx(205), current_setting('test.tenant_id')::uuid, pg_temp.fx(105), null, 'section', 1, 'Lot fictif', '{}'),
  (pg_temp.fx(215), current_setting('test.tenant_id')::uuid, pg_temp.fx(105), pg_temp.fx(205), 'section', 1,
    'Ouvrage fictif', '{"kit_metier":true}');
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, description,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents,
  line_total_ttc_cents, line_nature)
values (pg_temp.fx(325), current_setting('test.tenant_id')::uuid, pg_temp.fx(105), pg_temp.fx(215), 'line', 1,
  'Ligne fictive', 'u', 1, 550, 0, 1, 0, 1, 550, 550, 0, 550, 'supply_only');

-- 106: a fixed draft limited to two chapter levels. Lot 206 > chapter 216 > kit ouvrage 226 > line 326: the new
-- section would sit at chapter level 3. Lot 207 > kit ouvrages 217 > 227 > 237 > kit line 327: the line's ouvrage
-- section would be a fourth level of ouvrage composition.
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, margin_mode,
  margin_multiplier, tax_rate_bp, max_section_depth, total_ht_cents, total_tax_cents, total_ttc_cents)
values (pg_temp.fx(106), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), 6, 1, 'fixed', 1, 0, 2, 1100, 0, 1100);
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, source_metadata)
select pg_temp.fx(fixture.id), current_setting('test.tenant_id')::uuid, pg_temp.fx(106),
  case when fixture.parent is null then null else pg_temp.fx(fixture.parent) end, 'section', fixture.position,
  'Section fictive', case when fixture.kit then '{"kit_metier":true}' else '{}' end::jsonb
from (values (206, null, 1, false), (216, 206, 1, false), (226, 216, 1, true),
  (207, null, 2, false), (217, 207, 1, true), (227, 217, 1, true), (237, 227, 1, true))
  fixture(id, parent, position, kit)
order by fixture.id % 10, fixture.id;
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, description,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents,
  line_total_ttc_cents, line_nature, source_metadata)
select pg_temp.fx(fixture.line), current_setting('test.tenant_id')::uuid, pg_temp.fx(106), pg_temp.fx(fixture.parent),
  'line', 1, 'Ligne fictive', 'u', 1, 550, 0, 1, 0, 1, 550, 550, 0, 550, 'supply_only', fixture.metadata::jsonb
from (values (326, 226, '{}'), (327, 237, '{"kit_metier":true}')) fixture(line, parent, metadata);

-- 104: an engine 3 draft (section 204, line 324 at 0), written as its own writer does.
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, title,
  sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents)
values (pg_temp.fx(104), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), 4, 3, 'Moteur 3 fictif', 1, 1, 0, 0, 0);
select set_config('miaouffrage.estimate_v3_writer', pg_temp.fx(104)::text, true);
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title)
values (pg_temp.fx(204), current_setting('test.tenant_id')::uuid, pg_temp.fx(104), null, 'section', 1, 'Lot fictif');
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, quantity,
  unit_price_ht_cents, tax_rate_bp, k_fo, h_mo_majoration, k_mo, unit_code, pricing_status, h_mo_per_unit, pu_ht_cents,
  line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
values (pg_temp.fx(324), current_setting('test.tenant_id')::uuid, pg_temp.fx(104), pg_temp.fx(204), 'line', 1,
  'Ligne fictive', 1, 0, 0, 1, 1, 1, 'u', 'priced', 0, 0, 0, 0, 0);
select set_config('miaouffrage.estimate_v3_writer', '', true);

insert into public.draft_locks (version_id, user_id, tenant_id, expires_at, session_id)
select pg_temp.fx(fixture.id), pg_temp.fx(1), current_setting('test.tenant_id')::uuid,
  statement_timestamp() + interval '30 minutes', pg_temp.fx(700)
from (values (101), (102), (103), (104), (105), (106)) fixture(id);

create function pg_temp.money(n integer, amount integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', pg_temp.fx(n), 'pu_ht_cents', amount, 'line_total_ht_cents', amount,
    'line_tax_cents', 0, 'line_total_ttc_cents', amount)
$$;

create function pg_temp.context() returns jsonb language sql stable as $$
  select jsonb_build_object('labor_roles', '[]'::jsonb, 'margin_tiers', '[]'::jsonb,
    'labor_split_flag', (select jsonb_build_object('id', f.id, 'enabled', f.enabled) from public.feature_flags f
      where f.tenant_id = current_setting('test.tenant_id')::uuid and f.flag_key = 'EST_031_LABOR_SPLIT'))
$$;

-- One update operation on p_item with p_data, as PATCH /items sends it; p_stale sends an outdated version token.
create function pg_temp.convert(p_version integer, p_item integer, p_data jsonb, p_updates jsonb, p_total integer,
  p_stale boolean default false) returns text language plpgsql as $$
declare response jsonb;
begin
  drop table if exists pg_temp._estimate_item_bulk_snapshot;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', pg_temp.fx(1)::text, true);
  response := public.commit_estimate_batch(pg_temp.fx(p_version), gen_random_uuid(),
    (select updated_at - case when p_stale then interval '1 second' else interval '0' end
      from public.estimate_versions where id = pg_temp.fx(p_version)), pg_temp.fx(700),
    jsonb_build_array(jsonb_build_object('op', 'update', 'id', pg_temp.fx(p_item), 'data', p_data)),
    '[]'::jsonb, p_updates,
    jsonb_build_object('total_ht_cents', p_total, 'total_tax_cents', 0, 'total_ttc_cents', p_total) ||
      case when p_version = 104 then jsonb_build_object('gross_ht_cents', p_total, 'discount_applied_cents', 0,
        'commercial_rounding_cents', 0) else '{}'::jsonb end,
    pg_temp.context(), null);
  perform set_config('role', 'none', true);
  return coalesce(response->>'committed', 'null') ||
    case when response->>'committed' = 'false' then ':' || (response->'results'->-1->>'code') else '' end;
exception when others then
  perform set_config('role', 'none', true);
  return sqlerrm;
end
$$;

-- Refusals write nothing.
select is(pg_temp.convert(101, 302, '{"item_type":"section"}', jsonb_build_array(pg_temp.money(301, 650)), 650, true),
  'ESTIMATE_BATCH_STALE', 'a conversion on an outdated token is refused');
select is(pg_temp.convert(101, 302, '{"item_type":"section","quantity":2}', jsonb_build_array(pg_temp.money(301, 650)), 650),
  'false:ESTIMATE_BATCH_INVALID_INPUT', 'a line converted into a section takes no line field');
select is(pg_temp.convert(101, 201, '{"item_type":"line"}', '[]'::jsonb, 1100),
  'false:ESTIMATE_BATCH_INVALID_INPUT', 'a section with children does not become a line');
select is(pg_temp.convert(103, 321, '{"item_type":"section"}', '[]'::jsonb, 0),
  'false:ESTIMATE_BATCH_INVALID_INPUT', 'a converted section must fit under the version depth');
select is(pg_temp.convert(101, 302, '{"item_type":"block"}', jsonb_build_array(pg_temp.money(301, 650)), 650),
  'ESTIMATE_BATCH_INVALID_INPUT', 'an unknown item type is refused by the canonical operations');
select results_eq(
  $$select item_type::text, line_total_ht_cents, (select total_ht_cents from public.estimate_versions where id = pg_temp.fx(101))
    from public.estimate_items where id in (pg_temp.fx(301), pg_temp.fx(302)) order by id$$,
  $$values ('line', 550, 1100), ('line', 550, 1100)$$,
  'a refused conversion leaves the item, the other line and the footer unchanged'
);

-- Line -> section on the tiered draft: the remaining line goes back to the lower tier in the same transaction.
select is(pg_temp.convert(101, 302, '{"item_type":"section"}', jsonb_build_array(pg_temp.money(301, 650)), 650),
  'true', 'a tiered v1 batch converts a line into a section with the projection of the remaining line');
select results_eq(
  $$select item_type::text, quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, line_nature::text,
      h_mo_majoration, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
    from public.estimate_items where id = pg_temp.fx(302)$$,
  $$values ('section', null::numeric, null::integer, null::integer, null::numeric, null::numeric, null::numeric,
    null::text, 1.0::numeric, null::integer, null::integer, null::integer, null::integer)$$,
  'the converted section carries no line input or amount, and its majoration is back to 1'
);
select results_eq(
  $$select (select sum(line_total_ht_cents) from public.estimate_items where version_id = pg_temp.fx(101) and item_type = 'line')::integer,
      total_ht_cents from public.estimate_versions where id = pg_temp.fx(101)$$,
  $$values (650, 650)$$,
  'the stored lines of the tiered draft add up to its stored total after the conversion'
);

-- Section -> line on the fixed draft: line defaults, the new line projected, the footer written.
select is(pg_temp.convert(102, 212, '{"item_type":"line","unit_price_ht_cents":300}', '[]'::jsonb, 850),
  'ESTIMATE_BATCH_PROJECTION_MISMATCH', 'the new line must be projected');
select is(pg_temp.convert(102, 212, '{"item_type":"line","unit_price_ht_cents":300}', jsonb_build_array(pg_temp.money(212, 300)), 850),
  'true', 'a v1 batch converts an empty section into a line');
select results_eq(
  $$select item_type::text, quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, line_nature::text, line_total_ht_cents,
      (select total_ht_cents from public.estimate_versions where id = pg_temp.fx(102))
    from public.estimate_items where id = pg_temp.fx(212)$$,
  $$values ('line', 1::numeric, 300, 0, 1::numeric, 0::numeric, 1::numeric, 'supply_only', 300, 850)$$,
  'the converted line takes the line defaults, its projection and the footer'
);

-- An ouvrage section of a kit metier is no chapter: under lot > ouvrage, the new section is at chapter level 2 of 2.
select is(pg_temp.convert(105, 325, '{"item_type":"section"}', '[]'::jsonb, 0),
  'true', 'a line of a kit ouvrage becomes a section when its chapter depth fits');
select results_eq(
  $$select item_type::text, parent_id, (select total_ht_cents from public.estimate_versions where id = pg_temp.fx(105))
    from public.estimate_items where id = pg_temp.fx(325)$$,
  $$values ('section', pg_temp.fx(215), 0)$$,
  'the converted section stays in its ouvrage and the footer drops its amount'
);

-- A kit ouvrage hides no chapter: the chapters above it still count, and so do the ouvrage levels.
select is(pg_temp.convert(106, 326, '{"item_type":"section"}', '[]'::jsonb, 550),
  'false:ESTIMATE_BATCH_INVALID_INPUT', 'a section under two chapters and a kit ouvrage exceeds two chapter levels');
select is(pg_temp.convert(106, 327, '{"item_type":"section"}', '[]'::jsonb, 550),
  'false:ESTIMATE_BATCH_INVALID_INPUT', 'a kit line under three kit ouvrages does not become a fourth ouvrage level');

-- An update that repeats the item's current type is an ordinary edit, on engine 1 as on engine 3; only engine 1
-- changes a type in place.
select is(pg_temp.convert(101, 301, '{"item_type":"line","quantity":2}', jsonb_build_array(pg_temp.money(301, 1300)), 1300),
  'true', 'an engine 1 line edit that repeats its type is written');
select is(pg_temp.convert(104, 324, '{"item_type":"line","title":"Ligne renommée"}', jsonb_build_array(pg_temp.money(324, 0)), 0),
  'true', 'an engine 3 line edit that repeats its type is written');
select is(pg_temp.convert(104, 324, '{"item_type":"section"}', '[]'::jsonb, 0),
  'false:ESTIMATE_BATCH_INVALID_INPUT', 'an engine 3 item never changes type in place');
select results_eq(
  $$select item_type::text, title, quantity from public.estimate_items where id in (pg_temp.fx(301), pg_temp.fx(324)) order by id$$,
  $$values ('line', 'Ligne fictive', 2::numeric), ('line', 'Ligne renommée', 1::numeric)$$,
  'the edits that repeat a type are stored, and the refused engine 3 conversion left its line'
);

select * from finish();
rollback;
