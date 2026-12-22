-- Copying a version replays the per-line effects of its items in one pass (content revision, audit, hierarchy depth)
-- instead of firing four triggers per line: about 2 000 lines took more than 4 s.
-- Isolation: the number of version updates, the audit rows and the verdict of each hierarchy rule are not observable
-- from a journey. The replay must give the verdict of validate_estimate_item_hierarchy_depth on every tree.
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
  '00000000-0000-0000-0000-000000000000', '16430000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'estimate-version-copy@example.test',
  crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
);
update public.tenant_memberships set role = 'engineer'::public.tenant_role
where user_id = '16430000-0000-4000-8000-000000000001';
select set_config('test.tenant_id',
  (select membership.tenant_id::text from public.tenant_memberships membership
   where membership.user_id = '16430000-0000-4000-8000-000000000001' limit 1), true);
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('16430000-0000-4000-8000-000000000010', current_setting('test.tenant_id')::uuid,
   '16430000-0000-4000-8000-000000000001', 'EVC16 affaire');
insert into public.products (id, tenant_id, reference, designation, unit, unit_price_cents, created_by)
values ('16430000-0000-4000-8000-000000000020', current_setting('test.tenant_id')::uuid, 'EVC16', 'Article', 'u', 0,
  '16430000-0000-4000-8000-000000000001');

-- A tree is one letter per level: c = chapter, k = ouvrage, l = line. Each item is the only child of the previous one.
create function pg_temp.evc16_tree(p_version uuid, p_tree text) returns uuid[] language plpgsql as $$
declare
  ids uuid[] := array(select gen_random_uuid() from generate_series(1, length(p_tree)));
  kind text;
  zero integer;
begin
  for level in 1..length(p_tree) loop
    kind := substr(p_tree, level, 1);
    zero := case when kind = 'l' then 0 end;
    insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, source_metadata,
      quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, h_mo_per_unit, pu_ht_cents,
      line_total_ht_cents, line_tax_cents, line_total_ttc_cents, unit_code)
    values (ids[level], current_setting('test.tenant_id')::uuid, p_version, case when level > 1 then ids[level - 1] end,
      (case when kind = 'l' then 'line' else 'section' end)::public.estimate_item_type, 1, kind || level,
      case when kind = 'k' then '{"kit_metier":true}'::jsonb else '{}'::jsonb end,
      zero + 1, zero, zero, zero + 1, zero, zero + 1, case when p_version::text like '%203' then zero end, zero,
      zero, zero, zero, case when kind = 'l' and p_version::text like '%203' then 'u' end);
  end loop;
  return ids;
end
$$;
create function pg_temp.evc16_version(p_id uuid, p_number integer, p_engine integer) returns void language sql as $$
  insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth,
    sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents)
  select p_id, current_setting('test.tenant_id')::uuid, '16430000-0000-4000-8000-000000000010', p_number, p_engine, 3,
    v3.one, v3.one, v3.zero, v3.zero, v3.zero
  from (select case when p_engine = 3 then 1 end as one, case when p_engine = 3 then 0 end as zero) v3
$$;

-- 1. Same verdict as the per-line trigger, tree by tree (three chapter levels allowed).
select pg_temp.evc16_version('16430000-0000-4000-8000-000000000101', 1, 1);
create function pg_temp.evc16_verdict(p_tree text, p_replayed boolean) returns text language plpgsql as $$
declare
  ids uuid[];
  verdict text := 'ok';
begin
  begin
    if p_replayed then
      perform set_config('miaouffrage.estimate_creation_atomic', '16430000-0000-4000-8000-000000000101', true);
    end if;
    ids := pg_temp.evc16_tree('16430000-0000-4000-8000-000000000101', p_tree);
    if p_replayed then
      perform public.estimate_creation_replay_item_effects_for_writer('16430000-0000-4000-8000-000000000101', ids);
    end if;
    raise exception 'EVC16_UNDO';
  exception when others then
    if sqlerrm <> 'EVC16_UNDO' then verdict := sqlerrm; end if;
  end;
  return verdict;
end
$$;
create temporary table evc16_case (tree text primary key, expected text not null) on commit drop;
insert into evc16_case values
  ('cccl', 'ok'),
  ('ccckl', 'ok'),
  ('ccckkkl', 'ok'),
  ('kkkkl', 'ok'),
  ('cccc', 'Profondeur de section depassee (max 3).'),
  ('ccckc', 'Profondeur de section depassee (max 3).'),
  ('ckkkkl', 'Un ouvrage est limité à trois niveaux de composition.'),
  ('ccckkkk', 'Un ouvrage est limité à trois niveaux de composition.'),
  ('kkkkk', 'Un ouvrage est limité à trois niveaux de composition.'),
  ('kkkkc', 'Un ouvrage est limité à trois niveaux de composition.'),
  ('l', 'Une ligne doit etre rattachee a une section.'),
  ('clc', 'Le parent doit etre une section.');
select is(pg_temp.evc16_verdict(tree, false), expected, 'per-line trigger: ' || tree) from evc16_case order by tree;
select is(pg_temp.evc16_verdict(tree, true), expected, 'replayed in one pass: ' || tree) from evc16_case order by tree;

-- 2. The copy: engines v1 (historical) and v3, ouvrages nested three times under the last chapter level, one line with a product.
create function pg_temp.evc16_version_updates() returns bigint language sql as $$
  select coalesce(sum(t.n_tup_upd), 0)::bigint from pg_stat_xact_user_tables t
  where t.schemaname = 'public' and t.relname = 'estimate_versions'
$$;
create temporary table evc16_copy (engine integer primary key, source_id uuid, copy_id uuid, updates bigint) on commit drop;
create function pg_temp.evc16_copy_of(p_engine integer) returns void language plpgsql as $$
declare
  source_version uuid := ('16430000-0000-4000-8000-00000000020' || p_engine)::uuid;
  copied uuid;
  before_updates bigint;
begin
  perform pg_temp.evc16_version(source_version, 10 + p_engine, p_engine);
  perform set_config('miaouffrage.estimate_v3_writer', case when p_engine = 3 then source_version::text else '' end, true);
  perform pg_temp.evc16_tree(source_version, 'ccckkkl');
  update public.estimate_items set product_id = '16430000-0000-4000-8000-000000000020'
  where version_id = source_version and item_type = 'line';
  perform set_config('miaouffrage.estimate_v3_writer', '', true);
  before_updates := pg_temp.evc16_version_updates();
  perform set_config('request.jwt.claims', '{"sub":"16430000-0000-4000-8000-000000000001","role":"authenticated"}', true);
  perform set_config('role', 'authenticated', true);
  copied := public.duplicate_estimate_version(source_version, false);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  insert into evc16_copy values (p_engine, source_version, copied, pg_temp.evc16_version_updates() - before_updates);
end
$$;
select lives_ok(format('select pg_temp.evc16_copy_of(%s)', engine),
  format('engine v%s: ouvrages nested three times under the third chapter level are copied', engine))
from unnest(array[1, 3]) as engine;

select results_eq(
  $$select copy.engine, item.item_type::text, item.title, item.product_id, item.source_metadata, parent.title
    from evc16_copy copy join public.estimate_items item on item.version_id = copy.copy_id
    left join public.estimate_items parent on parent.id = item.parent_id and parent.version_id = item.version_id order by 1, 3$$,
  $$select copy.engine, item.item_type::text, item.title, item.product_id, item.source_metadata, parent.title
    from evc16_copy copy join public.estimate_items item on item.version_id = copy.source_id
    left join public.estimate_items parent on parent.id = item.parent_id order by 1, 3$$,
  'the copy keeps the tree, the ouvrages and the product of the line');

-- A v3 line is copied with its product; an older one receives it in a second write, which bumps the revision once more.
select results_eq(
  $$select copy.engine, copy.updates, version.content_revision - 1 from evc16_copy copy
    join public.estimate_versions version on version.id = copy.copy_id order by 1$$,
  $$values (1, 2::bigint, 8::bigint), (3, 1, 7)$$,
  'the version is updated once for all its lines and still counts one revision per line');

select results_eq(
  $$select copy.engine, log.table_name, log.action, count(*), count(distinct log.record_id),
      bool_and(log.user_id = '16430000-0000-4000-8000-000000000001')
    from evc16_copy copy join public.audit_logs log on log.estimate_version_id = copy.copy_id
    where log.action = 'INSERT' and log.table_name = 'estimate_items' group by 1, 2, 3 order by 1$$,
  $$values (1, 'estimate_items', 'INSERT', 7::bigint, 7::bigint, true), (3, 'estimate_items', 'INSERT', 7, 7, true)$$,
  'each copied item keeps its audit row, under the user who copied');

select is(coalesce(current_setting('miaouffrage.estimate_creation_atomic', true), ''), '',
  'the session contract is closed after the copy');

select * from finish();
rollback;
