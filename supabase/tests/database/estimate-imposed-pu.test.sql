-- PU imposé d'une ligne du moteur 3 (migration 20261208025932_estimate_imposed_pu.sql) :
-- - estimate_items.imposed_pu_ht_cents, entier > 0, seulement sur une ligne, réservé au moteur 3 ;
-- - le jumeau SQL (private.estimate_v3_line) prend PU = PU imposé, brut = ⌈Q × PU⌋, garde le déboursé, répartit le
--   brut FO/MO au prorata des parts calculées, sinon en MO avec des heures par unité, sinon en FO ;
-- - D12 (estimate_v3_assert_draft) vérifie le PU imposé ; le lot l'écrit et l'efface ; l'écrivain SQL
--   (estimate_v3_complete_entry_for_writer) le garde ; la duplication de version le recopie ;
-- - l'API de données ne l'écrit pas sur une v3.
-- Le calcul TS est vérifié par src/lib/estimates/engine-v3/imposed-pu.test.ts et la parité TS/SQL
-- (npm run engine:v3:parity) ; ce fichier couvre ce qu'un parcours n'observe pas (contrainte, gardes, écrivains).
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Sonde : exécute les instructions puis l'action, et annule toujours ses écritures.
create function pg_temp.ip_probe(p_statements text[], p_action text default null)
returns text
language plpgsql
as $probe$
declare
  probe_statement text;
  action_result text;
begin
  begin
    foreach probe_statement in array coalesce(p_statements, '{}'::text[]) loop
      execute probe_statement;
    end loop;
    if p_action is not null then
      execute p_action into action_result;
    end if;
    raise exception using errcode = 'P0001', message = 'IP_PROBE_ROLLBACK';
  exception when others then
    if sqlerrm = 'IP_PROBE_ROLLBACK' then
      return 'ok' || coalesce(':' || action_result, '');
    end if;
    return sqlstate || ' ' || sqlerrm;
  end;
end;
$probe$;

-- ---------------------------------------------------------------------------
-- Jumeau SQL d'une ligne : PU, brut, déboursé et répartition FO/MO.
-- ---------------------------------------------------------------------------
create function pg_temp.ip_line(p_extra jsonb, p_params jsonb default '{}'::jsonb)
returns jsonb
language sql
immutable
as $$
  select private.estimate_v3_line(
    jsonb_build_object('id', '68300000-0000-4000-8000-0000000000a1', 'item_type', 'line', 'parent_id', null,
      'pricing_status', 'priced', 'tax_rate_bp', 2000, 'unit_code', 'ml', 'quantity', 1, 'unit_price_ht_cents', 0,
      'k_fo', 1, 'fo_provision', 1, 'h_mo_majoration', 1, 'k_mo', 1, 'labor_rate_cents', 0) || p_extra,
    jsonb_build_object('sale_coefficient_fo', 1, 'sale_coefficient_mo', 1, 'discount_amount_cents', null,
      'discount_bp', 0, 'rounding_mode', 'none', 'rounding_step_cents', 1, 'reverse_charge', false,
      'labor_split_enabled', false) || p_params)
$$;

create function pg_temp.ip_amounts(p_line jsonb)
returns text
language sql
immutable
as $$
  select concat_ws(':', coalesce(p_line ->> 'pu_ht_cents', 'null'), p_line ->> 'gross_ht_cents',
    p_line ->> 'gross_fo_ht_cents', p_line ->> 'gross_mo_ht_cents', p_line ->> 'gross_mo_atelier_ht_cents',
    p_line ->> 'gross_mo_chantier_ht_cents', p_line ->> 'cost_ht_cents')
$$;

select is(
  array[
    -- Q 12,5 ml, PR 5 708 c × K FO 1,25 = PU calculé 7 135 c ; vendu 5 666 c : brut 70 825, déboursé 89 188.
    pg_temp.ip_amounts(pg_temp.ip_line('{"quantity":12.5,"unit_price_ht_cents":5708,"k_fo":1.25}')),
    pg_temp.ip_amounts(pg_temp.ip_line('{"quantity":12.5,"unit_price_ht_cents":5708,"k_fo":1.25,"imposed_pu_ht_cents":5666}')),
    -- FO 1 000 c et MO 1 h × 3 000 c : PU 4 000 ; imposé 2 000 → 500 FO, 1 500 MO.
    pg_temp.ip_amounts(pg_temp.ip_line('{"unit_price_ht_cents":1000,"h_mo_per_unit":1,"labor_rate_cents":3000,"imposed_pu_ht_cents":2000}')),
    -- Aucune part calculée : en MO avec des heures (taux absent), en FO sans heure.
    pg_temp.ip_amounts(pg_temp.ip_line('{"quantity":2,"h_mo_per_unit":1.5,"imposed_pu_ht_cents":4500}')),
    pg_temp.ip_amounts(pg_temp.ip_line('{"quantity":2,"imposed_pu_ht_cents":4500}')),
    -- Ventilation : atelier et chantier par leurs heures quand aucun taux n'est saisi.
    pg_temp.ip_amounts(pg_temp.ip_line('{"h_mo_atelier_per_unit":1,"h_mo_chantier_per_unit":3,"imposed_pu_ht_cents":1000}',
      '{"labor_split_enabled":true}')),
    -- Un coefficient de vente ne change pas un PU imposé (mais change le PU calculé).
    pg_temp.ip_amounts(pg_temp.ip_line('{"unit_price_ht_cents":1000,"imposed_pu_ht_cents":1500}', '{"sale_coefficient_fo":2}')),
    pg_temp.ip_amounts(pg_temp.ip_line('{"unit_price_ht_cents":1000}', '{"sale_coefficient_fo":2}')),
    -- Hors « Chiffrée », le PU imposé est ignoré.
    pg_temp.ip_amounts(pg_temp.ip_line('{"pricing_status":"included","imposed_pu_ht_cents":1500}'))
  ],
  array[
    '7135:89188:89188:0:0:0:89188',
    '5666:70825:70825:0:0:0:89188',
    '2000:2000:500:1500:0:1500:4000',
    '4500:9000:0:9000:0:9000:0',
    '4500:9000:9000:0:0:0:0',
    '1000:1000:0:1000:250:750:0',
    '1500:1500:1500:0:0:0:1000',
    '2000:2000:2000:0:0:0:1000',
    'null:0:0:0:0:0:0'
  ],
  'the SQL engine sells at the imposed PU, keeps the cost, and splits FO/MO by the computed parts or the fallback'
);

select is(
  array[
    pg_temp.ip_probe(null, $a$select pg_temp.ip_line('{"imposed_pu_ht_cents":0}')::text$a$),
    pg_temp.ip_probe(null, $a$select pg_temp.ip_line('{"imposed_pu_ht_cents":12.5}')::text$a$),
    pg_temp.ip_probe(null, $a$select pg_temp.ip_line('{"imposed_pu_ht_cents":-1}')::text$a$),
    pg_temp.ip_probe(null, $a$select pg_temp.ip_line('{"imposed_pu_ht_cents":"5666"}')::text$a$),
    pg_temp.ip_probe(null, $a$select pg_temp.ip_line('{"quantity":1000,"imposed_pu_ht_cents":2147483647}')::text$a$)
  ],
  array[
    '22023 ESTIMATE_V3_INPUT_INVALID',
    '22023 ESTIMATE_V3_INPUT_INVALID',
    '22023 ESTIMATE_V3_INPUT_INVALID',
    '22023 ESTIMATE_V3_INPUT_INVALID',
    '22003 ESTIMATE_AMOUNT_OVERFLOW'
  ],
  'an imposed PU is a whole number of cents of at least 1, and its gross stays a PostgreSQL integer'
);

-- ---------------------------------------------------------------------------
-- Fixture : un ingénieur, son entreprise, une affaire, une v3 brouillon (...110, coefficients 1, TVA 20 %).
-- ---------------------------------------------------------------------------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
values
  ('00000000-0000-0000-0000-000000000000', '68300000-0000-4000-8000-000000000001',
   'authenticated', 'authenticated', 'estimate-imposed-pu@example.test',
   crypt('test-password', gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '');
update public.tenant_memberships set role = 'engineer'::public.tenant_role
where user_id = '68300000-0000-4000-8000-000000000001';
select set_config('test.tenant_id',
  (select membership.tenant_id::text from public.tenant_memberships membership
   where membership.user_id = '68300000-0000-4000-8000-000000000001' limit 1), true);

insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('68300000-0000-4000-8000-000000000010', current_setting('test.tenant_id')::uuid,
   '68300000-0000-4000-8000-000000000001', 'Affaire PU imposé');

select set_config('role', 'service_role', true);
select public.set_tenant_calc_policy(p_tenant_id => current_setting('test.tenant_id')::uuid,
  p_new_estimate_calc_engine => 3::smallint, p_default_sale_coefficient_fo => 1, p_default_sale_coefficient_mo => 1,
  p_allowed_tax_rates_bp => null, p_change_reason => 'PU imposé', p_actor_user_id => '68300000-0000-4000-8000-000000000001');
select set_config('role', 'none', true);

create function pg_temp.ip_item(p_index integer)
returns uuid
language sql
immutable
as $$
  select ('68300000-0000-4000-8001-00000000011' || p_index::text)::uuid
$$;

-- Deux lignes chiffrées à 0 € (prix 0, aucune heure) sous une section : L1 Q 2, L2 Q 1.
create function pg_temp.ip_create()
returns text
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  perform public.persist_estimate_creation_atomic(current_setting('test.tenant_id')::uuid,
    '68300000-0000-4000-8000-000000000001', '68300000-0000-4000-8000-000000000010', null,
    jsonb_build_object('id', '68300000-0000-4000-8000-000000000110', 'title', 'PU imposé', 'date_devis', '2026-12-08',
      'validite_jours', 30, 'margin_multiplier', 1, 'margin_mode', 'fixed', 'currency', 'EUR', 'margin_bp', 0,
      'discount_bp', 0, 'discount_amount_cents', null, 'discount_mode', 'simple', 'discount_steps', '[]'::jsonb,
      'global_coefficient', 1, 'tax_rate_bp', 2000, 'rounding_mode', 'none', 'rounding_step_cents', 1,
      'max_section_depth', 3, 'contractor_role', 'principal', 'calc_engine_version', 3, 'total_ht_cents', 0,
      'total_tax_cents', 0, 'total_ttc_cents', 0, 'sale_coefficient_fo', 1, 'sale_coefficient_mo', 1,
      'gross_ht_cents', 0, 'discount_applied_cents', 0, 'commercial_rounding_cents', 0),
    jsonb_build_array(
      jsonb_build_object('id', pg_temp.ip_item(0), 'parent_id', null, 'item_type', 'section', 'position', 1, 'title', 'Lot'),
      jsonb_build_object('id', pg_temp.ip_item(1), 'parent_id', pg_temp.ip_item(0), 'item_type', 'line', 'position', 1,
        'title', 'L1', 'quantity', 2, 'unit_price_ht_cents', 0, 'tax_rate_bp', 2000, 'k_fo', 1, 'h_mo_per_unit', 0,
        'h_mo_majoration', 1, 'k_mo', 1, 'unit_code', 'u', 'pricing_status', 'priced', 'pu_ht_cents', 0,
        'line_total_ht_cents', 0, 'line_tax_cents', 0, 'line_total_ttc_cents', 0),
      jsonb_build_object('id', pg_temp.ip_item(2), 'parent_id', pg_temp.ip_item(0), 'item_type', 'line', 'position', 2,
        'title', 'L2', 'quantity', 1, 'unit_price_ht_cents', 0, 'tax_rate_bp', 2000, 'k_fo', 1, 'h_mo_per_unit', 0,
        'h_mo_majoration', 1, 'k_mo', 1, 'unit_code', 'u', 'pricing_status', 'priced', 'pu_ht_cents', 0,
        'line_total_ht_cents', 0, 'line_tax_cents', 0, 'line_total_ttc_cents', 0)
    ), null);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return 'ok';
exception when others then
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return sqlstate || ' ' || sqlerrm;
end
$$;
select is(pg_temp.ip_create(), 'ok', 'fixture: a v3 draft with two lines at 0 €');

insert into public.draft_locks (version_id, user_id, tenant_id, expires_at, session_id) values
  ('68300000-0000-4000-8000-000000000110', '68300000-0000-4000-8000-000000000001',
   current_setting('test.tenant_id')::uuid, statement_timestamp() + interval '30 minutes',
   '68300000-0000-4000-8000-000000000403');

-- Lot de l'ingénieur sous son verrou, avec la projection donnée : L1 (PU, HT) puis L2 à 0, TVA 20 %.
create function pg_temp.ip_batch(p_operations jsonb, p_l1_pu integer, p_l1_ht integer)
returns text
language plpgsql
as $$
declare
  l1_tax integer := div(2 * p_l1_ht * 2000 + 10000, 20000)::integer;
  response jsonb;
begin
  -- Le lot écrit sa projection par public.bulk_update_estimate_items, dont la table temporaire vit jusqu'au commit :
  -- ce fichier est une seule transaction.
  drop table if exists pg_temp._estimate_item_bulk_snapshot;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', '68300000-0000-4000-8000-000000000001', true);
  response := public.commit_estimate_batch('68300000-0000-4000-8000-000000000110', gen_random_uuid(),
    (select updated_at from public.estimate_versions where id = '68300000-0000-4000-8000-000000000110'),
    '68300000-0000-4000-8000-000000000403', p_operations,
    '[]'::jsonb,
    jsonb_build_array(
      jsonb_build_object('id', pg_temp.ip_item(1), 'pu_ht_cents', p_l1_pu, 'line_total_ht_cents', p_l1_ht,
        'line_tax_cents', l1_tax, 'line_total_ttc_cents', p_l1_ht + l1_tax),
      jsonb_build_object('id', pg_temp.ip_item(2), 'pu_ht_cents', 0, 'line_total_ht_cents', 0,
        'line_tax_cents', 0, 'line_total_ttc_cents', 0)),
    jsonb_build_object('total_ht_cents', p_l1_ht, 'total_tax_cents', l1_tax, 'total_ttc_cents', p_l1_ht + l1_tax,
      'gross_ht_cents', p_l1_ht, 'discount_applied_cents', 0, 'commercial_rounding_cents', 0),
    '{"labor_roles":[],"margin_tiers":[],"labor_split_flag":null}'::jsonb, null);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  if (response ->> 'committed')::boolean then return 'ok'; end if;
  return 'refused ' || coalesce((select result ->> 'code' from jsonb_array_elements(response -> 'results') result
    where result ->> 'status' = 'error' limit 1), '?');
exception when others then
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claim.sub', '', true);
  return sqlstate || ' ' || sqlerrm;
end
$$;

create function pg_temp.ip_update(p_index integer, p_data jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_array(jsonb_build_object('op', 'update', 'id', pg_temp.ip_item(p_index), 'data', p_data))
$$;

-- L1 : PU imposé:PU stocké:HT:TVA ; puis le pied HT:TVA:TTC.
create function pg_temp.ip_state()
returns text
language sql
stable
as $$
  select concat_ws('|',
    (select concat_ws(':', coalesce(item.imposed_pu_ht_cents::text, '-'), item.pu_ht_cents, item.line_total_ht_cents,
        item.line_tax_cents)
     from public.estimate_items item where item.id = pg_temp.ip_item(1)),
    (select concat_ws(':', version.total_ht_cents, version.total_tax_cents, version.total_ttc_cents)
     from public.estimate_versions version where version.id = '68300000-0000-4000-8000-000000000110'))
$$;

-- ---------------------------------------------------------------------------
-- Le lot écrit le PU imposé ; D12 refuse une projection qui garde le PU calculé.
-- ---------------------------------------------------------------------------
select is(
  array[
    pg_temp.ip_batch(pg_temp.ip_update(1, '{"imposed_pu_ht_cents":5666}'), 0, 0),
    pg_temp.ip_batch(pg_temp.ip_update(1, '{"imposed_pu_ht_cents":0}'), 0, 0),
    pg_temp.ip_batch(pg_temp.ip_update(1, '{"imposed_pu_ht_cents":56.66}'), 0, 0),
    pg_temp.ip_batch(pg_temp.ip_update(1, '{"imposed_pu_ht_cents":"5666"}'), 0, 0),
    pg_temp.ip_batch(pg_temp.ip_update(0, '{"imposed_pu_ht_cents":5666}'), 0, 0)
  ],
  array[
    '22023 ESTIMATE_BATCH_PROJECTION_MISMATCH',
    '22023 ESTIMATE_BATCH_INVALID_INPUT',
    '22023 ESTIMATE_BATCH_INVALID_INPUT',
    '22023 ESTIMATE_BATCH_INVALID_INPUT',
    'refused ESTIMATE_BATCH_INVALID_INPUT'
  ],
  'a projection at the computed PU is refused once a PU is imposed; 0, cents fractions, text and a section are refused'
);

select is(
  pg_temp.ip_batch(pg_temp.ip_update(1, '{"imposed_pu_ht_cents":5666}'), 5666, 11332),
  'ok',
  'the batch writes an imposed PU with its projection (Q 2 × 56,66 €)'
);
select is(pg_temp.ip_state(), '5666:5666:11332:2266|11332:2266:13598', 'the line and the footer follow the imposed PU');

-- La création unitaire (annulation d'une suppression hors lot) recrée une ligne à son PU imposé ; un PU imposé
-- illisible y est refusé par son nom.
create function pg_temp.ip_atomic(p_item jsonb)
returns text
language sql
as $$
  select pg_temp.ip_probe(array[
    'drop table if exists pg_temp._estimate_item_bulk_snapshot',
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', '68300000-0000-4000-8000-000000000001', true)$s$,
    format($s$select public.atomic_create_estimate_item('68300000-0000-4000-8000-000000000110', %L::jsonb,
      jsonb_build_array(
        jsonb_build_object('id', %L, 'pu_ht_cents', 5666, 'line_total_ht_cents', 11332, 'line_tax_cents', 2266, 'line_total_ttc_cents', 13598),
        jsonb_build_object('id', %L, 'pu_ht_cents', 0, 'line_total_ht_cents', 0, 'line_tax_cents', 0, 'line_total_ttc_cents', 0),
        jsonb_build_object('id', %L, 'pu_ht_cents', 1000, 'line_total_ht_cents', 1000, 'line_tax_cents', 200, 'line_total_ttc_cents', 1200)),
      '{"total_ht_cents":12332,"total_tax_cents":2466,"total_ttc_cents":14798,"gross_ht_cents":12332,"discount_applied_cents":0,"commercial_rounding_cents":0}'::jsonb,
      (select updated_at from public.estimate_versions where id = '68300000-0000-4000-8000-000000000110'),
      '68300000-0000-4000-8000-000000000403',
      '{"labor_roles":[],"margin_tiers":[],"labor_split_flag":null}'::jsonb)$s$,
      p_item, pg_temp.ip_item(1), pg_temp.ip_item(2), pg_temp.ip_item(3)),
    'reset role'
  ], format('select concat_ws(%L, imposed_pu_ht_cents, pu_ht_cents, line_total_ht_cents) from public.estimate_items where id = %L',
    ':', pg_temp.ip_item(3)))
$$;

create function pg_temp.ip_new_line(p_imposed jsonb, p_type text default 'line')
returns jsonb
language sql
as $$
  select case when p_type = 'line' then jsonb_build_object('id', pg_temp.ip_item(3), 'parent_id', pg_temp.ip_item(0),
      'item_type', 'line', 'position', 3, 'title', 'L3', 'quantity', 1, 'unit_price_ht_cents', 0, 'tax_rate_bp', 2000,
      'k_fo', 1, 'h_mo_per_unit', 0, 'unit_code', 'u', 'pricing_status', 'priced', 'imposed_pu_ht_cents', p_imposed)
    else jsonb_build_object('id', pg_temp.ip_item(3), 'parent_id', null, 'item_type', 'section', 'position', 3,
      'title', 'S3', 'imposed_pu_ht_cents', p_imposed) end
$$;

select is(
  array[
    pg_temp.ip_atomic(pg_temp.ip_new_line('1000')),
    pg_temp.ip_atomic(pg_temp.ip_new_line('0')),
    pg_temp.ip_atomic(pg_temp.ip_new_line('12.5')),
    pg_temp.ip_atomic(pg_temp.ip_new_line('"1000"')),
    pg_temp.ip_atomic(pg_temp.ip_new_line('1000', 'section'))
  ],
  array[
    'ok:1000:1000:1000',
    '22023 ESTIMATE_CREATE_INVALID_INPUT',
    '22023 ESTIMATE_CREATE_INVALID_INPUT',
    '22023 ESTIMATE_CREATE_INVALID_INPUT',
    '22023 ESTIMATE_CREATE_INVALID_INPUT'
  ],
  'the single-item creation writes an imposed PU checked by the SQL engine, and refuses an unreadable one by name'
);

-- ---------------------------------------------------------------------------
-- Écriture directe (API de données) et contrat d'écrivain.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.ip_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', '68300000-0000-4000-8000-000000000001', true)$s$,
    format('update public.estimate_items set imposed_pu_ht_cents = 100 where id = %L', pg_temp.ip_item(2))
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'on a v3 draft, the Data API does not write an imposed PU'
);

select is(
  array[
    -- L'écrivain SQL (envoi du métré) change la quantité puis complète les montants : le PU imposé reste.
    pg_temp.ip_probe(array[
      $s$select set_config('miaouffrage.estimate_v3_writer', '68300000-0000-4000-8000-000000000110', true)$s$,
      format('update public.estimate_items set quantity = 3 where id = %L', pg_temp.ip_item(1)),
      $s$select public.estimate_v3_complete_entry_for_writer('68300000-0000-4000-8000-000000000110', '{}'::uuid[])$s$
    ], 'select pg_temp.ip_state()'),
    -- Une section ne porte pas de PU imposé (CHECK).
    pg_temp.ip_probe(array[
      $s$select set_config('miaouffrage.estimate_v3_writer', '68300000-0000-4000-8000-000000000110', true)$s$,
      format('update public.estimate_items set imposed_pu_ht_cents = 100 where id = %L', pg_temp.ip_item(0))
    ])
  ],
  array[
    'ok:5666:5666:16998:3400|16998:3400:20398',
    '23514 new row for relation "estimate_items" violates check constraint "estimate_items_imposed_pu_check"'
  ],
  'the SQL writer keeps the imposed PU when the quantity changes; a section never carries one'
);

-- ---------------------------------------------------------------------------
-- Duplication : la nouvelle version garde le PU imposé.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.ip_probe(
    array[
      'set local role authenticated',
      $s$select set_config('request.jwt.claim.sub', '68300000-0000-4000-8000-000000000001', true)$s$,
      $s$select set_config('ip_test.duplicate_id',
         public.duplicate_estimate_version('68300000-0000-4000-8000-000000000110', false)::text, true)$s$,
      'reset role'
    ],
    $a$select string_agg(concat_ws(':', item.title, coalesce(item.imposed_pu_ht_cents::text, '-'), item.pu_ht_cents), ','
         order by item.title)
       from public.estimate_items item
       where item.version_id = current_setting('ip_test.duplicate_id')::uuid and item.item_type = 'line'$a$
  ),
  'ok:L1:5666:5666,L2:-:0',
  'a duplicated version copies the imposed PU of each line'
);

-- ---------------------------------------------------------------------------
-- Une ligne qui quitte « Chiffrée » perd son PU imposé, quel que soit l'écrivain : il ne revient pas caché.
-- ---------------------------------------------------------------------------
-- L'écrivain SQL du métré classe une ligne sans unité par la mention de sa désignation (« Inclus ») : elle quitte
-- « Chiffrée » et perd son PU imposé, comme par le lot.
select is(
  pg_temp.ip_probe(array[
    $s$select set_config('miaouffrage.estimate_v3_writer', '68300000-0000-4000-8000-000000000110', true)$s$,
    format($s$update public.estimate_items set unit_code = null, description = 'Inclus' where id = %L$s$, pg_temp.ip_item(1)),
    format($s$select public.estimate_v3_complete_entry_for_writer('68300000-0000-4000-8000-000000000110', array[%L]::uuid[])$s$,
      pg_temp.ip_item(1))
  ], format('select concat_ws(%L, pricing_status, coalesce(imposed_pu_ht_cents::text, %L), coalesce(pu_ht_cents::text, %L), line_total_ht_cents) from public.estimate_items where id = %L',
    ':', '-', '-', pg_temp.ip_item(1))),
  'ok:included:-:-:0',
  'the takeoff writer that classifies a line « Inclus » drops its imposed PU'
);
select is(
  pg_temp.ip_probe(array[
    $s$select set_config('miaouffrage.estimate_v3_writer', '68300000-0000-4000-8000-000000000110', true)$s$,
    format($s$update public.estimate_items set pricing_status = 'included', pu_ht_cents = null where id = %L$s$, pg_temp.ip_item(1)),
    format($s$update public.estimate_items set pricing_status = 'priced', pu_ht_cents = 0 where id = %L$s$, pg_temp.ip_item(1))
  ], format('select coalesce(imposed_pu_ht_cents::text, %L) from public.estimate_items where id = %L', '-', pg_temp.ip_item(1))),
  'ok:-',
  'a line moved to « Inclus » drops its imposed PU, and priced again it is back at its computed PU'
);

-- ---------------------------------------------------------------------------
-- Effacer le PU imposé revient au PU calculé.
-- ---------------------------------------------------------------------------
select is(
  array[
    pg_temp.ip_batch(pg_temp.ip_update(1, '{"imposed_pu_ht_cents":null}'), 5666, 11332),
    pg_temp.ip_batch(pg_temp.ip_update(1, '{"imposed_pu_ht_cents":null}'), 0, 0)
  ],
  array['22023 ESTIMATE_BATCH_PROJECTION_MISMATCH', 'ok'],
  'clearing the imposed PU needs the computed projection again'
);
select is(pg_temp.ip_state(), '-:0:0:0|0:0:0', 'without an imposed PU, the line is back at its computed PU');

-- ---------------------------------------------------------------------------
-- Moteur historique : la colonne est réservée au moteur 3.
-- ---------------------------------------------------------------------------
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, title)
values ('68300000-0000-4000-8000-000000000120', current_setting('test.tenant_id')::uuid,
  '68300000-0000-4000-8000-000000000010', 2, 'draft', 1, 'Historique');
select is(
  pg_temp.ip_probe(array[
    format($s$insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title, quantity,
        unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo, pu_ht_cents, line_total_ht_cents,
        line_tax_cents, line_total_ttc_cents, imposed_pu_ht_cents)
      values (%L, %L, '68300000-0000-4000-8000-000000000120', 'line', 1, 'H1', 1, 100, 2000, 1, 0, 1, 1, 100, 100, 20,
        120, 90)$s$, '68300000-0000-4000-8002-000000000121', current_setting('test.tenant_id'))
  ]),
  '0A000 ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED',
  'a historical engine line cannot carry an imposed PU'
);

select * from finish();
rollback;
