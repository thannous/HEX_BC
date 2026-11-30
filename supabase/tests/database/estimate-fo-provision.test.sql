-- TI-534 11 November: one K FO; supersedes the October two-factor expectations.
-- Historical engine-2 protection remains below, while new-draft behavior has explicit counterexamples.
-- TI-534, lot 1 : provision FO automatique d'une ligne du moteur 3 (pertes, chutes, petites fournitures).
-- FO_unitaire = P × provision FO × K FO. Décisions validées le 24/10/2026 (Linear TI-534), règles de calcul :
-- docs/metier/regles-de-calcul.md ; miroir TS des projections : src/lib/estimates/fo-provision.ts.
-- - le type FO porte la provision d'une ligne neuve (1,030 tube et calorifuge, 1,010 sinon) ; sans type : 1,010 ;
-- - une section et une ligne v1/v2 gardent 1,000 ; une autre valeur y est refusée par son nom ;
-- - la provision est posée à la création et redérivée quand le type FO change ; une valeur fournie à
--   l'insertion par un écrivain est gardée (copie de version) ; la création canonique ignore celle du client ;
-- - changer la provision d'un type ne touche aucune ligne existante ; une copie de version garde la sienne ;
-- - le moteur SQL la lit : une projection calculée sans elle est refusée (D12).
-- Isolation : le déclencheur, le refus D12 et la copie de version ne s'observent pas depuis un parcours ;
-- les projections TS sont couvertes par src/lib/estimates/engine-v3 et batch-preparation (vitest).
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Sonde : exécute les instructions puis l'action, et annule toujours ses écritures.
create function pg_temp.fp_probe(p_statements text[], p_action text default null)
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
    raise exception using errcode = 'P0001', message = 'FP_PROBE_ROLLBACK';
  exception when others then
    if sqlerrm = 'FP_PROBE_ROLLBACK' then
      return 'ok' || coalesce(':' || action_result, '');
    end if;
    return sqlstate || ' ' || sqlerrm;
  end;
end;
$probe$;

-- ---------------------------------------------------------------------------
-- Structure.
-- ---------------------------------------------------------------------------
select col_type_is('public', 'estimate_items', 'fo_provision', 'numeric(4,3)', 'the line FO provision is numeric(4,3)');
select col_hasnt_default('public', 'estimate_items', 'fo_provision',
  'the line FO provision has no column default: every new line goes through the derivation');
select col_type_is('public', 'supply_types', 'default_fo_provision', 'numeric(15,6)',
  'the unified company K FO retains six decimals');
select col_not_null('public', 'supply_types', 'default_fo_provision', 'a supply type always carries an FO provision');
select col_hasnt_default('public', 'supply_types', 'default_fo_provision',
  'the family trigger selects the current company coefficient');

-- ---------------------------------------------------------------------------
-- Fixture : un ingénieur, son entreprise, une affaire, un rôle à 40 €/h et trois types FO.
--   ...8000-000000000001 utilisateur ; ...010 affaire ; ...020 rôle ; ...041 Tube (1,030) ;
--   ...042 Raccord (sans valeur : 1,010) ; ...043 Calorifuge (1,030). Versions : ...100 v2, ...110 v3,
--   ...120 v3 refusée. Lignes : « -8001- », même suffixe sans son dernier chiffre, puis le rang (0 = section).
-- ---------------------------------------------------------------------------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
values (
  '00000000-0000-0000-0000-000000000000', '53400000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'estimate-fo-provision@example.test',
  crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
);
update public.tenant_memberships set role = 'engineer'::public.tenant_role
where user_id = '53400000-0000-4000-8000-000000000001';
select set_config('test.tenant_id',
  (select membership.tenant_id::text from public.tenant_memberships membership
   where membership.user_id = '53400000-0000-4000-8000-000000000001' limit 1), true);

insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('53400000-0000-4000-8000-000000000010', current_setting('test.tenant_id')::uuid,
   '53400000-0000-4000-8000-000000000001', 'Affaire provision FO');
insert into public.labor_roles (id, tenant_id, user_id, name, hourly_rate_cents, is_active, position) values
  ('53400000-0000-4000-8000-000000000020', current_setting('test.tenant_id')::uuid,
   '53400000-0000-4000-8000-000000000001', 'Tuyauteur', 4000, true, 1);
-- The company received its seven families at creation (20261130082628): these known ids replace three of them.
delete from public.supply_types
where tenant_id = current_setting('test.tenant_id')::uuid and code in ('tube', 'calorifuge', 'raccord');
insert into public.supply_types (id, tenant_id, code, name, default_fo_provision) values
  ('53400000-0000-4000-8000-000000000041', current_setting('test.tenant_id')::uuid, 'tube', 'Tube', 1.130),
  ('53400000-0000-4000-8000-000000000043', current_setting('test.tenant_id')::uuid, 'calorifuge', 'Calorifuge', 1.020);
insert into public.supply_types (id, tenant_id, code, name) values
  ('53400000-0000-4000-8000-000000000042', current_setting('test.tenant_id')::uuid, 'raccord', 'Raccord');

select is(
  array[
    (select trim_scale(default_fo_provision)::text from public.supply_types where id = '53400000-0000-4000-8000-000000000042'),
    pg_temp.fp_probe(array[$s$update public.supply_types set default_fo_provision = -0.000001
      where id = '53400000-0000-4000-8000-000000000042'$s$]),
    pg_temp.fp_probe(array[$s$update public.supply_types set default_fo_provision = 999999999.999001
      where id = '53400000-0000-4000-8000-000000000042'$s$])
  ],
  array['1.02',
    '23514 new row for relation "supply_types" violates check constraint "supply_types_default_fo_provision_check"',
    '23514 new row for relation "supply_types" violates check constraint "supply_types_default_fo_provision_check"'],
  'the company K FO defaults to 1.02 and refuses negative or overflowing coefficients'
);

create function pg_temp.fp_item(p_version uuid, p_index integer)
returns uuid
language sql
immutable
as $$
  select (left(replace(p_version::text, '-8000-', '-8001-'), 35) || p_index::text)::uuid
$$;

create function pg_temp.fp_version(p_id uuid, p_engine integer, p_ht integer, p_tax integer)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object('id', p_id, 'title', 'Provision FO', 'date_devis', '2026-10-24', 'validite_jours', 30,
      'margin_multiplier', 1, 'margin_mode', 'fixed', 'currency', 'EUR', 'margin_bp', 0, 'discount_bp', 0,
      'discount_amount_cents', null, 'discount_mode', 'simple', 'discount_steps', '[]'::jsonb, 'global_coefficient', 1,
      'tax_rate_bp', 2000, 'rounding_mode', 'none', 'rounding_step_cents', 1, 'max_section_depth', 3,
      'contractor_role', 'principal', 'calc_engine_version', p_engine,
      'total_ht_cents', p_ht, 'total_tax_cents', p_tax, 'total_ttc_cents', p_ht + p_tax)
    || case when p_engine = 3 then jsonb_build_object('sale_coefficient_fo', 1, 'sale_coefficient_mo', 1,
      'gross_ht_cents', p_ht, 'discount_applied_cents', 0, 'commercial_rounding_cents', 0) else '{}'::jsonb end
$$;

-- Une ligne v3 chiffrée (unité u, TVA 20 %) et sa projection : PU, HT = Q × PU, TVA = HT / 5.
create function pg_temp.fp_line(p_id uuid, p_parent uuid, p_position integer, p_title text, p_quantity integer,
  p_price integer, p_pu integer, p_extra jsonb default '{}'::jsonb)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object('id', p_id, 'parent_id', p_parent, 'item_type', 'line', 'position', p_position,
      'title', p_title, 'quantity', p_quantity, 'unit_price_ht_cents', p_price, 'tax_rate_bp', 2000, 'k_fo', 1,
      'h_mo_per_unit', 0, 'h_mo_majoration', 1, 'k_mo', 1, 'unit_code', 'u', 'pricing_status', 'priced',
      'pu_ht_cents', p_pu, 'line_total_ht_cents', p_quantity * p_pu, 'line_tax_cents', p_quantity * p_pu / 5,
      'line_total_ttc_cents', p_quantity * p_pu * 6 / 5)
    || p_extra
$$;

create function pg_temp.fp_create(p_version jsonb, p_items jsonb)
returns text
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform set_config('role', 'service_role', true);
  perform public.persist_estimate_creation_atomic(current_setting('test.tenant_id')::uuid,
    '53400000-0000-4000-8000-000000000001', '53400000-0000-4000-8000-000000000010', null, p_version, p_items, null);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return 'ok';
exception when others then
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return sqlstate || ' ' || sqlerrm;
end
$$;

-- Provisions d'une version, par intitulé.
create function pg_temp.fp_provisions(p_version uuid)
returns text
language sql
stable
as $$
  select string_agg(item.title || ':' || item.fo_provision, ',' order by item.title collate "C")
  from public.estimate_items item
  where item.version_id = p_version
$$;

create function pg_temp.fp_provision_of(p_item uuid)
returns text
language sql
stable
as $$
  select fo_provision::text from public.estimate_items where id = p_item
$$;

-- ---------------------------------------------------------------------------
-- Moteur 2 : aucune provision, même avec un type FO « Tube ».
-- ---------------------------------------------------------------------------
select set_config('role', 'service_role', true);
select public.set_tenant_calc_policy(p_tenant_id => current_setting('test.tenant_id')::uuid,
  p_new_estimate_calc_engine => 2::smallint, p_default_sale_coefficient_fo => null, p_default_sale_coefficient_mo => null,
  p_allowed_tax_rates_bp => null, p_change_reason => 'TI-534 v2', p_actor_user_id => '53400000-0000-4000-8000-000000000001');
select set_config('role', 'none', true);

select is(
  pg_temp.fp_create(
    pg_temp.fp_version('53400000-0000-4000-8000-000000000100', 2, 0, 0),
    jsonb_build_array(
      jsonb_build_object('id', pg_temp.fp_item('53400000-0000-4000-8000-000000000100', 0), 'parent_id', null,
        'item_type', 'section', 'position', 1, 'title', 'Lot'),
      jsonb_build_object('id', pg_temp.fp_item('53400000-0000-4000-8000-000000000100', 1),
        'parent_id', pg_temp.fp_item('53400000-0000-4000-8000-000000000100', 0), 'item_type', 'line', 'position', 1,
        'title', 'Tube v2', 'description', 'ml', 'quantity', 10, 'unit_price_ht_cents', 0, 'tax_rate_bp', 2000,
        'k_fo', 1, 'h_mo', 0, 'h_mo_majoration', 1, 'k_mo', 1, 'pu_ht_cents', 0, 'line_total_ht_cents', 0,
        'line_tax_cents', 0, 'line_total_ttc_cents', 0, 'supply_type_id', '53400000-0000-4000-8000-000000000041'))
  ),
  'ok',
  'fixture: a v2 draft with a Tube line is created under policy 2'
);

select is(
  array[
    pg_temp.fp_provisions('53400000-0000-4000-8000-000000000100'),
    pg_temp.fp_probe(array[$s$update public.estimate_items set supply_type_id = '53400000-0000-4000-8000-000000000043'
      where id = '53400000-0000-4000-8001-000000000101'$s$],
      $a$select pg_temp.fp_provision_of('53400000-0000-4000-8001-000000000101')$a$),
    pg_temp.fp_probe(array[$s$update public.estimate_items set fo_provision = 1.010
      where id = '53400000-0000-4000-8001-000000000101'$s$])
  ],
  array['Lot:1.000,Tube v2:1.000', 'ok:1.000', '0A000 ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED'],
  'a v2 line and its section keep 1,000 whatever their supply type, and refuse another provision by name'
);

-- ---------------------------------------------------------------------------
-- Current v3 policy: no second provision, company/user/line precedence.
select set_config('role','service_role',true);
select public.set_tenant_calc_policy(p_tenant_id=>current_setting('test.tenant_id')::uuid,p_new_estimate_calc_engine=>3::smallint,p_default_sale_coefficient_fo=>1,p_default_sale_coefficient_mo=>1,p_allowed_tax_rates_bp=>null,p_change_reason=>'TI-534 current rule',p_actor_user_id=>'53400000-0000-4000-8000-000000000001');
select set_config('role','none',true);

create function pg_temp.current_lines(v uuid) returns jsonb language sql immutable as $$
 select jsonb_build_array(
 jsonb_build_object('id',pg_temp.fp_item(v,0),'item_type','section','parent_id',null,'position',1,'title','Lot'),
 pg_temp.fp_line(pg_temp.fp_item(v,1),pg_temp.fp_item(v,0),1,'Tube',1,1000,1130,'{"supply_type_id":"53400000-0000-4000-8000-000000000041"}'),
 pg_temp.fp_line(pg_temp.fp_item(v,2),pg_temp.fp_item(v,0),2,'Calorifuge',1,1000,1020,'{"supply_type_id":"53400000-0000-4000-8000-000000000043"}'),
 pg_temp.fp_line(pg_temp.fp_item(v,3),pg_temp.fp_item(v,0),3,'Volume',1,10000,10170,'{"k_fo":1.017,"supply_type_id":"53400000-0000-4000-8000-000000000041"}'),
 pg_temp.fp_line(pg_temp.fp_item(v,4),pg_temp.fp_item(v,0),4,'Sans type',1,1000,1020));
$$;
select is(pg_temp.fp_create(pg_temp.fp_version('53400000-0000-4000-8000-000000000110',3,13340,2668),pg_temp.current_lines('53400000-0000-4000-8000-000000000110')),'ok','one unified coefficient passes the exact canonical projection check');
select is((select string_agg(title||':'||trim_scale(k_fo)::text||':'||fo_provision::text,',' order by position) from public.estimate_items where version_id='53400000-0000-4000-8000-000000000110' and item_type='line'),'Tube:1.13:1.000,Calorifuge:1.02:1.000,Volume:1.017:1.000,Sans type:1.02:1.000','tube losses never spread to insulation or unknown families, and volume is included only once');
select is(pg_temp.fp_create(pg_temp.fp_version('53400000-0000-4000-8000-000000000120',3,13200,2640),pg_temp.current_lines('53400000-0000-4000-8000-000000000120')),'22023 ESTIMATE_VERSION_TOTALS_DO_NOT_MATCH_ITEMS','wrong monetary projections are still rejected');
select ok((select k_fo_manual from public.estimate_items where title='Volume' and version_id='53400000-0000-4000-8000-000000000110'),'a supplied non-neutral line coefficient is preserved as manual');
select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true);
update public.estimate_items set k_fo=1,k_fo_manual=true where id='53400000-0000-4000-8001-000000000111';
update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000042' where id='53400000-0000-4000-8001-000000000111';
select is((select k_fo from public.estimate_items where id='53400000-0000-4000-8001-000000000111'),1::numeric,'a manual neutral coefficient survives family changes');
insert into public.estimate_fo_preferences(tenant_id,user_id,supply_type_id,coefficient) values(current_setting('test.tenant_id')::uuid,'53400000-0000-4000-8000-000000000001','53400000-0000-4000-8000-000000000043',1.15);
update public.estimate_items set k_fo_manual=false,supply_type_id='53400000-0000-4000-8000-000000000043' where id='53400000-0000-4000-8001-000000000114';
select is((select k_fo from public.estimate_items where id='53400000-0000-4000-8001-000000000114'),1.15::numeric,'the project owner preference wins over the company default, also for collaborators');
update public.estimate_items set k_fo=1.0735,k_fo_manual=true where id='53400000-0000-4000-8001-000000000113';
select is((select k_fo from public.estimate_items where id='53400000-0000-4000-8001-000000000113'),1.0735::numeric,'a four-decimal volume adjustment is not rounded to three');
select is(pg_temp.fp_probe(array[$s$select set_config('miaouffrage.estimate_v3_writer','',true)$s$,$s$update public.estimate_items set k_fo=1.3 where id='53400000-0000-4000-8001-000000000113'$s$]),'0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED','coefficient writes outside the guarded writer remain refused');
select ok(not has_function_privilege('anon','private.estimate_kfo_base(uuid,uuid,uuid,jsonb)','execute'),'anonymous callers cannot execute the private coefficient resolver');
select ok(not has_table_privilege('anon','public.estimate_fo_preferences','insert'),'anonymous callers cannot write preferences');
-- Catalogue transport conditions are admin-owned; restore the owning fixture's explicit admin context.
update public.tenant_memberships set role='admin' where user_id='53400000-0000-4000-8000-000000000001';
select set_config('request.jwt.claim.sub','53400000-0000-4000-8000-000000000001',true);
insert into public.products(id,tenant_id,designation,unit,unit_price_cents,product_type,reference_transport_mode) values
 ('53400000-0000-4000-8000-000000000051',current_setting('test.tenant_id')::uuid,'Tube PVC source','u',10000,'Tube','included');
insert into public.suppliers(id,tenant_id,name) values
 ('53400000-0000-4000-8000-000000000052',current_setting('test.tenant_id')::uuid,'Fournisseur FO');
insert into public.supplier_catalog_items(id,tenant_id,supplier_id,product_id,supplier_sku) values
 ('53400000-0000-4000-8000-000000000054',current_setting('test.tenant_id')::uuid,
 '53400000-0000-4000-8000-000000000052','53400000-0000-4000-8000-000000000051','FO534');
insert into public.supplier_pricebook(id,tenant_id,supplier_catalog_item_id,supplier_id,product_id,unit,unit_price_cents,currency,min_quantity,valid_from,transport_mode) values
 ('53400000-0000-4000-8000-000000000053',current_setting('test.tenant_id')::uuid,'53400000-0000-4000-8000-000000000054',
 '53400000-0000-4000-8000-000000000052','53400000-0000-4000-8000-000000000051','u',10000,'EUR',1,current_date,'included');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id='53400000-0000-4000-8000-000000000053',unit_price_ht_cents=10000 where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',supply_type_id,fo_provision,fo_price_origin->>'transport_mode',unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:53400000-0000-4000-8000-000000000041|1.000|included|10000','catalogue Tube is mapped by declared family and its included transport takes 1,01');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id='53400000-0000-4000-8000-000000000053',unit_price_ht_cents=10000 where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set unit_price_ht_cents=20000 where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_provision,fo_price_origin is null,product_id) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:1.000|t|53400000-0000-4000-8000-000000000051','manual cost drops included transport even when product_id remains');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id='53400000-0000-4000-8000-000000000053' where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.supplier_pricebook set transport_mode='excluded' where id='53400000-0000-4000-8000-000000000053'$s$,
 $s$update public.estimate_items set quantity=10 where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_provision,fo_price_origin->>'transport_mode') from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:1.000|included','catalogue changes and quantity edits preserve the saved origin');

-- A sparse detach of the reference product clears its transport proof, as the TS writer does.
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id=null where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set product_id=null where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_provision,fo_price_origin is null,product_id is null) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:1.000|t|t','detaching a reference product clears included transport and rederives its tube provision');


-- ---------------------------------------------------------------------------
-- TI-541 : coût chantier. Un coût de fourniture saisi pour ce devis, avec sa source, est une troisième
-- origine « site ». Attendus écrits avant l'exécution ; chaque sonde pose le type Tube (1,030) sur la ligne ...111.
-- Isolation : le déclencheur et la contrainte ne s'observent pas depuis un parcours ; SC54101 couvre l'écran.
-- ---------------------------------------------------------------------------
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|Négoce Fictif|1.000|900','a site cost keeps its source and the provision of its supply type');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|Négoce Fictif|1.000|900','a site offer with transport included takes no second transport provision');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id=null where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',i.fo_price_origin->>'kind',i.product_id,i.unit_price_ht_cents,p.unit_price_cents,(select count(*) from public.supplier_pricebook s where s.product_id=p.id),(select unit_price_cents from public.supplier_pricebook where id='53400000-0000-4000-8000-000000000053')) from public.estimate_items i join public.products p on p.id=i.product_id where i.id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|53400000-0000-4000-8000-000000000051|900|10000|1|10000','a site cost on a catalogue line keeps the article and writes nothing to the catalogue');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id='53400000-0000-4000-8000-000000000053' where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'22023 FO_PRICE_SOURCE_INVALID','a site cost cannot keep a catalogue offer selected');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id='53400000-0000-4000-8000-000000000053' where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb,selected_supplier_price_id=null where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|Négoce Fictif|1.000|900','a site cost replaces a retained catalogue offer');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set unit_price_ht_cents=910 where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin is null,fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:t|1.000|910','retyping the cost by hand drops the site source and its included transport');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set quantity=10,k_fo=0.9 where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|Négoce Fictif|1.000|900','quantity and K FO edits keep the site source and its provision');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id='53400000-0000-4000-8000-000000000053',unit_price_ht_cents=10000 where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:supplier|1.000|10000','choosing a catalogue offer afterwards replaces the site cost');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with an empty supplier');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":" Comptoir","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with a padded supplier');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Comptoir\nNord","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with a supplier with a line break');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with a supplier over 120 characters');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-13-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with an impossible date');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"03/11/2026","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with a French date');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null,"catalogue":true}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with an extra source key');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000002","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with a foreign source id');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with a site kind without its source');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":"ddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with a document over 200 characters');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"reference","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'22023 FO_PRICE_SOURCE_INVALID','the site cost is refused with a catalogue kind carrying a site source, read as a catalogue selection without article');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',length(fo_price_origin#>>'{site,supplier}'),length(fo_price_origin#>>'{site,document}')) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|120|200','the site cost check accepts the longest supplier and document');
select is(
  pg_temp.fp_probe(
    array[
      $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
      $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
      $s$select set_config('miaouffrage.estimate_v3_writer','',true)$s$,
      'set local role authenticated',
      $s$select set_config('request.jwt.claim.sub', '53400000-0000-4000-8000-000000000001', true)$s$,
      $s$select set_config('fp_test.duplicate_id',
         public.duplicate_estimate_version('53400000-0000-4000-8000-000000000110', false)::text, true)$s$,
      'reset role'
    ],
    $a$select string_agg(concat_ws('|',copy.fo_price_origin->>'kind',copy.fo_price_origin#>>'{site,supplier}',copy.fo_price_origin#>>'{site,offer_date}',
         copy.fo_provision,copy.unit_price_ht_cents,
         copy.fo_price_origin = (select source.fo_price_origin from public.estimate_items source where source.id = '53400000-0000-4000-8001-000000000111')),',')
       from public.estimate_items copy
       where copy.version_id = current_setting('fp_test.duplicate_id')::uuid and copy.fo_price_origin is not null$a$
  ),
  'ok:site|Négoce Fictif|2026-11-03|1.000|900|t',
  'a duplicated version keeps the site cost, its source and its provision verbatim'
);

-- TI-541, relecture indépendante : l'article détaché ou supprimé, la création d'une ligne, les identifiants et les longueurs.
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id=null where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set product_id=null where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents,product_id is null) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|Négoce Fictif|1.000|900|t','detaching the article keeps the site source and its provision');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id=null where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$delete from public.supplier_pricebook where product_id='53400000-0000-4000-8000-000000000051'$s$,
 $s$delete from public.supplier_catalog_items where product_id='53400000-0000-4000-8000-000000000051'$s$,
 $s$delete from public.products where id='53400000-0000-4000-8000-000000000051'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents,product_id is null) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|Négoce Fictif|1.000|900|t','deleting the article from the catalogue keeps the site source and its provision');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051' where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin->>'source_id',fo_price_origin ? 'site') from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:reference|53400000-0000-4000-8000-000000000051|f','choosing a catalogue article afterwards replaces the site cost by its reference');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000002","kind":"site","source_id":"54100000-0000-4000-8000-000000000002","transport_mode":"excluded","site":{"supplier":"Autre Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|Autre Négoce Fictif|1.000|900','a site cost edited to another offer takes the new source and its transport');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set unit_price_ht_cents=880,fo_price_origin=jsonb_set(fo_price_origin,'{transport_mode}','"excluded"') where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|Négoce Fictif|1.000|880','a site source changed under the same selection is a new site cost, not a manual price');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo_majoration, k_mo, unit_code, pricing_status, h_mo_per_unit, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents, supply_type_id, product_id, selected_supplier_price_id, fo_price_origin) select '54100000-0000-4000-8001-000000000119', tenant_id, id, '53400000-0000-4000-8001-000000000110', 'line', 6, 'Coût chantier créé', 1, 900, 2000, 1, 1, 1, 'u', 'priced', 0, 909, 909, 182, 1091, '53400000-0000-4000-8000-000000000041', '53400000-0000-4000-8000-000000000051', null, '{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb from public.estimate_versions where id='53400000-0000-4000-8000-000000000110'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,product_id) from public.estimate_items where id='54100000-0000-4000-8001-000000000119'$a$),
'ok:site|Négoce Fictif|1.000|53400000-0000-4000-8000-000000000051','a line created with a site cost and an article keeps both and reads no catalogue price');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo_majoration, k_mo, unit_code, pricing_status, h_mo_per_unit, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents, supply_type_id, product_id, selected_supplier_price_id, fo_price_origin) select '54100000-0000-4000-8001-000000000119', tenant_id, id, '53400000-0000-4000-8001-000000000110', 'line', 6, 'Coût chantier créé', 1, 900, 2000, 1, 1, 1, 'u', 'priced', 0, 909, 909, 182, 1091, '53400000-0000-4000-8000-000000000041', '53400000-0000-4000-8000-000000000051', '53400000-0000-4000-8000-000000000053', '{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb from public.estimate_versions where id='53400000-0000-4000-8000-000000000110'$s$
],$a$select 'created'$a$),
'22023 FO_PRICE_SOURCE_INVALID','a line cannot be created with a site cost and a catalogue offer selected');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","kind":"site","source_id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with an id the application cannot read back');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":123456789012345678901234567890123456,"kind":"site","source_id":123456789012345678901234567890123456,"transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with a numeric id');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":null,"kind":"site","source_id":null,"transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with null ids, which a bare check would let through');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"éééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééé","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',length(fo_price_origin#>>'{site,supplier}')) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|120','the supplier length is counted in characters, accents included');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"ééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééééé","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',fo_price_origin#>>'{site,supplier}',fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'23514 new row for relation "estimate_items" violates check constraint "estimate_items_fo_price_origin_check"','the site cost is refused with 121 accented characters');

-- ---------------------------------------------------------------------------
-- TI-541, réponse de Maxime du 11/11/2026 : une ligne POSE SEULE ne prend ni pertes ni transport, même quand elle
-- porte une petite fourniture nécessaire à la pose. Sa provision vaut 1,000 tant qu'elle garde cette nature et se
-- redérive quand elle la quitte. Attendus écrits avant l'exécution ; L1 = ...111 sans type (1,010), L2 = ...112
-- Tube (1,030, P 1 000, PU 1 030). Isolation : le déclencheur ne s'observe pas depuis un parcours ; PS54102
-- couvre l'accord entre l'écran et le moteur SQL à l'enregistrement.
-- ---------------------------------------------------------------------------
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000112'$s$
],$a$select concat_ws('|',line_nature,fo_provision) from public.estimate_items where id='53400000-0000-4000-8001-000000000112'$a$),
'ok:pose_only|1.000','a Tube line that becomes POSE SEULE takes neither losses nor transport');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000112'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000042' where id='53400000-0000-4000-8001-000000000112'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041' where id='53400000-0000-4000-8001-000000000112'$s$
],$a$select concat_ws('|',line_nature,fo_provision) from public.estimate_items where id='53400000-0000-4000-8001-000000000112'$a$),
'ok:pose_only|1.000','changing the supply type of a POSE SEULE line keeps 1,000');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000112'$s$,
 $s$update public.estimate_items set line_nature='supply_and_labor' where id='53400000-0000-4000-8001-000000000112'$s$
],$a$select concat_ws('|',line_nature,fo_provision) from public.estimate_items where id='53400000-0000-4000-8001-000000000112'$a$),
'ok:supply_and_labor|1.000','a line that leaves POSE SEULE takes back the provision of its supply type');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set line_nature='supply_only' where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',line_nature,fo_provision) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:supply_only|1.000','a line without supply type that leaves POSE SEULE takes back 1,010');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',line_nature,fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|pose_only|1.000|900','a site cost on a POSE SEULE line keeps its source and takes no provision');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',line_nature,fo_provision,unit_price_ht_cents) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|pose_only|1.000|900','a line with a site cost that becomes POSE SEULE keeps the cost and its source');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":"included","site":{"supplier":"Négoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set line_nature='supply_and_labor' where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',line_nature,fo_provision) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:site|supply_and_labor|1.000','leaving POSE SEULE with a site offer, transport included, takes the losses only');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000112'$s$,
 $s$update public.estimate_items set quantity=7,k_fo=1.2 where id='53400000-0000-4000-8001-000000000112'$s$
],$a$select concat_ws('|',line_nature,fo_provision) from public.estimate_items where id='53400000-0000-4000-8001-000000000112'$a$),
'ok:pose_only|1.000','quantity and K FO edits keep a POSE SEULE line at 1,000');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.supply_types set default_fo_provision=1.050 where id='53400000-0000-4000-8000-000000000041'$s$,
 $s$update public.estimate_items set line_nature='supply_and_labor' where id='53400000-0000-4000-8001-000000000112'$s$
],$a$select concat_ws('|',line_nature,fo_provision) from public.estimate_items where id='53400000-0000-4000-8001-000000000112'$a$),
'ok:supply_and_labor|1.000','a change between two other natures does not rederive the provision');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo_majoration, k_mo, unit_code, pricing_status, h_mo_per_unit, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents, supply_type_id, line_nature) select '54100000-0000-4000-8001-000000000129', tenant_id, id, '53400000-0000-4000-8001-000000000110', 'line', 6, 'Pose créée', 1, 900, 2000, 1, 1, 1, 'u', 'priced', 0, 900, 900, 180, 1080, '53400000-0000-4000-8000-000000000041', 'pose_only' from public.estimate_versions where id='53400000-0000-4000-8000-000000000110'$s$
],$a$select concat_ws('|',line_nature,fo_provision) from public.estimate_items where id='54100000-0000-4000-8001-000000000129'$a$),
'ok:pose_only|1.000','a line created POSE SEULE with a Tube type and a small supply starts at 1,000');
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000112'$s$,
 $s$select private.estimate_v3_assert_draft('53400000-0000-4000-8000-000000000110')$s$
],$a$select 'kept'$a$),
'22023 ESTIMATE_V3_PROJECTION_MISMATCH','D12: the SQL engine reads 1,000 on a POSE SEULE line and refuses the amounts computed at 1,030');
select is(
  pg_temp.fp_probe(
    array[
      $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
      $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000112'$s$,
      $s$select set_config('miaouffrage.estimate_v3_writer','',true)$s$,
      'set local role authenticated',
      $s$select set_config('request.jwt.claim.sub', '53400000-0000-4000-8000-000000000001', true)$s$,
      $s$select set_config('fp_test.duplicate_id',
         public.duplicate_estimate_version('53400000-0000-4000-8000-000000000110', false)::text, true)$s$,
      'reset role'
    ],
    $a$select string_agg(concat_ws('|',copy.line_nature,copy.fo_provision),',')
       from public.estimate_items copy
       where copy.version_id = current_setting('fp_test.duplicate_id')::uuid and copy.title = 'Calorifuge'$a$
  ),
  'ok:pose_only|1.000',
  'a duplicated version keeps a POSE SEULE line and its provision of 1,000'
);
-- TI-541, relecture indépendante de la règle POSE SEULE : un article du catalogue choisi sur la ligne, et le moteur 2.
select is(pg_temp.fp_probe(array[
 $s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000111'$s$,
 $s$update public.estimate_items set product_id='53400000-0000-4000-8000-000000000051',selected_supplier_price_id=null where id='53400000-0000-4000-8001-000000000111'$s$
],$a$select concat_ws('|',fo_price_origin->>'kind',line_nature,fo_provision,supply_type_id) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),
'ok:reference|pose_only|1.000|53400000-0000-4000-8000-000000000041','a catalogue tube chosen on a POSE SEULE line keeps its origin and its type, and takes no provision');
select is(pg_temp.fp_probe(array[
 $s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000101'$s$,
 $s$update public.estimate_items set line_nature='supply_only' where id='53400000-0000-4000-8001-000000000101'$s$
],$a$select concat_ws('|',line_nature,fo_provision) from public.estimate_items where id='53400000-0000-4000-8001-000000000101'$a$),
'ok:supply_only|1.000','an engine 2 line keeps 1,000 when it enters and leaves POSE SEULE');

-- Combined trigger regressions: explicit arithmetic and saved origin, not source text.
select is(pg_temp.fp_probe(array[$s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,$s$update public.estimate_items set k_fo=null,k_fo_manual=false,supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Negoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$],$a$select concat_ws('|',fo_price_origin->>'kind',trim_scale(k_fo),trim_scale(fo_provision),line_nature) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),'ok:site|1.13|1|supply_only','TI-534 plus TI-541: a site cost uses the configured unified K FO once');
select is(pg_temp.fp_probe(array[$s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,$s$update public.estimate_items set k_fo=null,k_fo_manual=false,supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Negoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,$s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000111'$s$],$a$select concat_ws('|',fo_price_origin->>'kind',trim_scale(k_fo),trim_scale(fo_provision),line_nature) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),'ok:site|1|1|pose_only','POSE SEULE neutralizes automatic K FO even with a site small supply');
select is(pg_temp.fp_probe(array[$s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,$s$update public.estimate_items set k_fo=null,k_fo_manual=false,supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Negoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,$s$update public.estimate_items set line_nature='pose_only',k_fo=1.1,k_fo_manual=true where id='53400000-0000-4000-8001-000000000111'$s$],$a$select concat_ws('|',fo_price_origin->>'kind',trim_scale(k_fo),trim_scale(fo_provision),line_nature) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),'ok:site|1.1|1|pose_only','a manual POSE SEULE K FO remains editable');
select is(pg_temp.fp_probe(array[$s$select set_config('miaouffrage.estimate_v3_writer','53400000-0000-4000-8000-000000000110',true)$s$,$s$update public.estimate_items set k_fo=null,k_fo_manual=false,supply_type_id='53400000-0000-4000-8000-000000000041',unit_price_ht_cents=900,fo_price_origin='{"selection_id":"54100000-0000-4000-8000-000000000001","kind":"site","source_id":"54100000-0000-4000-8000-000000000001","transport_mode":null,"site":{"supplier":"Negoce Fictif","offer_reference":"OF-2611-07","offer_date":"2026-11-03","document":null}}'::jsonb where id='53400000-0000-4000-8001-000000000111'$s$,$s$update public.estimate_items set line_nature='pose_only' where id='53400000-0000-4000-8001-000000000111'$s$,$s$update public.estimate_items set line_nature='supply_only' where id='53400000-0000-4000-8001-000000000111'$s$],$a$select concat_ws('|',fo_price_origin->>'kind',trim_scale(k_fo),trim_scale(fo_provision),line_nature) from public.estimate_items where id='53400000-0000-4000-8001-000000000111'$a$),'ok:site|1.13|1|supply_only','leaving POSE SEULE restores the automatic family K FO');


-- Creation projects the origin while inserting each item, including the explicit site origin below.
set local track_functions = 'all';
select coalesce(pg_stat_get_xact_function_calls('public.estimate_fo_price_origin_write_input(jsonb)'::regprocedure),0) as prior_format_calls
\gset
-- Canonical creation (model adapter): neither the explicit printed nature nor a manual neutral coefficient may drop.
select is(pg_temp.fp_create(pg_temp.fp_version('53400000-0000-4000-8000-000000000130',3,350,70),
 jsonb_build_array(
   jsonb_build_object('id',pg_temp.fp_item('53400000-0000-4000-8000-000000000130',0),'item_type','section','parent_id',null,'position',1,'title','Lot'),
   pg_temp.fp_line(pg_temp.fp_item('53400000-0000-4000-8000-000000000130',1),pg_temp.fp_item('53400000-0000-4000-8000-000000000130',0),1,'Pose canonique',1,350,350,
     jsonb_build_object('line_nature','pose_only','k_fo_manual',true,'supply_type_id','53400000-0000-4000-8000-000000000041','fo_price_origin','{"selection_id":"54100000-0000-4000-8000-000000000010","kind":"site","source_id":"54100000-0000-4000-8000-000000000010","transport_mode":null,"site":{"supplier":"Negoce Fictif","offer_reference":"POSE-SQL","offer_date":"2026-11-03","document":null}}'::jsonb)))),
 'ok','canonical creation preserves a manual neutral POSE SEULE with a site small supply');
select is((select concat_ws('|',line_nature,trim_scale(k_fo),k_fo_manual,fo_price_origin->>'kind',pu_ht_cents) from public.estimate_items
 where id='53400000-0000-4000-8001-000000000131'),'pose_only|1|t|site|350','canonical stored line keeps the explicit nature, manual mode, origin and amount');

select is(coalesce(pg_stat_get_xact_function_calls('public.estimate_fo_price_origin_write_input(jsonb)'::regprocedure),0)
  - :prior_format_calls, 0::bigint, 'canonical creation projects origins without rebuilding the payload');

-- Same supplier selection: omission derives the legacy origin, explicit null clears it.
with fixture as (
  select '53400000-0000-4000-8000-000000000160'::uuid as v,
    '{"selected_supplier_price_id":"53400000-0000-4000-8000-000000000053"}'::jsonb as supplier
)
select is(pg_temp.fp_create(pg_temp.fp_version(v,3,0,0), jsonb_build_array(
  jsonb_build_object('id',pg_temp.fp_item(v,0),'item_type','section','position',1,'title','Lot'),
  pg_temp.fp_line(pg_temp.fp_item(v,1),pg_temp.fp_item(v,0),1,'Omitted origin',1,0,0,supplier),
  pg_temp.fp_line(pg_temp.fp_item(v,2),pg_temp.fp_item(v,0),2,'Cleared origin',1,0,0,
    supplier || '{"fo_price_origin":null}'::jsonb))), 'ok', 'canonical creation accepts both supplier origins') from fixture;
select results_eq($$select fo_price_origin->>'kind', fo_price_origin is null from public.estimate_items
  where version_id='53400000-0000-4000-8000-000000000160' and item_type='line' order by position$$,
  $$values ('supplier'::text,false),(null::text,true)$$, 'only an omitted origin derives the supplier snapshot');

-- Type the complete recordset before inserting: a later cast error precedes
-- an earlier row's NOT NULL constraint, as in the original writer.
with fixture as (select '53400000-0000-4000-8000-000000000170'::uuid as v)
select is(split_part(pg_temp.fp_create(pg_temp.fp_version(v,3,0,0), jsonb_build_array(
  jsonb_build_object('id',pg_temp.fp_item(v,0),'item_type','section','position',1),
  pg_temp.fp_line(pg_temp.fp_item(v,1),pg_temp.fp_item(v,0),1,'Bad position',1,0,0,
    '{"position":"bad"}'::jsonb))), ' ', 1), '22P02',
  'a later invalid integer is refused before an earlier missing title') from fixture;

-- Each referenced ID must name exactly one earlier section. A duplicate unused
-- section also violates the contract, even though no child asks for it.
with fixture as (
  select v, pg_temp.fp_item(v,0) as root_id, pg_temp.fp_item(v,1) as child_id,
    pg_temp.fp_item(v,2) as leaf_id,
    jsonb_build_object('id',pg_temp.fp_item(v,0),'item_type','section') as section
  from (values ('53400000-0000-4000-8000-000000000150'::uuid)) as version(v)
)
select is(pg_temp.fp_create(pg_temp.fp_version(v,3,0,0),items),
  '22023 ESTIMATE_ITEMS_HIERARCHY_INVALID', 'canonical hierarchy refuses ' || label)
from fixture
cross join lateral (values
  ('duplicate root', jsonb_build_array(section,section)),
  ('absent parent', jsonb_build_array(section || jsonb_build_object('parent_id',child_id))),
  ('line as parent', jsonb_build_array(section,
    jsonb_build_object('id',child_id,'item_type','line','parent_id',root_id),
    jsonb_build_object('id',leaf_id,'item_type','section','parent_id',child_id)))
) as cases(label,items);

select * from finish();
rollback;
