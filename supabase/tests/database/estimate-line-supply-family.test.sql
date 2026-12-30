-- The supply family of an engine 3 line when an article or a supplier offer is chosen for it.
-- The family the article declares, else the only one its free text names, else the family the line has. A write that
-- states its price origin (an undo, a deleted line created again) keeps the family it carries, none included.
--
-- Isolation: the trigger reads the catalogue row under a lock and also serves the SQL writers (kits, templates, sends);
-- a journey cannot tell which of the three families was taken, nor show that an issued version stays still.
--
-- One line of 10 units at 100.00, sale coefficient 1.25, no labour. Its unit price is worked out by hand and compared
-- by the SQL engine (private.estimate_v3_assert_draft), which refuses any other amount:
--   declared  K FO 1.20 -> 100 x 1.20 x 1.25 = 150.00    its transport included 1.08 -> 135.00
--   text      K FO 1.30 -> 162.50                        its transport included 1.17 -> 146.25
--   line      K FO 1.40 -> 175.00                        its transport included 1.26 -> 157.50
--   no family K FO 1.02 -> 127.50                        manual K FO 1.10 -> 137.50
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable
as $$ select ('5a600000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', pg_temp.f(1), 'authenticated', 'authenticated', 'supply-family@example.test',
  crypt('test-password', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
select set_config('test.tenant_id', (select tenant_id::text from public.tenant_memberships where user_id = pg_temp.f(1)), true);
update public.tenant_memberships set role = 'admin' where user_id = pg_temp.f(1);
-- The transport of an offer is set by an administrator; the versions below are written by the owner of the database.
select set_config('request.jwt.claim.sub', pg_temp.f(1)::text, true);

insert into public.supply_types (id, tenant_id, code, name, default_fo_provision, transport_fo_coefficient)
select pg_temp.f(n), current_setting('test.tenant_id')::uuid, code, name, base, included
from (values
  (11, 'sf-declared', 'Famille déclarée', 1.20, 1.08),
  (12, 'sf-text', 'Famille texte', 1.30, 1.17),
  (13, 'sf-line', 'Famille ligne', 1.40, 1.26),
  (14, 'doublon', 'Famille double A', 1.50, 1.35),
  (15, 'sf-double', 'Doublon', 1.60, 1.44)
) family(n, code, name, base, included);

-- An article per case, each with an offer: « both » declares one family while its text names another.
insert into public.products (id, tenant_id, designation, unit, unit_price_cents, supply_type_id, product_type)
select pg_temp.f(n), current_setting('test.tenant_id')::uuid, 'Article ' || label, 'u', 10000, pg_temp.f(family), product_type
from (values
  (21, 'both', 11, 'Famille textes'),
  (22, 'text', null, ' famille Textes '),
  (23, 'none', null, 'Pièce sans famille'),
  (24, 'blank', null, null),
  (25, 'twice', null, 'Doublon')
) article(n, label, family, product_type);
-- Their own reference price includes the transport.
insert into public.products (id, tenant_id, designation, unit, unit_price_cents, supply_type_id, product_type, reference_transport_mode)
values (pg_temp.f(26), current_setting('test.tenant_id')::uuid, 'Article rendu, famille déclarée', 'u', 10000, pg_temp.f(11), null, 'included'),
  (pg_temp.f(27), current_setting('test.tenant_id')::uuid, 'Article rendu, famille du texte', 'u', 10000, null, 'Famille texte', 'included');
insert into public.suppliers (id, tenant_id, name) values (pg_temp.f(2), current_setting('test.tenant_id')::uuid, 'Négoce fictif');
insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku)
select pg_temp.f(n + 10), current_setting('test.tenant_id')::uuid, pg_temp.f(2), pg_temp.f(n), 'SF-' || n from generate_series(21, 25) n;
insert into public.supplier_pricebook (id, tenant_id, supplier_catalog_item_id, supplier_id, product_id, unit, unit_price_cents,
  currency, min_quantity, valid_from, transport_mode)
select pg_temp.f(n + offer.shift), current_setting('test.tenant_id')::uuid, pg_temp.f(n + 10), pg_temp.f(2), pg_temp.f(n), 'u', 10000,
  'EUR', offer.min_quantity, current_date, offer.transport
from generate_series(21, 25) n
cross join (values (20, 1, 'excluded'), (30, 2, 'included')) offer(shift, min_quantity, transport);
select set_config('request.jwt.claim.sub', '', true);

insert into public.estimate_projects (id, tenant_id, user_id, name)
values (pg_temp.f(3), current_setting('test.tenant_id')::uuid, pg_temp.f(1), 'Affaire famille');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, sale_coefficient_fo,
  sale_coefficient_mo, tax_rate_bp, gross_ht_cents, discount_applied_cents, commercial_rounding_cents)
values (pg_temp.f(4), current_setting('test.tenant_id')::uuid, pg_temp.f(3), 1, 3, 1.25, 1, 2000, 0, 0, 0);
select set_config('miaouffrage.estimate_v3_writer', pg_temp.f(4)::text, true);
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
values (pg_temp.f(5), current_setting('test.tenant_id')::uuid, pg_temp.f(4), 'section', 1, 'Lot');

create function pg_temp.insert_line(p_fields jsonb) returns void language plpgsql as $$
begin
  insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, unit_code, pricing_status,
    quantity, unit_price_ht_cents, tax_rate_bp, k_fo, k_fo_manual, h_mo_majoration, k_mo, pu_ht_cents, line_total_ht_cents,
    line_tax_cents, line_total_ttc_cents, supply_type_id, product_id, selected_supplier_price_id, line_nature,
    source_provider, source_metadata)
  select pg_temp.f(6), current_setting('test.tenant_id')::uuid, pg_temp.f(4), pg_temp.f(5), 'line', 1, 'Ligne', 'u', 'priced',
    10, 10000, 2000, f.k_fo, f.k_fo_manual, 1, 1, 0, 0, 0, 0, f.supply_type_id, f.product_id, f.selected_supplier_price_id,
    f.line_nature, coalesce(f.source_provider, 'manual'), coalesce(f.source_metadata, '{}')
  from jsonb_populate_record(null::public.estimate_items, p_fields) f;
end $$;

create function pg_temp.line_state() returns text language sql as $$
  select concat_ws('|', coalesce(family.code, 'no family'), trim_scale(item.k_fo), case when item.k_fo_manual then 'manual' else 'auto' end)
  from public.estimate_items item left join public.supply_types family on family.id = item.supply_type_id
  where item.id = pg_temp.f(6)
$$;

-- Writes the line, chooses, and has the SQL engine compare the amounts of that unit price. Always rolled back.
-- Without p_before, the line is created with the choice.
create function pg_temp.choose(p_before jsonb, p_choice jsonb, p_pu integer) returns text language plpgsql as $$
declare
  state text;
begin
  begin
    perform pg_temp.insert_line(coalesce(p_before, p_choice));
    if p_before is not null then
      execute (select format('update public.estimate_items set %s where id = pg_temp.f(6)',
        string_agg(format('%1$I = (jsonb_populate_record(null::public.estimate_items, $1)).%1$I', key), ', '))
        from jsonb_object_keys(p_choice) key) using p_choice;
    end if;
    state := pg_temp.line_state();
    update public.estimate_items set pu_ht_cents = p_pu, line_total_ht_cents = 10 * p_pu, line_tax_cents = 2 * p_pu,
      line_total_ttc_cents = 12 * p_pu where id = pg_temp.f(6);
    update public.estimate_versions set gross_ht_cents = 10 * p_pu, total_ht_cents = 10 * p_pu, total_tax_cents = 2 * p_pu,
      total_ttc_cents = 12 * p_pu where id = pg_temp.f(4);
    perform private.estimate_v3_assert_draft(pg_temp.f(4));
    raise exception using errcode = 'P0001', message = 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm = 'ROLLBACK_PROBE' then return state || '|' || p_pu; end if;
    return coalesce(state, '') || ' ' || sqlstate || ' ' || sqlerrm;
  end;
end $$;

-- The article alone, or one of its offers (transport excluded).
create function pg_temp.pick(p_article integer, p_by text) returns jsonb language sql as $$
  select case p_by when 'article' then jsonb_build_object('product_id', pg_temp.f(p_article), 'selected_supplier_price_id', null)
    else jsonb_build_object('product_id', pg_temp.f(p_article), 'selected_supplier_price_id', pg_temp.f(p_article + 20)) end
$$;
create function pg_temp.family(n integer) returns jsonb language sql as $$ select jsonb_build_object('supply_type_id', pg_temp.f(n)) $$;
-- The complete origin the application sends for an offer: its own selection, and the offer.
create function pg_temp.origin(p_selection integer, p_offer integer) returns jsonb language sql as $$
  select jsonb_build_object('fo_price_origin', jsonb_build_object('selection_id', pg_temp.f(p_selection), 'kind', 'supplier',
    'source_id', pg_temp.f(p_offer), 'transport_mode', case when p_offer > 50 then 'included' else 'excluded' end))
$$;

select is(pg_temp.choose(null, pg_temp.pick(23, 'article'), 12749), 'no family|1.02|auto 22023 ESTIMATE_V3_PROJECTION_MISMATCH',
  'the engine refuses a unit price one cent away: the amounts below are its own');

-- ---------------------------------------------------------------------------
-- A choice on an existing line.
-- ---------------------------------------------------------------------------
select is(pg_temp.choose(pg_temp.family(13), pg_temp.pick(article, by), pu), expected, label || ', by ' || by)
from (values
  (21, 15000, 'sf-declared|1.2|auto|15000', 'the declared family wins over the text and over the family of the line'),
  (22, 16250, 'sf-text|1.3|auto|16250', 'without a declared family, the text names it'),
  (23, 17500, 'sf-line|1.4|auto|17500', 'an article whose text names no family leaves the family of the line'),
  (24, 17500, 'sf-line|1.4|auto|17500', 'an article without any text leaves the family of the line'),
  (25, 17500, 'sf-line|1.4|auto|17500', 'a text that names two families leaves the family of the line')
) c(article, pu, expected, label) cross join (values ('article'), ('offer')) source(by);

select is(pg_temp.choose('{}', pg_temp.pick(article, by), pu), expected, label || ', by ' || by)
from (values
  (21, 15000, 'sf-declared|1.2|auto|15000', 'a line without a family takes the declared one'),
  (22, 16250, 'sf-text|1.3|auto|16250', 'a line without a family takes the one the text names'),
  (23, 12750, 'no family|1.02|auto|12750', 'a line without a family stays without one when the article names none')
) c(article, pu, expected, label) cross join (values ('article'), ('offer')) source(by);

select is(pg_temp.choose(pg_temp.family(13) || '{"k_fo":1.1,"k_fo_manual":true}', pg_temp.pick(article, by), 13750), expected, label || ', by ' || by)
from (values
  (21, 'sf-declared|1.1|manual|13750', 'a manual K FO survives the declared family'),
  (22, 'sf-text|1.1|manual|13750', 'a manual K FO survives the family of the text'),
  (23, 'sf-line|1.1|manual|13750', 'a manual K FO stays with the family of the line')
) c(article, expected, label) cross join (values ('article'), ('offer')) source(by);

select is(pg_temp.choose(before, pg_temp.pick(article, by) || family, pu), expected, label || ', by ' || by)
from (values
  (pg_temp.family(13), 21, pg_temp.family(12), 16250, 'sf-text|1.3|auto|16250', 'a family changed in the same write wins over the declared one'),
  ('{}', 21, pg_temp.family(13), 17500, 'sf-line|1.4|auto|17500', 'a family given in the same write to a line without one is kept'),
  (pg_temp.family(13), 23, '{"supply_type_id":null}', 12750, 'no family|1.02|auto|12750', 'a family removed in the same write is not brought back'),
  (pg_temp.family(13), 21, '{"supply_type_id":null}', 15000, 'sf-declared|1.2|auto|15000', 'a family removed in the same write leaves room for the declared one')
) c(before, article, family, pu, expected, label) cross join (values ('article'), ('offer')) source(by);

select is(pg_temp.choose(pg_temp.family(13), jsonb_build_object('product_id', pg_temp.f(21), 'selected_supplier_price_id', pg_temp.f(51)), 13500),
  'sf-declared|1.08|auto|13500', 'an offer with its transport takes that K FO of the declared family');
select is(pg_temp.choose(pg_temp.family(13), jsonb_build_object('product_id', pg_temp.f(23), 'selected_supplier_price_id', pg_temp.f(53)), 15750),
  'sf-line|1.26|auto|15750', 'an offer with its transport takes that K FO of the family the line keeps');
select is(pg_temp.choose(before, jsonb_build_object('product_id', pg_temp.f(article)), pu), expected, label || ', ' || moment)
from (values
  (26, 13500, 'sf-declared|1.08|auto|13500', 'an article whose reference price includes the transport takes that K FO of the declared family'),
  (27, 14625, 'sf-text|1.17|auto|14625', 'an article whose reference price includes the transport takes that K FO of the family of its text')
) c(article, pu, expected, label) cross join (values (null::jsonb, 'at the creation'), (pg_temp.family(13), 'on a line')) line(before, moment);
select is(pg_temp.choose(pg_temp.family(13), jsonb_build_object('selected_supplier_price_id', pg_temp.f(41)), 15000),
  'sf-declared|1.2|auto|15000', 'an offer chosen without naming its article reads the family of that article');
select is(pg_temp.choose(pg_temp.family(13) || '{"line_nature":"pose_only"}', pg_temp.pick(21, 'article'), 12500),
  'sf-declared|1|auto|12500', 'a line of labour only keeps its neutral K FO');

-- Choosing the same offer again sends a new origin, with the family of the article if it has one.
select is(pg_temp.choose(pg_temp.pick(article, 'offer') || pg_temp.family(13), pg_temp.origin(90, article + 20) || family, pu), expected, label)
from (values
  (21, pg_temp.family(11), 15000, 'sf-declared|1.2|auto|15000', 'the same offer chosen again brings the declared family back'),
  (23, '{}', 17500, 'sf-line|1.4|auto|17500', 'the same offer chosen again keeps the family of the line')
) c(article, family, pu, expected, label);
select is(pg_temp.choose(pg_temp.family(13), pg_temp.pick(21, 'offer') || pg_temp.origin(90, 43), 15000), 'sf-declared|1.2|auto|15000',
  'an origin of another offer than the one of the line states nothing: the article gives its family');
select is(pg_temp.choose(pg_temp.pick(21, 'offer') || pg_temp.family(13), '{"title":"Autre"}', 17500), 'sf-line|1.4|auto|17500',
  'a family set by hand on an article stays when something else is edited');
select is(pg_temp.choose(pg_temp.pick(21, 'offer') || pg_temp.family(13), '{"selected_supplier_price_id":null}', 17500), 'sf-line|1.4|auto|17500',
  'removing the offer is not a choice: the family stays');

-- ---------------------------------------------------------------------------
-- A line created with its article or offer.
-- ---------------------------------------------------------------------------
select is(pg_temp.choose(null, pg_temp.pick(article, by) || extra, pu), expected, label || ', by ' || by)
from (values
  (21, '{}'::jsonb, 15000, 'sf-declared|1.2|auto|15000', 'a new line takes the declared family'),
  (22, '{}', 16250, 'sf-text|1.3|auto|16250', 'a new line takes the family the text names'),
  (23, '{}', 12750, 'no family|1.02|auto|12750', 'a new line stays without a family when the article names none'),
  (21, pg_temp.family(13), 17500, 'sf-line|1.4|auto|17500', 'a new line keeps the family it is created with'),
  (21, '{"k_fo":1.1}', 13750, 'sf-declared|1.1|manual|13750', 'a new line with its own K FO takes the declared family and keeps that K FO'),
  (21, '{"source_provider":"assembly_library","source_metadata":{"kind":"assembly_library"}}', 12750, 'no family|1.02|auto|12750',
    'a kit line without a family stays without one at its insertion')
) c(article, extra, pu, expected, label) cross join (values ('article'), ('offer')) source(by);
select is(pg_temp.choose('{"source_provider":"assembly_library","source_metadata":{"kind":"assembly_library"}}', pg_temp.pick(21, 'offer'), 15000),
  'sf-declared|1.2|auto|15000', 'an article chosen later for a kit line follows the common rule');

-- ---------------------------------------------------------------------------
-- An undo or a redo gives back exactly the line it names, through the batch writer, which refuses any other amount.
-- The editor leaves out a field that is already the stored one: here, the family.
-- ---------------------------------------------------------------------------
insert into public.draft_locks (version_id, user_id, tenant_id, expires_at, session_id)
values (pg_temp.f(4), pg_temp.f(1), current_setting('test.tenant_id')::uuid, statement_timestamp() + interval '30 minutes', pg_temp.f(7));

-- Every step is one batch with the unit price expected from it. Answers the line after each of them: its family, K FO
-- and mode, then its article, offer, selection and transport. Always rolled back.
create function pg_temp.replay(p_steps jsonb) returns text[] language plpgsql as $$
declare
  step jsonb;
  pu integer;
  answer jsonb;
  states text[] := '{}';
begin
  begin
    for step in select * from jsonb_array_elements(p_steps) loop
      pu := (step->>'pu')::integer;
      drop table if exists pg_temp._estimate_item_bulk_snapshot;
      perform set_config('role', 'authenticated', true), set_config('request.jwt.claim.sub', pg_temp.f(1)::text, true);
      answer := public.commit_estimate_batch(pg_temp.f(4), gen_random_uuid(),
        (select updated_at from public.estimate_versions where id = pg_temp.f(4)), pg_temp.f(7),
        jsonb_build_array(case step->>'op'
          when 'create' then jsonb_build_object('op', 'create', 'data', jsonb_build_object('item_type', 'line', 'parent_id', pg_temp.f(5),
            'position', 1, 'title', 'Ligne', 'unit_code', 'u', 'quantity', 10, 'unit_price_ht_cents', 10000, 'k_fo', 1.02,
            'k_fo_manual', false) || (step->'data'))
          when 'delete' then jsonb_build_object('op', 'delete', 'id', pg_temp.f(6))
          else jsonb_build_object('op', 'update', 'id', pg_temp.f(6), 'data', step->'data') end),
        case when step->>'op' = 'create' then jsonb_build_array(jsonb_build_object('index', 0, 'id', pg_temp.f(6))) else '[]' end,
        case when step->>'op' = 'delete' then '[]' else jsonb_build_array(jsonb_build_object('id', pg_temp.f(6), 'pu_ht_cents', pu,
          'line_total_ht_cents', 10 * pu, 'line_tax_cents', 2 * pu, 'line_total_ttc_cents', 12 * pu)) end,
        jsonb_build_object('total_ht_cents', 10 * pu, 'total_tax_cents', 2 * pu, 'total_ttc_cents', 12 * pu, 'gross_ht_cents', 10 * pu,
          'discount_applied_cents', 0, 'commercial_rounding_cents', 0),
        '{"labor_roles":[],"margin_tiers":[],"labor_split_flag":null}'::jsonb, null);
      perform set_config('role', 'none', true), set_config('request.jwt.claim.sub', '', true);
      if not (answer->>'committed')::boolean then raise exception 'refused %', answer->'results'; end if;
      states := states || coalesce((select concat_ws(' ', pg_temp.line_state(), right(product_id::text, 2),
          coalesce(right(selected_supplier_price_id::text, 2), '-'), coalesce(right(fo_price_origin->>'selection_id', 2), '-'),
          fo_price_origin->>'transport_mode')
        from public.estimate_items where id = pg_temp.f(6)), 'deleted');
    end loop;
    raise exception using errcode = 'P0001', message = 'ROLLBACK_PROBE';
  exception when others then
    if sqlerrm <> 'ROLLBACK_PROBE' then states := states || (sqlstate || ' ' || sqlerrm); end if;
    return states;
  end;
end $$;
create function pg_temp.step(p_op text, p_pu integer, p_data jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object('op', p_op, 'pu', p_pu, 'data', p_data)
$$;

-- An article whose family was corrected by hand, then another article that names none, undone and redone.
select is(pg_temp.replay(jsonb_build_array(
    pg_temp.step('create', before_pu, pg_temp.pick(21, 'offer') || jsonb_build_object('selected_supplier_price_id', pg_temp.f(offer))
      || pg_temp.origin(91, offer) || line),
    pg_temp.step('update', chosen_pu, pg_temp.pick(23, 'offer') || pg_temp.origin(92, 43)),
    pg_temp.step('update', before_pu, jsonb_build_object('product_id', pg_temp.f(21), 'selected_supplier_price_id', pg_temp.f(offer))
      || pg_temp.origin(91, offer)),
    pg_temp.step('update', chosen_pu, pg_temp.pick(23, 'offer') || pg_temp.origin(92, 43)))),
  array[before_state, chosen_state, before_state, chosen_state], label)
from (values
  (41, pg_temp.family(13), 17500, 'sf-line|1.4|auto 21 41 91 excluded', 17500, 'sf-line|1.4|auto 23 43 92 excluded',
    'undoing a choice gives back the family set by hand, not the one the article declares'),
  (51, pg_temp.family(13), 15750, 'sf-line|1.26|auto 21 51 91 included', 17500, 'sf-line|1.4|auto 23 43 92 excluded',
    'undoing a choice gives back the K FO of the transport included'),
  (41, pg_temp.family(13) || '{"k_fo":1.1,"k_fo_manual":true}', 13750, 'sf-line|1.1|manual 21 41 91 excluded', 13750,
    'sf-line|1.1|manual 23 43 92 excluded', 'undoing a choice keeps a manual K FO'),
  (41, '{"supply_type_id":null}', 12750, 'no family|1.02|auto 21 41 91 excluded', 12750, 'no family|1.02|auto 23 43 92 excluded',
    'undoing a choice leaves without a family a line that had none')
) c(offer, line, before_pu, before_state, chosen_pu, chosen_state, label);

select is(pg_temp.replay(jsonb_build_array(
    pg_temp.step('create', 17500, pg_temp.pick(21, 'offer') || pg_temp.origin(91, 41) || pg_temp.family(13)),
    pg_temp.step('update', 16250, pg_temp.pick(22, 'offer') || pg_temp.origin(92, 42) || pg_temp.family(12)),
    pg_temp.step('update', 17500, pg_temp.pick(21, 'offer') || pg_temp.origin(91, 41) || pg_temp.family(13)),
    pg_temp.step('update', 16250, pg_temp.pick(22, 'offer') || pg_temp.origin(92, 42) || pg_temp.family(12)))),
  array['sf-line|1.4|auto 21 41 91 excluded', 'sf-text|1.3|auto 22 42 92 excluded',
    'sf-line|1.4|auto 21 41 91 excluded', 'sf-text|1.3|auto 22 42 92 excluded'],
  'a choice that changed the family is undone and redone with it');

-- The price of the line was typed by hand: it has an article and no origin. The second undo starts from a null origin too.
select is(pg_temp.replay(jsonb_build_array(
    pg_temp.step('create', 17500, pg_temp.pick(26, 'article') || '{"fo_price_origin":null}' || pg_temp.family(13)),
    pg_temp.step('update', 17500, pg_temp.pick(23, 'offer') || pg_temp.origin(92, 43)),
    pg_temp.step('update', 17500, pg_temp.pick(26, 'article') || '{"fo_price_origin":null}'),
    pg_temp.step('update', 17500, pg_temp.pick(23, 'article') || '{"fo_price_origin":null}'),
    pg_temp.step('update', 17500, pg_temp.pick(26, 'article') || '{"fo_price_origin":null}'),
    pg_temp.step('update', 17500, pg_temp.pick(23, 'article')),
    pg_temp.step('update', 13500, pg_temp.pick(26, 'article')))),
  array['sf-line|1.4|auto 26 - -', 'sf-line|1.4|auto 23 43 92 excluded', 'sf-line|1.4|auto 26 - -', 'sf-line|1.4|auto 23 - -',
    'sf-line|1.4|auto 26 - -', 'sf-line|1.4|auto 23 - 23', 'sf-declared|1.08|auto 26 - 23 included'],
  'an origin stated as null stays null with the family of the line; the same article without that word is a new choice');

-- A deleted line is created again from what the editor held, without its source.
select is(pg_temp.replay(jsonb_build_array(
    pg_temp.step('create', pu, pg_temp.pick(21, 'offer') || pg_temp.origin(91, 41) || line || '{"source_provider":"assembly_library"}'),
    pg_temp.step('delete', 0),
    pg_temp.step('create', pu, pg_temp.pick(21, 'offer') || pg_temp.origin(91, 41) || line),
    pg_temp.step('delete', 0),
    pg_temp.step('create', pu, pg_temp.pick(21, 'offer') || pg_temp.origin(91, 41) || line))),
  array[state, 'deleted', state, 'deleted', state], label)
from (values
  ('{"supply_type_id":null}'::jsonb, 12750, 'no family|1.02|auto 21 41 91 excluded', 'a deleted line without a family comes back without one'),
  (pg_temp.family(13), 17500, 'sf-line|1.4|auto 21 41 91 excluded', 'a deleted line comes back with the family set by hand'),
  ('{"supply_type_id":null,"k_fo":1.1,"k_fo_manual":true}', 13750, 'no family|1.1|manual 21 41 91 excluded', 'a deleted line comes back with its manual K FO')
) c(line, pu, state, label);

-- ---------------------------------------------------------------------------
-- What is already stored stays still: a family declared later in the catalogue, then an issued version.
-- ---------------------------------------------------------------------------
select pg_temp.insert_line(pg_temp.family(13) || pg_temp.pick(23, 'offer'));
update public.products set supply_type_id = pg_temp.f(11) where id = pg_temp.f(23);
select is(pg_temp.line_state(), 'sf-line|1.4|auto', 'declaring the family of an article moves no line');
update public.estimate_items set quantity = 11 where id = pg_temp.f(6);
select is(pg_temp.line_state(), 'sf-line|1.4|auto', 'editing the quantity afterwards does not read the catalogue again');

set local session_replication_role = replica;
update public.estimate_versions set status = 'sent' where id = pg_temp.f(4);
set local session_replication_role = origin;
create temporary table issued as select to_jsonb(item) as line from public.estimate_items item where id = pg_temp.f(6);
select throws_ok(format('update public.estimate_items set product_id = %L, selected_supplier_price_id = %L where id = %L',
  pg_temp.f(21), pg_temp.f(41), pg_temp.f(6)), null, null, 'an issued version refuses the choice of another offer');
update public.products set supply_type_id = pg_temp.f(12), product_type = 'Famille texte' where id = pg_temp.f(23);
select is((select to_jsonb(item) from public.estimate_items item where id = pg_temp.f(6)), (select line from issued),
  'nothing of an issued line moves, whatever the catalogue says');

select * from finish();
rollback;
