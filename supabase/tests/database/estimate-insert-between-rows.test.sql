-- An ouvrage or a template inserted in the middle of an estimate: every following row makes room, on both engines, at the
-- root and in a section. The rows are created in the order of the estimate, the case that used to fail with 23505 on
-- estimate_items_root_position_unique and estimate_items_child_position_unique.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
values (
  '00000000-0000-0000-0000-000000000000', '29000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'estimate-insert-between-rows@example.test',
  crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
);
select set_config(
  'test.tenant_id',
  (select membership.tenant_id::text from public.tenant_memberships membership
   where membership.user_id = '29000000-0000-4000-8000-000000000001' limit 1),
  true
);

create temporary table insert_outcome (case_name text primary key, outcome text) on commit drop;
grant all on insert_outcome to authenticated;

-- One draft per engine: lots A to E, and sub-lots a to e in lot A.
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('29000000-0000-4000-8000-000000000010', current_setting('test.tenant_id')::uuid, '29000000-0000-4000-8000-000000000001', 'INS affaire');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth,
  currency, status, margin_mode, margin_multiplier, margin_bp, global_coefficient, discount_bp, discount_mode, tax_rate_bp,
  rounding_mode, rounding_step_cents, sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents,
  commercial_rounding_cents, total_ht_cents, total_tax_cents, total_ttc_cents)
values ('29000000-0000-4000-8000-000000000103', current_setting('test.tenant_id')::uuid, '29000000-0000-4000-8000-000000000010',
  1, 3, 3, 'EUR', 'draft', 'fixed', 1, 0, 1, 0, 'simple', 2000, 'none', 1, 1.3, 1.2, 0, 0, 0, 0, 0, 0);
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth, currency)
values ('29000000-0000-4000-8000-000000000101', current_setting('test.tenant_id')::uuid, '29000000-0000-4000-8000-000000000010',
  2, 1, 3, 'EUR');

do $rows$
declare
  engine integer;
  place integer;
begin
  foreach engine in array array[1, 3] loop
    perform set_config('miaouffrage.estimate_v3_writer',
      case when engine = 3 then '29000000-0000-4000-8000-000000000103' else '' end, true);
    for place in 1..5 loop
      insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
      values (format('29000000-0000-4000-8000-0000000%s1%s', lpad(engine::text, 3, '0'), place)::uuid,
        current_setting('test.tenant_id')::uuid, format('29000000-0000-4000-8000-00000000010%s', engine)::uuid,
        'section', place, chr(64 + place));
    end loop;
    for place in 1..5 loop
      insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title)
      values (format('29000000-0000-4000-8000-0000000%s2%s', lpad(engine::text, 3, '0'), place)::uuid,
        current_setting('test.tenant_id')::uuid, format('29000000-0000-4000-8000-00000000010%s', engine)::uuid,
        format('29000000-0000-4000-8000-0000000%s11', lpad(engine::text, 3, '0'))::uuid, 'section', place, chr(96 + place));
    end loop;
  end loop;
  perform set_config('miaouffrage.estimate_v3_writer', '', true);
end
$rows$;

-- The template has two roots with a gap between them, as when it is saved from an estimate whose lot was deleted.
insert into public.estimate_templates (id, tenant_id, created_by, name) values
  ('29000000-0000-4000-8000-000000000201', current_setting('test.tenant_id')::uuid, '29000000-0000-4000-8000-000000000001', 'INS modèle');
insert into public.estimate_template_items (tenant_id, template_id, item_type, position, title) values
  (current_setting('test.tenant_id')::uuid, '29000000-0000-4000-8000-000000000201', 'section', 2, 'M1'),
  (current_setting('test.tenant_id')::uuid, '29000000-0000-4000-8000-000000000201', 'section', 6, 'M2');
insert into public.estimate_assemblies (id, tenant_id, created_by, name) values
  ('29000000-0000-4000-8000-000000000301', current_setting('test.tenant_id')::uuid, '29000000-0000-4000-8000-000000000001', 'O');
insert into public.estimate_assembly_items (tenant_id, assembly_id, title, unit, default_quantity, h_mo, position, cost_type, unit_cost_ht_cents)
values (current_setting('test.tenant_id')::uuid, '29000000-0000-4000-8000-000000000301', 'tube', 'u', 1, 0, 1, 'material', 500);

select set_config('request.jwt.claim.sub', '29000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  jsonb_build_object('sub', '29000000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
set local role authenticated;

-- Each engine takes the ouvrage, then the template, after lot B, then both after sub-lot b.
do $insertions$
declare
  engine integer;
  level integer;
  target_version uuid;
  anchor uuid;
begin
  foreach engine in array array[1, 3] loop
    target_version := format('29000000-0000-4000-8000-00000000010%s', engine)::uuid;
    foreach level in array array[1, 2] loop
      anchor := format('29000000-0000-4000-8000-0000000%s%s2', lpad(engine::text, 3, '0'), level)::uuid;
      begin
        perform public.insert_estimate_assembly_into_version(target_version, '29000000-0000-4000-8000-000000000301', anchor);
        insert into insert_outcome values (format('v%s level %s ouvrage', engine, level), 'ok');
      exception when others then
        insert into insert_outcome values (format('v%s level %s ouvrage', engine, level), sqlstate || ' ' || sqlerrm);
      end;
      begin
        perform public.insert_estimate_template_into_version(target_version, '29000000-0000-4000-8000-000000000201', anchor);
        insert into insert_outcome values (format('v%s level %s template', engine, level), 'ok');
      exception when others then
        insert into insert_outcome values (format('v%s level %s template', engine, level), sqlstate || ' ' || sqlerrm);
      end;
    end loop;
  end loop;
end
$insertions$;

reset role;

select results_eq(
  $$select case_name, outcome from insert_outcome order by case_name$$,
  $$select format('v%s level %s %s', engine, level, kind), 'ok'
    from unnest(array[1, 3]) engine, unnest(array[1, 2]) level, unnest(array['ouvrage', 'template']) kind order by 1$$,
  'an ouvrage and a template go in with three rows after the insertion point, at the root and in a section, on both engines'
);
select results_eq(
  $$select version.calc_engine_version::integer, item.parent_id is null, string_agg(item.title || item.position, ' ' order by item.position)
    from public.estimate_items item join public.estimate_versions version on version.id = item.version_id
    where item.version_id in ('29000000-0000-4000-8000-000000000101', '29000000-0000-4000-8000-000000000103')
      and (item.parent_id is null or item.parent_id in ('29000000-0000-4000-8000-000000000111', '29000000-0000-4000-8000-000000000311'))
    group by 1, 2 order by 1, 2 desc$$,
  $$values (1, true, 'A1 B2 M13 M24 O5 C6 D7 E8'), (1, false, 'a1 b2 M13 M24 O5 c6 d7 e8'),
    (3, true, 'A1 B2 M13 M24 O5 C6 D7 E8'), (3, false, 'a1 b2 M13 M24 O5 c6 d7 e8')$$,
  'the rows follow the insertion in their order, each in its own place, and those before it have not moved'
);

select * from finish();
rollback;
