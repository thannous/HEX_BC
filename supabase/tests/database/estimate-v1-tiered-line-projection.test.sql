-- Engine 1 drafts with a tiered margin: writing one line can move every other line to another tier, so the batch, the
-- single-line creation and the generated ouvrages accept a projection for other lines of the version (migration
-- 20261205014804_estimate_v1_tiered_line_projection). Fixed-margin drafts keep the written-lines-only contract.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('72000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token,
  email_change, email_change_token_new, recovery_token
)
values ('00000000-0000-0000-0000-000000000000', pg_temp.fx(1), 'authenticated', 'authenticated',
  'tiered-owner@example.test', 'unused', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(),
  '', '', '', '');

select set_config('test.tenant_id', tenant_id::text, true)
from public.tenant_memberships where user_id = pg_temp.fx(1) and is_default;
delete from public.margin_tiers where tenant_id = current_setting('test.tenant_id')::uuid;

insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.fx(10), current_setting('test.tenant_id')::uuid, pg_temp.fx(1), 'Barème fictif');

-- 101: tiered draft; 102: fixed draft; 103 and 104: other tiered drafts of the same owner.
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, margin_mode,
  margin_multiplier, tax_rate_bp, total_ht_cents, total_tax_cents, total_ttc_cents)
select pg_temp.fx(fixture.id), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), fixture.number, 1,
  fixture.mode::public.estimate_margin_mode, 1, 0, 1100, 0, 1100
from (values (101, 1, 'tiered'), (102, 2, 'fixed'), (103, 3, 'tiered'), (104, 4, 'tiered')) fixture(id, number, mode);

insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
select pg_temp.fx(fixture.id + 100), current_setting('test.tenant_id')::uuid, pg_temp.fx(fixture.id), 'section', 1, 'Lot fictif'
from (values (101), (102), (103), (104)) fixture(id);
-- Lines 300 + n: two per version, both stored at 550.
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, description,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents,
  line_total_ttc_cents, line_nature)
select pg_temp.fx(fixture.line), current_setting('test.tenant_id')::uuid, pg_temp.fx(fixture.version),
  pg_temp.fx(fixture.version + 100), 'line', fixture.position, 'Ligne fictive', 'u', 1, 500, 0, 1, 0, 1, 550, 550, 0,
  550, 'supply_only'
from (values (301, 101, 1), (302, 101, 2), (311, 102, 1), (312, 102, 2), (321, 103, 1), (331, 104, 1)) fixture(line, version, position);

insert into public.draft_locks (version_id, user_id, tenant_id, expires_at, session_id)
select pg_temp.fx(fixture.id), pg_temp.fx(1), current_setting('test.tenant_id')::uuid,
  statement_timestamp() + interval '30 minutes', pg_temp.fx(700)
from (values (101), (102), (103), (104)) fixture(id);

-- A reviewed generated ouvrage (one material component at 5,00 €) ready to enter draft 104.
insert into public.estimate_generated_ouvrage_drafts (id, tenant_id, project_id, target_version_id, created_by, source_kind,
  status, summary)
values (pg_temp.fx(801), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), pg_temp.fx(104), pg_temp.fx(1),
  'free_text', 'pending', '{"totalCandidates":1,"pendingCount":1}');
insert into public.estimate_generated_ouvrage_candidates (id, tenant_id, project_id, target_version_id, draft_id,
  candidate_order, designation, normalized_designation, unit, quantity, confidence, ai_status, resolution_status)
values (pg_temp.fx(811), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), pg_temp.fx(104), pg_temp.fx(801), 0,
  'Ouvrage fictif', 'ouvrage fictif', 'u', 1, 1, 'certain', 'pending');
insert into public.estimate_generated_ouvrage_source_fragments (id, tenant_id, project_id, draft_id, fragment_order,
  source_kind, label, excerpt, normalized_excerpt)
values (pg_temp.fx(821), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), pg_temp.fx(801), 0, 'free_text',
  'Source fictive', 'Fourniture fictive', 'fourniture fictive');
insert into public.estimate_generated_ouvrage_candidate_sources (id, tenant_id, draft_id, candidate_id, source_fragment_id,
  source_rank, rationale)
values (pg_temp.fx(831), current_setting('test.tenant_id')::uuid, pg_temp.fx(801), pg_temp.fx(811), pg_temp.fx(821), 0,
  'Preuve fictive');
insert into public.estimate_generated_ouvrage_subdetail_drafts (id, tenant_id, project_id, target_version_id, draft_id,
  parent_work_id, created_by, status, summary, generation_metadata)
values (pg_temp.fx(841), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), pg_temp.fx(104), pg_temp.fx(801),
  pg_temp.fx(811), pg_temp.fx(1), 'reviewed',
  '{"component_count":1,"ds_cents":500,"indicative_target_price_cents":500,"confidence":1,"pricing_source":"manual","risk_signals":[],"facts":[],"hypotheses":[],"inferences":[],"margin_multiplier":1}',
  '{"reviewed_candidate":{"designation":"Ouvrage fictif","unit":"u","quantity":1}}');
insert into public.estimate_generated_ouvrage_subdetail_items (id, tenant_id, project_id, draft_id, subdetail_id,
  parent_work_id, source_fragment_id, component_order, status, cost_type, designation, unit, quantity, unit_cost_ht_cents,
  confidence)
values (pg_temp.fx(851), current_setting('test.tenant_id')::uuid, pg_temp.fx(10), pg_temp.fx(801), pg_temp.fx(841),
  pg_temp.fx(811), pg_temp.fx(821), 0, 'manual', 'material', 'Fourniture fictive', 'u', 1, 500, 1);

create function pg_temp.money(n integer, amount integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', pg_temp.fx(n), 'pu_ht_cents', amount, 'line_total_ht_cents', amount,
    'line_tax_cents', 0, 'line_total_ttc_cents', amount)
$$;

-- The calculation context as both writers rebuild it (no labor role, no tier row, the tenant's split flag).
create function pg_temp.context(p_version integer) returns jsonb language sql stable as $$
  select jsonb_build_object('labor_roles', '[]'::jsonb, 'margin_tiers', '[]'::jsonb,
    'labor_split_flag', (select jsonb_build_object('id', f.id, 'enabled', f.enabled) from public.feature_flags f
      where f.tenant_id = current_setting('test.tenant_id')::uuid and f.flag_key = 'EST_031_LABOR_SPLIT'))
$$;

create function pg_temp.batch(p_version integer, p_line integer, p_updates jsonb, p_total integer) returns text
language plpgsql as $$
declare response jsonb;
begin
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', pg_temp.fx(1)::text, true);
  response := public.commit_estimate_batch(pg_temp.fx(p_version), gen_random_uuid(),
    (select updated_at from public.estimate_versions where id = pg_temp.fx(p_version)), pg_temp.fx(700),
    jsonb_build_array(jsonb_build_object('op', 'update', 'id', pg_temp.fx(p_line), 'data', '{"unit_price_ht_cents":499}'::jsonb)),
    '[]'::jsonb, p_updates,
    jsonb_build_object('total_ht_cents', p_total, 'total_tax_cents', 0, 'total_ttc_cents', p_total),
    pg_temp.context(p_version), null);
  perform set_config('role', 'none', true);
  return response->>'committed';
exception when others then
  perform set_config('role', 'none', true);
  return sqlerrm;
end
$$;

create function pg_temp.create_line(p_version integer, p_updates jsonb) returns text language plpgsql as $$
begin
  -- Each RPC runs in its own transaction in the application; this test shares one, so it drops the bulk writer's
  -- transaction-scoped snapshot left by the batch above.
  drop table if exists pg_temp._estimate_item_bulk_snapshot;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', pg_temp.fx(1)::text, true);
  perform public.atomic_create_estimate_item(pg_temp.fx(p_version),
    jsonb_build_object('id', pg_temp.fx(399), 'parent_id', pg_temp.fx(p_version + 100), 'item_type', 'line',
      'position', 9, 'title', 'Ligne ajoutée', 'quantity', 1, 'unit_price_ht_cents', 500, 'tax_rate_bp', 0,
      'pu_ht_cents', 650, 'line_total_ht_cents', 650, 'line_tax_cents', 0, 'line_total_ttc_cents', 650),
    p_updates, '{"total_ht_cents":1950,"total_tax_cents":0,"total_ttc_cents":1950}'::jsonb,
    (select updated_at from public.estimate_versions where id = pg_temp.fx(p_version)), pg_temp.fx(700),
    pg_temp.context(p_version));
  perform set_config('role', 'none', true);
  return 'created';
exception when others then
  perform set_config('role', 'none', true);
  return sqlerrm;
end
$$;

-- The batch.
select is(pg_temp.batch(101, 302, jsonb_build_array(pg_temp.money(302, 649), pg_temp.money(201, 650)), 1299),
  'ESTIMATE_BATCH_PROJECTION_MISMATCH', 'a tiered v1 batch refuses a projection for a section');
select is(pg_temp.batch(102, 312, jsonb_build_array(pg_temp.money(312, 649), pg_temp.money(311, 650)), 1299),
  'ESTIMATE_BATCH_PROJECTION_MISMATCH', 'a fixed-margin v1 batch still refuses a projection for an untouched line');
select is(pg_temp.batch(101, 302, jsonb_build_array(pg_temp.money(302, 649), pg_temp.money(321, 650)), 1299),
  'ESTIMATE_BATCH_PROJECTION_MISMATCH', 'a tiered v1 batch refuses a projection for a line of another version');
select is(pg_temp.batch(101, 302, jsonb_build_array(pg_temp.money(301, 650)), 1299),
  'ESTIMATE_BATCH_PROJECTION_MISMATCH', 'a tiered v1 batch still requires the projection of the written line');
select is(pg_temp.batch(101, 302, jsonb_build_array(pg_temp.money(302, 649), pg_temp.money(301, 650)), 1299),
  'true', 'a tiered v1 batch commits the re-tiered untouched line with the written one');
select results_eq(
  $$select line_total_ht_cents, (select total_ht_cents from public.estimate_versions where id = pg_temp.fx(101))
    from public.estimate_items where id in (pg_temp.fx(301), pg_temp.fx(302)) order by id$$,
  $$values (650, 1299), (649, 1299)$$,
  'the stored lines of the tiered draft add up to its stored total'
);

-- The single-line creation.
select is(pg_temp.create_line(102, jsonb_build_array(pg_temp.money(311, 650))),
  'ESTIMATE_CREATE_PROJECTION_MISMATCH', 'a fixed-margin v1 creation still refuses any other projection');
select is(pg_temp.create_line(103, jsonb_build_array(pg_temp.money(399, 650))),
  'ESTIMATE_CREATE_PROJECTION_MISMATCH', 'a tiered v1 creation refuses a projection of the new line itself');
select is(pg_temp.create_line(103, jsonb_build_array(pg_temp.money(311, 650))),
  'ESTIMATE_CREATE_PROJECTION_MISMATCH', 'a tiered v1 creation refuses a projection for a line of another version');
select is(pg_temp.create_line(103, jsonb_build_array(pg_temp.money(203, 650))),
  'ESTIMATE_CREATE_PROJECTION_MISMATCH', 'a tiered v1 creation refuses a projection for a section');
select is(pg_temp.create_line(103, jsonb_build_array(pg_temp.money(321, 650) || '{"title":"x"}'::jsonb)),
  'ESTIMATE_CREATE_PROJECTION_MISMATCH', 'a tiered v1 creation refuses a projection with another field');
select is(pg_temp.create_line(103, jsonb_build_array(jsonb_set(pg_temp.money(321, 650), '{line_tax_cents}', '-1'))),
  'ESTIMATE_CREATE_PROJECTION_MISMATCH', 'a tiered v1 creation refuses a negative amount, as the batch does');
select is(pg_temp.create_line(103, jsonb_build_array(jsonb_set(pg_temp.money(321, 650), '{pu_ht_cents}', '6.5'))),
  'ESTIMATE_CREATE_PROJECTION_MISMATCH', 'a tiered v1 creation refuses a decimal amount');
select is(pg_temp.create_line(103, jsonb_build_array(jsonb_set(pg_temp.money(321, 650), '{line_total_ht_cents}', '2147483648'))),
  'ESTIMATE_CREATE_PROJECTION_MISMATCH', 'a tiered v1 creation refuses an amount beyond the integer range');
select is(pg_temp.create_line(103, jsonb_build_array(pg_temp.money(321, 650), pg_temp.money(321, 650))),
  'ESTIMATE_CREATE_PROJECTION_MISMATCH', 'a tiered v1 creation refuses a duplicated projection');
select is(pg_temp.create_line(103, jsonb_build_array(pg_temp.money(321, 650))),
  'created', 'a tiered v1 creation re-tiers an existing line');
select results_eq(
  $$select id, line_total_ht_cents from public.estimate_items where version_id = pg_temp.fx(103) and item_type = 'line' order by id$$,
  $$values (pg_temp.fx(321), 650), (pg_temp.fx(399), 650)$$,
  'the existing line takes the projection sent with the new one'
);

-- The generated ouvrages.
create function pg_temp.generate(p_updates jsonb) returns text language plpgsql as $$
declare response jsonb; review text;
begin
  drop table if exists pg_temp._estimate_item_bulk_snapshot;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', pg_temp.fx(1)::text, true);
  review := public.read_generated_ouvrage_review(pg_temp.fx(104), pg_temp.fx(801), pg_temp.fx(811))->>'reviewToken';
  response := public.commit_generated_ouvrages(pg_temp.fx(104), pg_temp.fx(801), gen_random_uuid(),
    (select updated_at from public.estimate_versions where id = pg_temp.fx(104)), pg_temp.fx(700),
    jsonb_build_array(jsonb_build_object('candidateId', pg_temp.fx(811), 'designation', 'Ouvrage fictif', 'unit', 'u',
      'quantity', 1, 'lotId', pg_temp.fx(204), 'reviewToken', review)),
    jsonb_build_array(jsonb_build_object('candidateId', pg_temp.fx(811), 'subdetailId', pg_temp.fx(841),
      'estimateItemId', pg_temp.fx(871), 'assemblyId', pg_temp.fx(872), 'applicationId', pg_temp.fx(873),
      'snapshotId', pg_temp.fx(874), 'resolvedLotId', pg_temp.fx(204), 'placementMode', 'explicit',
      'estimateItemMapping', jsonb_build_object('source', 'generated_ouvrage_subdetail_review', 'mode', 'no_labor',
        'unitPriceHtCents', 500, 'hMo', 0, 'kFo', 1, 'kMo', 1, 'laborRoleId', null, 'laborRoleName', null,
        'laborRoleHourlyRateCents', null, 'totalDsCents', 500, 'nonLaborDsCents', 500, 'laborDsCents', 0,
        'costBreakdown', jsonb_build_array(jsonb_build_object('costType', 'material', 'componentCount', 1, 'quantity', 1,
          'dsCents', 500)), 'laborTrace', '[]'::jsonb),
      'componentProjections', jsonb_build_array(jsonb_build_object('componentId', pg_temp.fx(851), 'kFo', 1, 'kMo', 0,
        'hMo', 0, 'dsCents', 500)),
      'item', jsonb_build_object('item_type', 'line', 'parent_id', pg_temp.fx(204), 'title', 'Ouvrage fictif',
        'description', 'u', 'quantity', 1, 'unit_price_ht_cents', 500, 'k_fo', 1, 'h_mo', 0, 'k_mo', 1,
        'labor_role_id', null, 'source_provider', 'generated_ouvrage', 'source_file_name', null, 'source_page', null))),
    null, p_updates, '{"total_ht_cents":1300,"total_tax_cents":0,"total_ttc_cents":1300}'::jsonb,
    pg_temp.context(104), null);
  perform set_config('role', 'none', true);
  return response->>'ok';
exception when others then
  perform set_config('role', 'none', true);
  return sqlerrm;
end
$$;

select is(pg_temp.generate(jsonb_build_array(pg_temp.money(871, 650), pg_temp.money(321, 650))),
  'GENERATED_OUVRAGE_INVALID_INPUT', 'a tiered v1 generated ouvrage refuses a projection for a line of another version');
select is(pg_temp.generate(jsonb_build_array(pg_temp.money(331, 650))),
  'GENERATED_OUVRAGE_INVALID_INPUT', 'a tiered v1 generated ouvrage still requires the projection of the created line');
select is(pg_temp.generate(jsonb_build_array(pg_temp.money(871, 650), pg_temp.money(331, 650))),
  'true', 'a tiered v1 generated ouvrage re-tiers an existing line');
select results_eq(
  $$select id, line_total_ht_cents from public.estimate_items where version_id = pg_temp.fx(104) and item_type = 'line' order by id$$,
  $$values (pg_temp.fx(331), 650), (pg_temp.fx(871), 650)$$,
  'the existing line takes the projection sent with the generated ouvrage'
);

select * from finish();
rollback;
