-- Lot 2, sous-lot 2.1 : socle fermé par défaut du moteur de calcul 3 (migration M1).
-- Conception : docs/audit-independant-2026-10-14/lot2/conception-lot2-moteur-v3.md, D2, §6.4, §7, §14 (2.1).
-- Défaillances visées : docs/testing/estimate-engine-v3-2.1.md (F-SQL-01 à F-SQL-14).
--
-- Écrite rouge avant M1. Étapes attendues :
--   1. sans M1 : les contrôles structurels échouent, puis l'insertion de la fixture v3
--      échoue sur ESTIMATE_CALC_ENGINE_VERSION_UNSUPPORTED (le moteur 3 n'est pas admis) ;
--   2. moteur 3 seulement admis (CHECK et déclencheur d'insertion élargis, étape locale non
--      conservée) : les gardes héritées, l'émission, le contrat d'écrivain, la duplication,
--      la file d'approbation et la garde prosrc échouent ;
--   3. avec M1 : tout passe.
--
-- Chaque sonde d'écriture passe par pg_temp.v3_probe : elle exécute ses instructions dans un
-- sous-bloc, renvoie « SQLSTATE MESSAGE » au premier refus, ou « ok[:valeur] », puis annule
-- toujours ce qu'elle a écrit. Une sonde qui réussit à l'étape 2 ne pollue donc pas la suite.
-- La fixture v3 est insérée par postgres sous le contrat d'écrivain
-- (miaouffrage.estimate_v3_writer = id de version), seul chemin de création d'une v3 en 2.1.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.v3_probe(p_statements text[], p_action text default null)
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
    raise exception using errcode = 'P0001', message = 'V3_PROBE_ROLLBACK';
  exception when others then
    if sqlerrm = 'V3_PROBE_ROLLBACK' then
      return 'ok' || coalesce(':' || action_result, '');
    end if;
    return sqlstate || ' ' || sqlerrm;
  end;
end;
$probe$;

-- ---------------------------------------------------------------------------
-- F-SQL-14 : garde structurelle. Toute fonction de public/private qui compare un
-- *engine_version à un littéral (=, <>, !=, is [not] distinct from, [not] in (…), = any(…))
-- figure dans cette liste revue, avec son motif.
-- ---------------------------------------------------------------------------
create temporary table v3_engine_literal_whitelist (
  function_name text primary key,
  reason text not null
) on commit drop;

insert into v3_engine_literal_whitelist (function_name, reason)
values
  ('public.enforce_estimate_calc_engine_on_insert', 'contrats d''insertion : canonical_v3 et duplicate_source_v3 -> 3, legacy_v1 -> 1, refus des autres moteurs'),
  ('public.persist_estimate_creation_atomic', 'création canonique (M4) : politique et moteur attendu du client fixés à 3'),
  ('public.list_approval_queue', 'marge v1 lue en margin_bp (texte = 1 conservé) ; v3 : marque nette d''un gel v3 frais, sinon NULL (M4)'),
  ('public.estimate_offer_client_items_match', 'appariement du contrat historique, réservé au moteur 1'),
  ('public.require_fresh_snapshot_for_publication', 'vérifie la fraîcheur et les bruts figés du moteur 3, dont la somme doit égaler le brut de version'),
  ('public.estimate_offer_engine_client_contract', 'règle unique d''appariement moteur ⇔ contrat client (M5) : moteur 3 ⇔ contrat 2, moteur 1 ⇔ contrat 1'),
  ('public.estimate_offer_document_valid', 'contrat attendu par le moteur (M5) : aucun document historique sans contrat pour une v3 ; branche du contrat 1 inchangée'),
  ('public.publish_estimate_pdf_generation', 'publication (M5) : contrat présenté = contrat du moteur, puis ancres du contrat 1 ou appariement exact du contrat 2'),
  ('public.estimate_offer_client_items_match_v2', 'appariement du contrat 2 (M5) : faux pour tout moteur autre que 3'),
  ('public.freeze_estimate_v3_document_snapshot', 'gel documentaire v3 (M5) : refuse tout moteur autre que 3'),
  ('public.save_estimate_settings_atomic', 'branches historique et courante ; branche v3 sous contrat d''écrivain (M4)'),
  ('public.commit_estimate_batch', 'branche v3 sous contrat d''écrivain (M4)'),
  ('public.atomic_create_estimate_item', 'branches historique et courante ; branche v3 sous contrat d''écrivain (M4)'),
  ('private.generated_ouvrage_insert_line', 'ouvrage généré : le K FO relu d''une ligne avec fourniture est marqué manuel, en v3 seulement (#1604)'),
  ('public.finalize_estimate_assembly_calculation', 'branche historique ; une v3 reçoit ses montants à l''insertion de l''ouvrage (M6), le contrat d''écrivain refuse ce finaliseur'),
  ('public.commit_generated_ouvrages', 'branche historique ; branche v3 sous contrat d''écrivain, h/u et montants du moteur v3 par le pont d''entrée (M6)'),
  ('public.create_estimate_template_from_version', 'TI-534: snapshots the effective unified supply coefficient only for engine 3; historical model inputs unchanged'),
  ('public.insert_estimate_template_into_version', 'branche v3 sous contrat d''écrivain : h/u du modèle ou converti, refus nommé, montants par le pont d''entrée (M6)'),
  ('public.estimate_assembly_price_options', 'prévisualise les écarts de K FO automatique uniquement avant insertion en V3, sans changer les devis historiques'),
  ('public.materialize_estimate_assembly_tree', 'branche v3 : h/u = h / quantité par défaut exact à 4 décimales, refus nommés (M6)'),
  ('public.insert_estimate_assembly_into_version', 'branche v3 sous contrat d''écrivain, montants par le pont d''entrée (M6)'),
  ('public.estimate_v3_complete_entry_for_writer', 'pont d''entrée (M6) : refuse tout moteur autre que 3'),
  ('public.recalculate_takeoff_estimate_version', 'métré historique inchangé ; le contrat d''écrivain refuse la v3 (P-19), que l''application du métré n''y envoie plus (M2 v0.1)'),
  ('private.takeoff_apply_atomic_writer', 'métré M2 v0.1 : chemin historique conservé ; une v3 (brouillon seulement) passe par private.takeoff_apply_v3_lines sous contrat d''écrivain, montants par le pont d''entrée (corps de public.apply_takeoff_job_atomic jusqu''au lot 2 M2, qui le garde derrière le refus des lignes ordinaires)'),
  ('private.takeoff_apply_v3_lines', 'métré M2 v0.1 : refuse tout moteur autre que 3 et toute version autre que celle du contrat d''écrivain'),
  ('public.read_takeoff_contribution_revision', 'affiche le brouillon et ouvre la correction uniquement pour le moteur 3'),
  ('private.takeoff_revision_scope', 'la correction d’un apport exige un brouillon non scellé de moteur 3 qui détient la lecture du reçu'),
  ('public.preview_takeoff_vertical_send', 'l’envoi vertical chiffre exclusivement un brouillon du moteur 3, avant tout changement'),
  ('public.read_takeoff_vertical_statuses', 'la lecture réunit les brouillons éligibles du moteur 3 et leurs parts envoyées'),
  ('public.preview_takeoff_item_redistribution', 'la redistribution demande un brouillon du moteur 3 et vérifie la version avant toute confirmation'),
  ('private.apply_takeoff_item_send_plan', 'envoi par poste (lot 4, migration C) : n''écrit qu''un brouillon du moteur 3, existant ou créé sous la politique du tenant ; tout autre moteur est refusé (TAKEOFF_ITEM_SEND_ENGINE_NOT_V3)'),
  ('public.apply_estimate_structure_draft', 'structure IA (lot 3.2, entrée 2) : chemin historique conservé ; une v3 écrit ses sections sous contrat d''écrivain, montants par le pont d''entrée'),
  ('public.guard_estimate_item_engine_columns', 'contrat d''écrivain v3 sur les lignes (M1)'),
  ('public.guard_estimate_version_engine_v3_writer', 'contrat d''écrivain v3 sur les versions (M1)'),
  ('private.calc_engine_freezes_snapshot', 'seul le moteur 3 produit un instantané de calcul'),
  ('public.guard_estimate_snapshot_columns', 'gouvernance des instantanés du moteur 3 : garde security invoker, schéma private fermé à authenticated/service_role (M1) ; = 3 : suppression d''une ligne v3 sous contrat d''écrivain (M4, revue de la PR #33)'),
  ('public.guard_estimate_project_snapshot_owner_change', 'gouvernance des instantanés du moteur 3 : garde security invoker, schéma private fermé à authenticated/service_role (M1)'),
  ('public.guard_labor_role_snapshot_owner_change', 'gouvernance des instantanés du moteur 3 : garde security invoker, schéma private fermé à authenticated/service_role (M1)'),
  ('public.open_estimate_review_cycle', 'gouvernance des instantanés du moteur 3 : security invoker, schéma private fermé à authenticated/service_role (M1)'),
  ('public.duplicate_estimate_version_without_product_id', 'duplication (M4) : une v3 se duplique par le contrat duplicate_source_v3 sous contrat d''écrivain ; copies historiques conservées (P-15)'),
  ('public.freeze_estimate_v3_snapshot', 'gel v3 (M4) : refuse tout moteur autre que 3'),
  ('private.estimate_v3_canonical_input', 'entrées canoniques v3 (M4) : refuse tout moteur autre que 3'),
  ('private.derive_estimate_item_v3_columns', 'dérivation des heures et du taux d''une ligne v3 (M4) : sans effet hors moteur 3'),
  ('public.set_estimate_line_offer_choice', 'réserve écrite dans l''offre (TI-682, lot C) : refuse tout moteur autre que 3 (ESTIMATE_OFFER_CHOICE_ENGINE_NOT_SUPPORTED) ; écrit sous contrat d''écrivain v3'),
  ('private.derive_estimate_item_fo_provision', 'provision FO d''une ligne v3 (TI-534) : dérivée du type FO en moteur 3, 1,000 imposé hors moteur 3'),
  ('private.resize_estimate_ouvrage', 'TI-718 : quantité des composants dans tous les moteurs ; heures totales multipliées dans le moteur historique, heures par unité conservées en v3 sous le batch et son contrat d''écrivain'),
  ('public.read_estimate_version_items', 'les lignes des devis retirés sont inaccessibles via la lecture privilégiée'),
  ('public.read_takeoff_risk_alerts', 'les devis retirés sont exclus de la lecture des alertes de métré'),
  ('public.claim_portal_estimate_decision', 'un devis retiré ne peut faire l’objet d’une décision via le portail'),
  ('private.place_takeoff_outline', 'Classe uniquement les nouvelles lignes du métré sous le verrou du devis. Le contrat V3 est limité à la version et restauré après placement.'),
  ('private.takeoff_send_execute', 'les aperçus et les confirmations excluent les devis retirés'),
  ('private.estimate_batch_context', 'les anciens reçus de batch et d’ouvrages ne sont pas rejoués'),
  ('private.estimate_purchase_access', 'les devis retirés sont inaccessibles via la préparation des achats'),
  ('private.source_review_context', 'les devis retirés sont exclus de la revue et de la couverture des sources'),
  ('public.read_takeoff_item_send_draft', 'les destinations retirées sont exclues de la lecture des envois de métré'),
  ('public.read_takeoff_measure_destination_reviews', 'les destinations retirées sont exclues de la revue des mesures'),
  ('private.takeoff_send_replay', 'le rejeu d’envoi vers un devis retiré est refusé'),
  ('public.list_due_estimate_email_dispatches', 'la reprise ne sélectionne aucun envoi pour un devis retiré'),
  ('public.claim_estimate_email_dispatch', 'le worker ne prend pas de bail pour un devis retiré'),
  ('public.invalidate_estimate_snapshot_context', 'invalide les instantanés des devis pris en charge sans modifier les archives'),
  ('private.retire_empty_accepted_legacy_estimate', 'maintenance ponctuelle réservée à postgres : cible unique acceptée, vide et non scellée, avec restauration du garde dans la transaction ; fonction retirée par la migration V3 suivante');

select is(
  array(
    select format('%s.%s', namespace.nspname, procedure.proname)
    from pg_proc procedure
    join pg_namespace namespace on namespace.oid = procedure.pronamespace
    where namespace.nspname in ('public', 'private')
      and procedure.prosrc ~* 'engine_version\y[^;]{0,40}?(=|<>|!=|is (not )?distinct from|(not\s+)?in\s*\(|=\s*any\s*\(\s*(array\s*\[)?)\s*[0-9]'
      and not exists (
        select 1
        from v3_engine_literal_whitelist whitelisted
        where whitelisted.function_name = format('%s.%s', namespace.nspname, procedure.proname)
      )
    order by 1
  ),
  '{}'::text[],
  'F-SQL-14 every function comparing an engine version to a literal is on the reviewed whitelist'
);

select diag(
  'Entrées de la liste blanche sans comparaison littérale (à retirer après revue) : ' ||
  coalesce((
    select string_agg(whitelisted.function_name, ', ' order by whitelisted.function_name)
    from v3_engine_literal_whitelist whitelisted
    where not exists (
      select 1
      from pg_proc procedure
      join pg_namespace namespace on namespace.oid = procedure.pronamespace
      where format('%s.%s', namespace.nspname, procedure.proname) = whitelisted.function_name
        and procedure.prosrc ~* 'engine_version\y[^;]{0,40}?(=|<>|!=|is (not )?distinct from|(not\s+)?in\s*\(|=\s*any\s*\(\s*(array\s*\[)?)\s*[0-9]'
    )
  ), 'aucune')
);

select is(
  pg_temp.v3_probe(
    null,
    $a$select array_agg(private.calc_engine_freezes_snapshot(engine::smallint) order by engine)::text from generate_series(1, 3) engine$a$
  ),
  'ok:{f,f,t}',
  'F-SQL-03 only the current engine freezes calculation snapshots'
);

-- ---------------------------------------------------------------------------
-- Comptes, entreprise, projet et rôles (aucune v3 à ce stade).
-- ---------------------------------------------------------------------------
insert into auth.users (
  instance_id,
  id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at,
  confirmation_token,
  email_change,
  email_change_token_new,
  recovery_token
)
select
  '00000000-0000-0000-0000-000000000000',
  fixture.id,
  'authenticated',
  'authenticated',
  fixture.email,
  crypt('test-password', gen_salt('bf')),
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb,
  now(),
  now(),
  '',
  '',
  '',
  ''
from (
  values
    ('a3210000-0000-4000-8000-000000000001'::uuid, 'v3-guards-owner@example.test'),
    ('a3210000-0000-4000-8000-000000000002'::uuid, 'v3-guards-candidate-owner@example.test'),
    ('a3210000-0000-4000-8000-000000000003'::uuid, 'v3-guards-reviewer@example.test')
) as fixture(id, email);

update public.tenant_memberships
set role = 'engineer'::public.tenant_role
where user_id = 'a3210000-0000-4000-8000-000000000001';

update public.tenant_memberships
set is_default = false
where user_id = 'a3210000-0000-4000-8000-000000000003';

insert into public.tenant_memberships (id, tenant_id, user_id, role, is_default)
select
  fixture.id,
  owner_membership.tenant_id,
  fixture.user_id,
  fixture.role,
  fixture.is_default
from public.tenant_memberships owner_membership
cross join (
  values
    ('a3210000-0000-4000-8000-000000000004'::uuid, 'a3210000-0000-4000-8000-000000000002'::uuid, 'engineer'::public.tenant_role, false),
    ('a3210000-0000-4000-8000-000000000005'::uuid, 'a3210000-0000-4000-8000-000000000003'::uuid, 'admin'::public.tenant_role, true)
) as fixture(id, user_id, role, is_default)
where owner_membership.user_id = 'a3210000-0000-4000-8000-000000000001';

insert into public.estimate_projects (id, tenant_id, user_id, name, is_archived)
select
  'a3210000-0000-4000-8000-000000000010',
  membership.tenant_id,
  membership.user_id,
  'Projet garde v3',
  false
from public.tenant_memberships membership
where membership.user_id = 'a3210000-0000-4000-8000-000000000001';

insert into public.labor_roles (id, tenant_id, user_id, name, hourly_rate_cents, is_active, position)
select
  fixture.id,
  project.tenant_id,
  fixture.user_id,
  fixture.name,
  fixture.rate,
  true,
  fixture.position
from public.estimate_projects project
cross join (
  values
    ('a3210000-0000-4000-8000-000000000020'::uuid, 'a3210000-0000-4000-8000-000000000001'::uuid, 'Rôle v3 R1', 5000, 1),
    ('a3210000-0000-4000-8000-000000000021'::uuid, 'a3210000-0000-4000-8000-000000000001'::uuid, 'Rôle v3 R2', 4000, 2),
    ('a3210000-0000-4000-8000-000000000022'::uuid, 'a3210000-0000-4000-8000-000000000001'::uuid, 'Rôle v3 R3', 4500, 3),
    ('a3210000-0000-4000-8000-000000000023'::uuid, 'a3210000-0000-4000-8000-000000000002'::uuid, 'Rôle autre propriétaire', 3000, 1)
) as fixture(id, user_id, name, rate, position)
where project.id = 'a3210000-0000-4000-8000-000000000010';

-- ---------------------------------------------------------------------------
-- F-SQL-01 et F-SQL-02 : admission du moteur et contrats d'insertion.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.v3_probe(array[
    $s$insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version)
       select 'a3210000-0000-4000-8000-000000000550', tenant_id, id, 50, 'draft', 4
       from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'$s$
  ]),
  '23514 ESTIMATE_CALC_ENGINE_VERSION_UNSUPPORTED',
  'F-SQL-01 engine 4 is refused'
);

select is(
  pg_temp.v3_probe(
    array[
      $s$select set_config('miaouffrage.estimate_version_insert_contract', 'legacy_v1', true)$s$,
      $s$insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version)
         select 'a3210000-0000-4000-8000-000000000552', tenant_id, id, 52, 'draft', 3
         from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'$s$
    ],
    $a$select calc_engine_version::text from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000552'$a$
  ),
  'ok:1',
  'F-SQL-02 the legacy_v1 insertion contract always produces engine 1, even when 3 is requested'
);

select is(
  pg_temp.v3_probe(array[
    $s$select set_config('miaouffrage.estimate_version_insert_contract', 'duplicate_source', true)$s$,
    $s$insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version)
       select 'a3210000-0000-4000-8000-000000000553', tenant_id, id, 53, 'draft', 3
       from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-02 the duplicate_source insertion contract cannot produce engine 3'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version)
       values ('a3210000-0000-4000-8000-000000000554', public.current_tenant_id(), 'a3210000-0000-4000-8000-000000000010', 54, 'draft', 3)$s$
  ]),
  '42501 permission denied for table estimate_versions',
  'F-SQL-02 an authenticated caller cannot insert a version directly'
);

select is(
  pg_temp.v3_probe(array[
    $s$insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version,
         sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents)
       select 'a3210000-0000-4000-8000-000000000555', tenant_id, id, 55, 'draft', 3, 1.3, 1.2, 0, 0, 0
       from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'$s$
  ]),
  'ok',
  'F-SQL-02 only a contract-less postgres fixture can insert an engine 3 version'
);

-- ---------------------------------------------------------------------------
-- Fixture v3 (postgres, contrat d'écrivain par version). Sans M1, l'insertion échoue ici.
-- ---------------------------------------------------------------------------
-- M4 (2.5) : chaque v3 porte ses coefficients et ses montants v3 (CHECK de forme) ; la v2
-- témoin les garde nuls.
insert into public.estimate_versions (
  id,
  tenant_id,
  project_id,
  version_number,
  status,
  calc_engine_version,
  title,
  sale_coefficient_fo,
  sale_coefficient_mo,
  gross_ht_cents,
  discount_applied_cents,
  commercial_rounding_cents
)
select
  fixture.id,
  project.tenant_id,
  project.id,
  fixture.version_number,
  fixture.status,
  fixture.calc_engine_version,
  fixture.title,
  case when fixture.calc_engine_version = 3 then 1.3 end,
  case when fixture.calc_engine_version = 3 then 1.2 end,
  case when fixture.calc_engine_version = 3 then 0 end,
  case when fixture.calc_engine_version = 3 then 0 end,
  case when fixture.calc_engine_version = 3 then 0 end
from public.estimate_projects project
cross join (
  values
    ('a3210000-0000-4000-8000-000000000101'::uuid, 1, 'draft'::public.estimate_status, 3::smallint, 'V3 brouillon (écrivains)'),
    ('a3210000-0000-4000-8000-000000000102'::uuid, 2, 'sent'::public.estimate_status, 3::smallint, 'V3 envoyée (historique synthétique)'),
    ('a3210000-0000-4000-8000-000000000103'::uuid, 3, 'draft'::public.estimate_status, 3::smallint, 'V3 figée (invalidation)'),
    ('a3210000-0000-4000-8000-000000000104'::uuid, 4, 'draft'::public.estimate_status, 3::smallint, 'V3 non figée (revue)'),
    ('a3210000-0000-4000-8000-000000000105'::uuid, 5, 'draft'::public.estimate_status, 3::smallint, 'V3 en revue (file)'),
    ('a3210000-0000-4000-8000-000000000106'::uuid, 6, 'draft'::public.estimate_status, 3::smallint, 'V3 émission'),
    ('a3210000-0000-4000-8000-000000000107'::uuid, 7, 'draft'::public.estimate_status, 3::smallint, 'V3 réglages'),
    ('a3210000-0000-4000-8000-000000000108'::uuid, 8, 'draft'::public.estimate_status, 3::smallint, 'V3 vide (version zéro)'),
    ('a3210000-0000-4000-8000-000000000109'::uuid, 9, 'draft'::public.estimate_status, 1::smallint, 'V1 témoin')
) as fixture(id, version_number, status, calc_engine_version, title)
where project.id = 'a3210000-0000-4000-8000-000000000010';

-- Historique synthétique : les lignes d'une version envoyée ne peuvent être insérées que
-- déclencheur de révision suspendu (il refuse toute ligne d'une version finalisée).
alter table public.estimate_items
  disable trigger bump_estimate_content_revision_from_item;

create function pg_temp.v3_fixture_items(p_version_id uuid, p_items jsonb)
returns void
language plpgsql
as $fixture$
begin
  perform set_config('miaouffrage.estimate_v3_writer', p_version_id::text, true);
  insert into public.estimate_items (
    id,
    tenant_id,
    version_id,
    parent_id,
    item_type,
    position,
    title,
    description,
    aid,
    labor_role_id,
    quantity,
    unit_price_ht_cents,
    tax_rate_bp,
    k_fo,
    h_mo,
    h_mo_majoration,
    k_mo,
    pu_ht_cents,
    line_total_ht_cents,
    line_tax_cents,
    line_total_ttc_cents,
    h_mo_per_unit,
    fo_provision
  )
  select
    entry.id,
    version.tenant_id,
    version.id,
    entry.parent_id,
    entry.item_type,
    entry.position,
    entry.title,
    case when entry.item_type = 'line' then 'u' end,
    null,
    entry.labor_role_id,
    case when entry.item_type = 'line' then 2 end,
    case when entry.item_type = 'line' then 1000 end,
    case when entry.item_type = 'line' then 2000 end,
    case when entry.item_type = 'line' then 1 end,
    case when entry.item_type = 'line' then coalesce(entry.h_mo, 0) end,
    1,
    case when entry.item_type = 'line' then 1 end,
    case when entry.item_type = 'line' then 1000 end,
    case when entry.item_type = 'line' then 2000 end,
    case when entry.item_type = 'line' then 400 end,
    case when entry.item_type = 'line' then 2400 end,
    case when entry.item_type = 'line' then coalesce(entry.h_mo, 0) / 2 end,
    1 -- TI-534 : provision neutre, les montants figés de ces lignes sont ceux de FO = P × K FO
  from public.estimate_versions version
  cross join jsonb_to_recordset(p_items) as entry(
    id uuid,
    parent_id uuid,
    item_type public.estimate_item_type,
    position integer,
    title text,
    labor_role_id uuid,
    h_mo numeric
  )
  where version.id = p_version_id;
  perform set_config('miaouffrage.estimate_v3_writer', '', true);
end;
$fixture$;

select pg_temp.v3_fixture_items('a3210000-0000-4000-8000-000000000101', '[
  {"id":"a3210000-0000-4000-8000-000000000201","parent_id":null,"item_type":"section","position":1,"title":"Lot v3"},
  {"id":"a3210000-0000-4000-8000-000000000202","parent_id":"a3210000-0000-4000-8000-000000000201","item_type":"line","position":1,"title":"Ligne v3 avec main-d''oeuvre","labor_role_id":"a3210000-0000-4000-8000-000000000020","h_mo":1},
  {"id":"a3210000-0000-4000-8000-000000000203","parent_id":"a3210000-0000-4000-8000-000000000201","item_type":"line","position":2,"title":"Ligne v3 sans rôle"},
  {"id":"a3210000-0000-4000-8000-000000000212","parent_id":null,"item_type":"section","position":2,"title":"Lot v3 bis"}
]');
select pg_temp.v3_fixture_items('a3210000-0000-4000-8000-000000000102', '[
  {"id":"a3210000-0000-4000-8000-000000000204","parent_id":null,"item_type":"section","position":1,"title":"Lot v3 envoyé"},
  {"id":"a3210000-0000-4000-8000-000000000205","parent_id":"a3210000-0000-4000-8000-000000000204","item_type":"line","position":1,"title":"Ligne v3 envoyée","labor_role_id":"a3210000-0000-4000-8000-000000000022","h_mo":1}
]');
select pg_temp.v3_fixture_items('a3210000-0000-4000-8000-000000000103', '[
  {"id":"a3210000-0000-4000-8000-000000000213","parent_id":null,"item_type":"section","position":1,"title":"Lot v3 figé"},
  {"id":"a3210000-0000-4000-8000-000000000206","parent_id":"a3210000-0000-4000-8000-000000000213","item_type":"line","position":1,"title":"Ligne v3 figée","labor_role_id":"a3210000-0000-4000-8000-000000000021","h_mo":1}
]');
select pg_temp.v3_fixture_items('a3210000-0000-4000-8000-000000000104', '[
  {"id":"a3210000-0000-4000-8000-000000000214","parent_id":null,"item_type":"section","position":1,"title":"Lot v3 non figé"},
  {"id":"a3210000-0000-4000-8000-000000000207","parent_id":"a3210000-0000-4000-8000-000000000214","item_type":"line","position":1,"title":"Ligne v3 non figée"}
]');
select pg_temp.v3_fixture_items('a3210000-0000-4000-8000-000000000105', '[
  {"id":"a3210000-0000-4000-8000-000000000215","parent_id":null,"item_type":"section","position":1,"title":"Lot v3 en revue"},
  {"id":"a3210000-0000-4000-8000-000000000208","parent_id":"a3210000-0000-4000-8000-000000000215","item_type":"line","position":1,"title":"Ligne v3 en revue"}
]');
select pg_temp.v3_fixture_items('a3210000-0000-4000-8000-000000000106', '[
  {"id":"a3210000-0000-4000-8000-000000000209","parent_id":null,"item_type":"section","position":1,"title":"Lot émission"},
  {"id":"a3210000-0000-4000-8000-000000000210","parent_id":"a3210000-0000-4000-8000-000000000209","item_type":"line","position":1,"title":"Ligne émission"}
]');

-- La clé parente différée de ces insertions doit être vérifiée avant de modifier la table.
set constraints public.estimate_items_parent_id_fkey immediate;
set constraints public.estimate_items_parent_id_fkey deferred;
alter table public.estimate_items
  enable trigger bump_estimate_content_revision_from_item;

-- Le témoin v1 n'a pas besoin du contrat : la garde ne vise que le moteur 3.
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
select 'a3210000-0000-4000-8000-000000000216', version.tenant_id, version.id, 'section', 1, 'Lot v1 témoin'
from public.estimate_versions version
where version.id = 'a3210000-0000-4000-8000-000000000109';

insert into public.estimate_items (
  id, tenant_id, version_id, parent_id, item_type, position, title, description,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
)
select
  'a3210000-0000-4000-8000-000000000211', version.tenant_id, version.id, 'a3210000-0000-4000-8000-000000000216',
  'line', 1, 'Ligne v1 témoin', 'u', 1, 100, 2000, 1, 0, 1, 1, 100, 100, 20, 120
from public.estimate_versions version
where version.id = 'a3210000-0000-4000-8000-000000000109';

-- Gels synthétiques des v3 103 et 105 (contexte contenant un multiplicateur v2 que la file
-- d'approbation ne doit jamais exploiter pour une v3).
set local role service_role;
select set_config('miaouffrage.estimate_snapshot_freeze', 'on', true);
select set_config('miaouffrage.estimate_v3_writer', 'a3210000-0000-4000-8000-000000000103', true);
update public.estimate_versions
set calc_snapshot_context = '{"engine":3,"effective_margin_multiplier":1.25}'::jsonb
where id = 'a3210000-0000-4000-8000-000000000103';
update public.estimate_versions
set calc_snapshot_content_revision = content_revision
where id = 'a3210000-0000-4000-8000-000000000103';
select set_config('miaouffrage.estimate_v3_writer', 'a3210000-0000-4000-8000-000000000105', true);
update public.estimate_versions
set calc_snapshot_context = '{"engine":3,"effective_margin_multiplier":1.25}'::jsonb
where id = 'a3210000-0000-4000-8000-000000000105';
update public.estimate_versions
set calc_snapshot_content_revision = content_revision
where id = 'a3210000-0000-4000-8000-000000000105';
select set_config('miaouffrage.estimate_v3_writer', '', true);
select set_config('miaouffrage.estimate_snapshot_freeze', 'off', true);
reset role;

select is(
  (
    select array_agg(
      (version.calc_snapshot_content_revision = version.content_revision and version.calc_snapshot_context is not null)
      order by version.id
    )
    from public.estimate_versions version
    where version.id in ('a3210000-0000-4000-8000-000000000103', 'a3210000-0000-4000-8000-000000000105')
  ),
  array[true, true],
  'fixture: the trusted freeze path under the writer contract leaves both v3 snapshots fresh'
);

insert into public.draft_locks (version_id, user_id, tenant_id, expires_at, session_id)
select
  version.id,
  'a3210000-0000-4000-8000-000000000001',
  version.tenant_id,
  statement_timestamp() + interval '30 minutes',
  fixture.session_id
from public.estimate_versions version
join (
  values
    ('a3210000-0000-4000-8000-000000000101'::uuid, 'a3210000-0000-4000-8000-000000000301'::uuid),
    ('a3210000-0000-4000-8000-000000000107'::uuid, 'a3210000-0000-4000-8000-000000000302'::uuid),
    ('a3210000-0000-4000-8000-000000000106'::uuid, 'a3210000-0000-4000-8000-000000000303'::uuid)
) as fixture(version_id, session_id) on fixture.version_id = version.id;

insert into public.estimate_rules (id, tenant_id, rule_type, scope_type, threshold_value, action, is_active)
select
  'a3210000-0000-4000-8000-000000000410',
  project.tenant_id,
  'require_approval'::public.estimate_rule_type,
  'global'::public.estimate_rule_scope_type,
  0,
  'require_approval'::public.estimate_rule_action,
  true
from public.estimate_projects project
where project.id = 'a3210000-0000-4000-8000-000000000010';

insert into public.estimate_templates (id, tenant_id, created_by, name)
select 'a3210000-0000-4000-8000-000000000401', project.tenant_id, project.user_id, 'Modèle garde v3'
from public.estimate_projects project
where project.id = 'a3210000-0000-4000-8000-000000000010';

insert into public.estimate_template_items (id, tenant_id, template_id, item_type, position, title)
select 'a3210000-0000-4000-8000-000000000417', template.tenant_id, template.id, 'section', 1, 'Lot de modèle'
from public.estimate_templates template
where template.id = 'a3210000-0000-4000-8000-000000000401';

insert into public.estimate_template_items (
  id, tenant_id, template_id, parent_id, item_type, position, title, description, quantity, unit_price_ht_cents,
  tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
)
select
  'a3210000-0000-4000-8000-000000000402', template.tenant_id, template.id, 'a3210000-0000-4000-8000-000000000417',
  'line', 1, 'Ligne de modèle', 'u', 1, 1000, 2000, 1, 0, 1, 1000, 1000, 200, 1200
from public.estimate_templates template
where template.id = 'a3210000-0000-4000-8000-000000000401';

insert into public.estimate_assemblies (id, tenant_id, created_by, name)
select 'a3210000-0000-4000-8000-000000000403', project.tenant_id, project.user_id, 'Ouvrage garde v3'
from public.estimate_projects project
where project.id = 'a3210000-0000-4000-8000-000000000010';

insert into public.estimate_assembly_items (
  id, tenant_id, assembly_id, title, unit, default_quantity, position, cost_type, unit_cost_ht_cents
)
select 'a3210000-0000-4000-8000-000000000404', assembly.tenant_id, assembly.id, 'Robinet', 'u', 1, 1, 'material', 500
from public.estimate_assemblies assembly
where assembly.id = 'a3210000-0000-4000-8000-000000000403';

insert into public.takeoff_jobs (id, tenant_id, estimate_version_id, level, status, source_file_name, created_by)
select
  'a3210000-0000-4000-8000-000000000405',
  version.tenant_id,
  version.id,
  'A'::public.takeoff_job_level,
  'completed'::public.takeoff_job_status,
  'garde-v3.pdf',
  'a3210000-0000-4000-8000-000000000001'
from public.estimate_versions version
where version.id = 'a3210000-0000-4000-8000-000000000101';

insert into public.takeoff_items (
  id, tenant_id, job_id, designation, quantity, unit, confidence, evidence, source_file_name, source_page
)
select 'a3210000-0000-4000-8000-000000000406', job.tenant_id, job.id, 'Tube cuivre', 2, 'ml', 0.95, 'Repère localisé', job.source_file_name, 1
from public.takeoff_jobs job
where job.id = 'a3210000-0000-4000-8000-000000000405';

insert into public.estimate_structure_drafts (id, tenant_id, project_id, target_version_id, created_by, status)
select 'a3210000-0000-4000-8000-000000000407', version.tenant_id, version.project_id, version.id, 'a3210000-0000-4000-8000-000000000001', 'pending'
from public.estimate_versions version
where version.id = 'a3210000-0000-4000-8000-000000000101';

insert into public.estimate_version_zero_drafts (id, tenant_id, project_id, version_id, created_by, status)
select 'a3210000-0000-4000-8000-000000000408', version.tenant_id, version.project_id, version.id, 'a3210000-0000-4000-8000-000000000001', 'ia_a_revoir'
from public.estimate_versions version
where version.id = 'a3210000-0000-4000-8000-000000000108';

insert into public.estimate_generated_ouvrage_drafts (id, tenant_id, project_id, target_version_id, created_by, source_kind, status)
select 'a3210000-0000-4000-8000-000000000409', version.tenant_id, version.project_id, version.id, 'a3210000-0000-4000-8000-000000000001', 'free_text', 'pending'
from public.estimate_versions version
where version.id = 'a3210000-0000-4000-8000-000000000101';

-- Le client de validation directe ne peut ni remplacer une revue, ni approuver
-- une autre révision. Chaque sonde annule ses écritures sur la fixture 105.
create function pg_temp.direct_review_probe(
  actor uuid default 'a3210000-0000-4000-8000-000000000003',
  revision_delta int default 0
) returns text language sql as $probe$
  select format(
    'select public.open_estimate_review_cycle(%L, %L, %L, null, array[%L::uuid], null, %L::jsonb)',
    v.id, v.tenant_id, actor, 'a3210000-0000-4000-8000-000000000410',
    jsonb_build_object('source', 'admin_direct', 'expectedRevision', (v.content_revision + revision_delta)::text,
                       'previousCycleId', null, 'notificationChannels', jsonb_build_object('email', false)))
  from public.estimate_versions v where id = 'a3210000-0000-4000-8000-000000000105'
$probe$;

select is(pg_temp.v3_probe(array[
    'set local role service_role', pg_temp.direct_review_probe(),
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000003', true)$s$,
    $s$select public.decide_estimate_review_cycle(
      (select id from public.estimate_review_cycles where version_id = 'a3210000-0000-4000-8000-000000000105'),
      'approved', '[{"scope_type":"project","scope_id":null,"scope_label":"Test","comment":"Validation directe"}]'::jsonb
    )$s$,
    'reset role'
  ], $s$select concat_ws('|', c.decision, c.decided_by = c.requested_by, c.decided_by = c.assigned_reviewer_id,
           c.decided_at is not null, a.status, note.comment)
      from public.estimate_review_cycles c join public.estimate_approvals a on a.review_cycle_id = c.id
      join public.estimate_review_comments note on note.cycle_id = c.id
      where c.version_id = 'a3210000-0000-4000-8000-000000000105'$s$),
  'ok:approved|t|t|t|approved|Validation directe', 'Direct review records the admin, time, approval and decision comment');

select is(pg_temp.v3_probe(array['set local role service_role', pg_temp.direct_review_probe(revision_delta => 1)]),
  '40001 ESTIMATE_DIRECT_REVIEW_CONFLICT', 'A changed draft refuses the direct review');

select is(pg_temp.v3_probe(array['set local role service_role',
  pg_temp.direct_review_probe('a3210000-0000-4000-8000-000000000001')]),
  'P0001 ESTIMATE_REVIEW_ASSIGNED_REVIEWER_INVALID', 'An engineer cannot self-review');

-- La validation directe ouvre et tranche la revue dans une seule transaction.
create function pg_temp.direct_approval_probe(
  actor uuid default 'a3210000-0000-4000-8000-000000000003',
  revision_delta int default 0,
  comments jsonb default '[{"scope_type":"project","scope_id":null,"scope_label":"Test","comment":"Validation directe"}]'
) returns text language sql as $probe$
  select format(
    'select public.approve_estimate_directly(%L, %L, %L, array[%L::uuid], %s, null, %L::jsonb, %L::jsonb)',
    v.id, v.tenant_id, actor, 'a3210000-0000-4000-8000-000000000410', v.content_revision + revision_delta,
    comments, '{"source":"other","notificationChannels":{"email":false}}')
  from public.estimate_versions v where id = 'a3210000-0000-4000-8000-000000000105'
$probe$;

-- Même appel, dont l'échec est rattrapé comme le ferait l'annulation de la requête :
-- la suite de la sonde voit ce qui reste en base.
create function pg_temp.refused_direct_approval(call text) returns text language sql as $probe$
  select format($do$do $call$ begin
    execute %L;
    raise exception 'DIRECT_APPROVAL_ACCEPTED';
  exception when others then
    if sqlerrm = 'DIRECT_APPROVAL_ACCEPTED' then raise; end if;
    perform set_config('test.direct_refusal', sqlstate || ' ' || sqlerrm, true);
  end $call$$do$, call)
$probe$;

create function pg_temp.direct_review_trace() returns text language sql as $probe$
  select concat_ws('|', current_setting('test.direct_refusal', true),
    (select count(*) from public.estimate_review_cycles where version_id = v.id),
    (select count(*) from public.estimate_approvals where version_id = v.id),
    (select count(*) from public.estimate_review_comments where version_id = v.id),
    (select count(*) from public.estimate_version_events where estimate_version_id = v.id
      and event_type in ('approval_submitted', 'approval_decided')))
  from public.estimate_versions v where id = 'a3210000-0000-4000-8000-000000000105'
$probe$;

select is(pg_temp.v3_probe(array[
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    'set local role service_role', pg_temp.direct_approval_probe(), 'reset role'
  ], $s$select concat_ws('|', c.decision, c.decided_by = 'a3210000-0000-4000-8000-000000000003',
           c.requested_by = c.decided_by, c.assigned_reviewer_id = c.decided_by, c.decided_at > c.requested_at,
           a.status, a.approved_by = c.decided_by, a.approved_content_revision = v.content_revision, note.comment,
           note.created_by = c.decided_by,
           (select string_agg(e.event_type, '>' order by e.occurred_at) from public.estimate_version_events e
             where e.estimate_version_id = v.id and e.event_type in ('approval_submitted', 'approval_decided')
               and e.created_by = c.decided_by),
           (select e.metadata ->> 'source' from public.estimate_version_events e
             where e.estimate_version_id = v.id and e.event_type = 'approval_submitted'),
           current_setting('request.jwt.claim.sub') = 'a3210000-0000-4000-8000-000000000001')
      from public.estimate_versions v
      join public.estimate_review_cycles c on c.version_id = v.id
      join public.estimate_approvals a on a.review_cycle_id = c.id
      join public.estimate_review_comments note on note.cycle_id = c.id
      where v.id = 'a3210000-0000-4000-8000-000000000105'$s$),
  'ok:approved|t|t|t|t|approved|t|t|Validation directe|t|approval_submitted>approval_decided|admin_direct|t',
  'A direct approval records the admin and both events in order, then restores the caller');

select is(pg_temp.v3_probe(array[
    'set local role service_role',
    pg_temp.refused_direct_approval(pg_temp.direct_approval_probe(comments => '{}')),
    'reset role'
  ], 'select pg_temp.direct_review_trace()'),
  'ok:22023 ESTIMATE_REVIEW_COMMENTS_INVALID|0|0|0|0', 'A refused decision leaves no open review');

select is(pg_temp.v3_probe(array[
    'set local role service_role',
    pg_temp.refused_direct_approval(pg_temp.direct_approval_probe(comments => '{}')),
    pg_temp.direct_approval_probe(),
    'reset role'
  ], $s$select decision::text from public.estimate_review_cycles
      where version_id = 'a3210000-0000-4000-8000-000000000105'$s$),
  'ok:approved', 'The same direct approval succeeds after a refused decision');

select is(pg_temp.v3_probe(array[
    $s$insert into private.tenant_role_revisions (tenant_id, revision, actor_id, roles)
       select tenant_id, 1, 'a3210000-0000-4000-8000-000000000003',
         '{"admin":{"open":"all","edit":"all","approve":false}}'::jsonb
       from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'$s$,
    'set local role service_role',
    pg_temp.refused_direct_approval(pg_temp.direct_approval_probe()),
    'reset role'
  ], 'select pg_temp.direct_review_trace()'),
  'ok:42501 insufficient_privilege|0|0|0|0', 'The role policy of the admin applies and leaves no open review');

select is(pg_temp.v3_probe(array['set local role service_role', pg_temp.direct_approval_probe(revision_delta => 1)]),
  '40001 ESTIMATE_DIRECT_REVIEW_CONFLICT', 'A changed draft refuses the atomic direct approval');

select is(pg_temp.v3_probe(array['set local role service_role',
  pg_temp.direct_approval_probe('a3210000-0000-4000-8000-000000000001')]),
  'P0001 ESTIMATE_REVIEW_ASSIGNED_REVIEWER_INVALID', 'An engineer cannot approve directly');

select is(pg_temp.v3_probe(array['set local role authenticated', pg_temp.direct_approval_probe()]),
  '42501 permission denied for function approve_estimate_directly', 'A member cannot call the direct approval');

-- La v3 105 entre en revue par le chemin applicatif (gel frais exigé, M1 compris).
set local role service_role;
select public.open_estimate_review_cycle(
  'a3210000-0000-4000-8000-000000000105',
  (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
  'a3210000-0000-4000-8000-000000000001',
  'a3210000-0000-4000-8000-000000000003',
  array['a3210000-0000-4000-8000-000000000410'::uuid],
  null,
  '{}'::jsonb
);
reset role;

-- ---------------------------------------------------------------------------
select is(pg_temp.v3_probe(array['set local role service_role', pg_temp.direct_review_probe()]),
  '40001 ESTIMATE_DIRECT_REVIEW_CONFLICT', 'A direct approval cannot supersede a concurrent request');

select is(pg_temp.v3_probe(array['set local role service_role', pg_temp.direct_approval_probe()]),
  '40001 ESTIMATE_DIRECT_REVIEW_CONFLICT', 'An atomic direct approval cannot decide a concurrent request');

select is(pg_temp.v3_probe(array['set local role service_role',
    $s$select public.approve_own_estimate_review('a3210000-0000-4000-8000-000000000003', tenant_id, id, '[]'::jsonb)
       from public.estimate_review_cycles where version_id = 'a3210000-0000-4000-8000-000000000105'$s$]),
  '42501 ESTIMATE_REVIEW_OPEN_FORBIDDEN', 'The direct decision refuses a review requested by someone else');

-- F-SQL-04 à F-SQL-07 : gouvernance v2 héritée par la v3.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.v3_probe(array[
    $s$update public.estimate_items set title = 'Titre modifié' where id = 'a3210000-0000-4000-8000-000000000205'$s$
  ]),
  '42501 ESTIMATE_VERSION_READ_ONLY',
  'F-SQL-04 a line of a sent v3 is immutable, even for a neutral column'
);

select is(
  pg_temp.v3_probe(array[
    $s$delete from public.estimate_items where id = 'a3210000-0000-4000-8000-000000000205'$s$
  ]),
  '42501 ESTIMATE_VERSION_READ_ONLY',
  'F-SQL-04 a line of a sent v3 cannot be deleted'
);

select is(
  pg_temp.v3_probe(array[
    'set local role service_role',
    $s$select set_config('miaouffrage.estimate_v3_writer', 'a3210000-0000-4000-8000-000000000102', true)$s$,
    $s$update public.estimate_items set quantity = 3 where id = 'a3210000-0000-4000-8000-000000000205'$s$
  ]),
  '42501 ESTIMATE_VERSION_READ_ONLY',
  'F-SQL-04 the writer contract never reopens a sent v3'
);

select is(
  pg_temp.v3_probe(array[
    $s$update public.estimate_projects set user_id = 'a3210000-0000-4000-8000-000000000002' where id = 'a3210000-0000-4000-8000-000000000010'$s$
  ]),
  '23503 ESTIMATE_PROJECT_OWNER_LABOR_ROLE_MISMATCH',
  'F-SQL-05 a project owner change is refused while a v3 line uses a role of the current owner'
);

select is(
  pg_temp.v3_probe(array[
    $s$update public.labor_roles set user_id = 'a3210000-0000-4000-8000-000000000002' where id = 'a3210000-0000-4000-8000-000000000020'$s$
  ]),
  '23503 ESTIMATE_LABOR_ROLE_ASSIGNMENT_IN_USE',
  'F-SQL-05 a labor role used by a v3 line cannot move to another owner'
);

select is(
  pg_temp.v3_probe(array[
    $s$delete from public.labor_roles where id = 'a3210000-0000-4000-8000-000000000020'$s$
  ]),
  '23503 ESTIMATE_LABOR_ROLE_ASSIGNMENT_IN_USE',
  'F-SQL-05 a labor role used by a v3 line cannot be deleted'
);

select is(
  pg_temp.v3_probe(array[
    $s$select set_config('miaouffrage.estimate_v3_writer', 'a3210000-0000-4000-8000-000000000101', true)$s$,
    $s$insert into public.estimate_items (
         id, tenant_id, version_id, parent_id, item_type, position, title, labor_role_id,
         quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
         pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
       )
       select 'a3210000-0000-4000-8000-000000000560', tenant_id, id, 'a3210000-0000-4000-8000-000000000201', 'line', 9,
         'Ligne au rôle étranger', 'a3210000-0000-4000-8000-000000000023', 1, 0, 2000, 1, 1, 1, 1, 0, 0, 0, 0
       from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'$s$
  ]),
  '23503 ESTIMATE_LABOR_ROLE_OWNER_MISMATCH',
  'F-SQL-05 a v3 line cannot reference a labor role of another owner, even under the writer contract'
);

select is(
  pg_temp.v3_probe(
    array[$s$update public.labor_roles set hourly_rate_cents = 4100 where id = 'a3210000-0000-4000-8000-000000000021'$s$],
    $a$select (calc_snapshot_content_revision is null and calc_snapshot_context is null)::text
       from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000103'$a$
  ),
  'ok:true',
  'F-SQL-06 an hourly-rate change invalidates the frozen snapshot of a v3 draft'
);

select is(
  pg_temp.v3_probe(
    array[$s$insert into public.feature_flags (tenant_id, flag_key, enabled)
             select tenant_id, 'EST_031_LABOR_SPLIT', true from public.estimate_projects
             where id = 'a3210000-0000-4000-8000-000000000010'$s$],
    $a$select (calc_snapshot_content_revision is null and calc_snapshot_context is null)::text
       from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000103'$a$
  ),
  'ok:true',
  'F-SQL-06 a labor-split flag change invalidates the frozen snapshot of a v3 draft'
);

select is(
  pg_temp.v3_probe(array[
    'set local role service_role',
    $s$select public.open_estimate_review_cycle(
         'a3210000-0000-4000-8000-000000000104',
         (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
         'a3210000-0000-4000-8000-000000000001',
         'a3210000-0000-4000-8000-000000000003',
         array['a3210000-0000-4000-8000-000000000410'::uuid],
         null,
         '{}'::jsonb
       )$s$
  ]),
  '40001 ESTIMATE_SNAPSHOT_STALE',
  'F-SQL-07 a review cannot open on a v3 draft without a fresh snapshot'
);

select is(
  pg_temp.v3_probe(array[
    $s$insert into public.estimate_review_cycles (tenant_id, version_id, cycle_number, requested_by)
       select tenant_id, id, 1, 'a3210000-0000-4000-8000-000000000001'
       from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000104'$s$
  ]),
  '40001 ESTIMATE_SNAPSHOT_STALE',
  'F-SQL-07 a review cycle row cannot capture a v3 draft without a fresh snapshot'
);

select is(
  pg_temp.v3_probe(array[
    $s$update public.estimate_versions set calc_engine_version = 2 where id = 'a3210000-0000-4000-8000-000000000101'$s$
  ]),
  '42501 ESTIMATE_CALC_ENGINE_VERSION_IMMUTABLE',
  'F-SQL-02 the engine of a v3 version is immutable'
);

select is(
  pg_temp.v3_probe(array[
    'set local role service_role',
    $s$select set_config('miaouffrage.estimate_v3_writer', 'a3210000-0000-4000-8000-000000000101', true)$s$,
    $s$update public.estimate_versions set calc_engine_version = 2 where id = 'a3210000-0000-4000-8000-000000000101'$s$
  ]),
  '42501 ESTIMATE_CALC_ENGINE_VERSION_IMMUTABLE',
  'F-SQL-02 the writer contract cannot downgrade a v3 to engine 2'
);

-- ---------------------------------------------------------------------------
-- F-SQL-08 et F-SQL-09 : émission d'une v3 gouvernée par son nom. Réalignées en 2.7 (M5) : le refus
-- général de M1 (ESTIMATE_V3_EMISSION_NOT_READY) est levé, l'appariement moteur ⇔ contrat client et
-- la fraîcheur v2 héritée le remplacent (docs/testing/estimate-engine-v3-2.7.md, « Implémentation
-- SQL (M5) »). Le parcours d'émission v3 complet est prouvé par estimate-offer-contract-v2.test.sql.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.v3_probe(array[
    $s$insert into public.estimate_documents (
         tenant_id, version_id, status, generation_token, generation_purpose,
         generation_content_revision, generation_started_at
       )
       select tenant_id, id, 'processing', gen_random_uuid(), 'manual', content_revision, now()
       from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000106'$s$
  ]),
  'ok',
  'F-SQL-09 a v3 document generation can be claimed (contract-less processing row, M5)'
);

select is(
  pg_temp.v3_probe(array[
    $s$insert into public.estimate_documents (tenant_id, version_id, status, last_error, client_contract_version, client_contract_snapshot)
       select tenant_id, id, 'failed', 'essai', 1, '{}'::jsonb
       from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000106'$s$
  ]),
  '23514 OFFER_CLIENT_CONTRACT_ENGINE_MISMATCH',
  'F-SQL-09 no document row of a v3 can carry the client contract 1, whatever its status (M5 pairing)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role service_role',
    $s$update public.estimate_versions set status = 'sending' where id = 'a3210000-0000-4000-8000-000000000106'$s$
  ]),
  '40001 ESTIMATE_SNAPSHOT_STALE',
  'F-SQL-08 a never-frozen v3 draft cannot move to sending (inherited freshness, M5)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role service_role',
    $s$update public.estimate_versions set status = 'sent' where id = 'a3210000-0000-4000-8000-000000000106'$s$
  ]),
  '40001 ESTIMATE_SNAPSHOT_STALE',
  'F-SQL-08 a never-frozen v3 draft cannot move to sent (inherited freshness, M5)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role service_role',
    $s$update public.estimate_versions set status = 'sending' where id = 'a3210000-0000-4000-8000-000000000103'$s$
  ]),
  '23514 ESTIMATE_SNAPSHOT_INVALID',
  'F-SQL-08 a v3 whose snapshot is fresh but whose frozen lines are incomplete cannot move to sending (M5)'
);

select is(
  pg_temp.v3_probe(
    null,
    $a$select public.estimate_offer_client_items_match(
         '{"rows":[
           {"id":"a3210000-0000-4000-8000-000000000209","kind":"section","parentId":null,"position":1,"title":"Lot émission"},
           {"id":"a3210000-0000-4000-8000-000000000210","kind":"line","parentId":"a3210000-0000-4000-8000-000000000209","position":1,"title":"Ligne émission","quantity":2,"unit":"u"}
         ]}'::jsonb,
         version
       )::text
       from public.estimate_versions version where version.id = 'a3210000-0000-4000-8000-000000000106'$a$
  ),
  'ok:false',
  'F-SQL-09 the client-contract item match is false for a v3, even when the rows match'
);

-- ---------------------------------------------------------------------------
-- F-SQL-10 : contrat d'écrivain, écritures directes.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.v3_probe(array[
    $s$insert into public.estimate_items (
         id, tenant_id, version_id, parent_id, item_type, position, title, description,
         quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
         pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
       )
       select 'a3210000-0000-4000-8000-000000000561', tenant_id, id, 'a3210000-0000-4000-8000-000000000201', 'line', 9,
         'Ligne directe', 'u', 1, 100, 2000, 1, 0, 1, 1, 100, 100, 20, 120
       from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 a direct line insertion into a v3 without the writer contract is refused'
);

select is(
  pg_temp.v3_probe(array[
    $s$insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
       select 'a3210000-0000-4000-8000-000000000562', tenant_id, id, 'section', 9, 'Section directe'
       from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 a direct section insertion into a v3 without the writer contract is refused'
);

select is(
  pg_temp.v3_probe(array[
    $s$update public.estimate_items set quantity = 5 where id = 'a3210000-0000-4000-8000-000000000202'$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 a calculation column of a v3 line cannot change without the writer contract (postgres)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$update public.estimate_items set unit_price_ht_cents = 1500 where id = 'a3210000-0000-4000-8000-000000000202'$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 a direct authenticated update of a v3 line price is refused'
);

select is(
  pg_temp.v3_probe(array[
    'set local role service_role',
    $s$update public.estimate_items set k_fo = 1.5 where id = 'a3210000-0000-4000-8000-000000000202'$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 a service-role update of a v3 line coefficient is refused without the writer contract'
);

select is(
  pg_temp.v3_probe(array[
    $s$select set_config('miaouffrage.estimate_v3_writer', 'a3210000-0000-4000-8000-000000000107', true)$s$,
    $s$update public.estimate_items set h_mo = 2 where id = 'a3210000-0000-4000-8000-000000000202'$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 a writer contract bound to another version does not open this v3'
);

select is(
  pg_temp.v3_probe(
    array[
      $s$select set_config('miaouffrage.estimate_v3_writer', 'a3210000-0000-4000-8000-000000000101', true)$s$,
      $s$update public.estimate_items set quantity = 5 where id = 'a3210000-0000-4000-8000-000000000202'$s$
    ],
    $a$select quantity::text from public.estimate_items where id = 'a3210000-0000-4000-8000-000000000202'$a$
  ),
  'ok:5.000',
  'F-SQL-10 the writer contract bound to this version allows a calculation write'
);

select is(
  pg_temp.v3_probe(array[
    $s$update public.estimate_items set title = 'Ligne renommée', position = 7, aid = 'V3-AID' where id = 'a3210000-0000-4000-8000-000000000202'$s$
  ]),
  'ok',
  'F-SQL-10 neutral line columns (title, position, aid) stay writable without the contract'
);

select is(
  pg_temp.v3_probe(array[
    $s$update public.estimate_items set parent_id = 'a3210000-0000-4000-8000-000000000212', position = 1 where id = 'a3210000-0000-4000-8000-000000000203'$s$
  ]),
  'ok',
  'F-SQL-10 moving a v3 line to another section (parent_id) stays writable without the contract'
);

-- Revue Codex de la PR #33 (2.5, docs/testing/estimate-engine-v3-2.5.md §10.6) : réécriture délibérée, écart
-- assumé à D2 (« les suppressions restent libres »). Une suppression directe laissait le brut, la remise, le HT,
-- la TVA et le TTC stockés d'une v3 différents de ses lignes ; hors contrat d'écrivain, elle est refusée (le lot
-- supprime et recalcule ; les cascades d'une version ou d'une affaire supprimée restent admises, F25-25).
select is(
  pg_temp.v3_probe(array[
    $s$delete from public.estimate_items where id = 'a3210000-0000-4000-8000-000000000203'$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 deleting a line of a v3 draft needs the writer contract (review of 2.5: stored totals never go stale)'
);

select is(
  array[
    pg_temp.v3_probe(array['set local role service_role', $s$update public.estimate_versions set margin_bp = 1500 where id = 'a3210000-0000-4000-8000-000000000101'$s$]),
    pg_temp.v3_probe(array['set local role service_role', $s$update public.estimate_versions set margin_multiplier = 1.3 where id = 'a3210000-0000-4000-8000-000000000101'$s$]),
    pg_temp.v3_probe(array['set local role service_role', $s$update public.estimate_versions set global_coefficient = 1.1 where id = 'a3210000-0000-4000-8000-000000000101'$s$]),
    pg_temp.v3_probe(array['set local role service_role', $s$update public.estimate_versions set discount_bp = 500 where id = 'a3210000-0000-4000-8000-000000000101'$s$]),
    pg_temp.v3_probe(array['set local role service_role', $s$update public.estimate_versions set discount_amount_cents = 101 where id = 'a3210000-0000-4000-8000-000000000101'$s$]),
    pg_temp.v3_probe(array['set local role service_role', $s$update public.estimate_versions set tax_rate_bp = 1000 where id = 'a3210000-0000-4000-8000-000000000101'$s$]),
    pg_temp.v3_probe(array['set local role service_role', $s$update public.estimate_versions set rounding_mode = 'down' where id = 'a3210000-0000-4000-8000-000000000101'$s$]),
    pg_temp.v3_probe(array['set local role service_role', $s$update public.estimate_versions set contractor_role = 'subcontractor' where id = 'a3210000-0000-4000-8000-000000000101'$s$]),
    pg_temp.v3_probe(array['set local role service_role', $s$update public.estimate_versions set total_ht_cents = 100, total_tax_cents = 20, total_ttc_cents = 120 where id = 'a3210000-0000-4000-8000-000000000101'$s$])
  ],
  array_fill('0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED'::text, array[9]),
  'F-SQL-10 margins, coefficient, discount, tax, rounding, contractor role and totals of a v3 need the writer contract'
);

select is(
  pg_temp.v3_probe(array[
    'set local role service_role',
    $s$select set_config('miaouffrage.estimate_snapshot_freeze', 'on', true)$s$,
    $s$update public.estimate_versions set calc_snapshot_context = '{"engine":3}'::jsonb where id = 'a3210000-0000-4000-8000-000000000101'$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 the v2 freeze marker alone cannot write a v3 snapshot'
);

select is(
  pg_temp.v3_probe(array[
    'set local role service_role',
    $s$update public.estimate_versions set title = 'V3 renommée', validite_jours = 45 where id = 'a3210000-0000-4000-8000-000000000101'$s$
  ]),
  'ok',
  'F-SQL-10 non-calculation version columns stay writable without the contract'
);

select is(
  array[
    pg_temp.v3_probe(array[
      $s$insert into public.estimate_items (
           id, tenant_id, version_id, parent_id, item_type, position, title, description,
           quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
           pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
         )
         select 'a3210000-0000-4000-8000-000000000563', tenant_id, id, 'a3210000-0000-4000-8000-000000000216',
           'line', 2, 'Ligne v2 libre', 'u', 1, 100, 2000, 1, 0, 1, 1, 100, 100, 20, 120
         from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000109'$s$
    ]),
    pg_temp.v3_probe(array[
      $s$update public.estimate_items set quantity = 4 where id = 'a3210000-0000-4000-8000-000000000211'$s$
    ]),
    pg_temp.v3_probe(array[
      'set local role service_role',
      $s$update public.estimate_versions set margin_bp = 1500 where id = 'a3210000-0000-4000-8000-000000000109'$s$
    ])
  ],
  array['ok', 'ok', 'ok'],
  'F-SQL-10 the writer contract does not touch a v2 draft'
);

-- ---------------------------------------------------------------------------
-- F-SQL-10 : écrivains applicatifs non adaptés (RPC). Le propriétaire détient le verrou.
-- ---------------------------------------------------------------------------
-- M4 (2.5, §1.7) : le lot a une branche v3. L'ancien contrat (pied v2 à trois clés) est refusé
-- sans rien écrire ; une projection v3 décalée d'un centime aussi (D12) ; la projection v3 exacte
-- de toutes les lignes (PU 4 300 et 1 300, TVA 20 % par taux) est validée.
select is(
  array[
  pg_temp.v3_probe(
    array[
      'set local role authenticated',
      $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
      $s$create temporary table v3_batch_result on commit drop as
         select public.commit_estimate_batch(
           'a3210000-0000-4000-8000-000000000101',
           gen_random_uuid(),
           (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
           'a3210000-0000-4000-8000-000000000301',
           '[{"op":"create","data":{"item_type":"section","title":"Lot par lot"}}]'::jsonb,
           '[{"index":0,"id":"a3210000-0000-4000-8000-000000000570"}]'::jsonb,
           '[]'::jsonb,
           '{"total_ht_cents":0,"total_tax_cents":0,"total_ttc_cents":0}'::jsonb,
           jsonb_build_object(
             'labor_roles', jsonb_build_array(jsonb_build_object(
               'id', 'a3210000-0000-4000-8000-000000000020',
               'tenant_id', (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
               'user_id', 'a3210000-0000-4000-8000-000000000001',
               'hourly_rate_cents', 5000)),
             'margin_tiers', '[]'::jsonb,
             'labor_split_flag', null),
           null
         ) as response$s$
    ],
    $a$select (response->>'committed') || ' ' ||
         coalesce((select result->>'code' from jsonb_array_elements(response->'results') result where result->>'status' = 'error' limit 1), '-') || ' ' ||
         (select count(*) from public.estimate_items where version_id = 'a3210000-0000-4000-8000-000000000101')::text
       from v3_batch_result$a$
  ),
  pg_temp.v3_probe(
    array[
      'set local role authenticated',
      $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
      $s$create temporary table v3_batch_result on commit drop as
         select public.commit_estimate_batch(
           'a3210000-0000-4000-8000-000000000101',
           gen_random_uuid(),
           (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
           'a3210000-0000-4000-8000-000000000301',
           '[{"op":"create","data":{"item_type":"section","title":"Lot par lot"}}]'::jsonb,
           '[{"index":0,"id":"a3210000-0000-4000-8000-000000000570"}]'::jsonb,
           '[{"id":"a3210000-0000-4000-8000-000000000202","pu_ht_cents":4301,"line_total_ht_cents":8600,"line_tax_cents":1720,"line_total_ttc_cents":10320},{"id":"a3210000-0000-4000-8000-000000000203","pu_ht_cents":1300,"line_total_ht_cents":2600,"line_tax_cents":520,"line_total_ttc_cents":3120}]'::jsonb,
           '{"total_ht_cents":11200,"total_tax_cents":2240,"total_ttc_cents":13440,"gross_ht_cents":11200,"discount_applied_cents":0,"commercial_rounding_cents":0}'::jsonb,
           jsonb_build_object(
             'labor_roles', jsonb_build_array(jsonb_build_object(
               'id', 'a3210000-0000-4000-8000-000000000020',
               'tenant_id', (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
               'user_id', 'a3210000-0000-4000-8000-000000000001',
               'hourly_rate_cents', 5000)),
             'margin_tiers', '[]'::jsonb,
             'labor_split_flag', null),
           null
         ) as response$s$
    ],
    $a$select (response->>'committed') || ' ' ||
         coalesce((select result->>'code' from jsonb_array_elements(response->'results') result where result->>'status' = 'error' limit 1), '-') || ' ' ||
         (select count(*) from public.estimate_items where version_id = 'a3210000-0000-4000-8000-000000000101')::text
       from v3_batch_result$a$
  ),
  pg_temp.v3_probe(
    array[
      'set local role authenticated',
      $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
      $s$create temporary table v3_batch_result on commit drop as
         select public.commit_estimate_batch(
           'a3210000-0000-4000-8000-000000000101',
           gen_random_uuid(),
           (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
           'a3210000-0000-4000-8000-000000000301',
           '[{"op":"create","data":{"item_type":"section","title":"Lot par lot"}}]'::jsonb,
           '[{"index":0,"id":"a3210000-0000-4000-8000-000000000570"}]'::jsonb,
           '[{"id":"a3210000-0000-4000-8000-000000000202","pu_ht_cents":4300,"line_total_ht_cents":8600,"line_tax_cents":1720,"line_total_ttc_cents":10320},{"id":"a3210000-0000-4000-8000-000000000203","pu_ht_cents":1300,"line_total_ht_cents":2600,"line_tax_cents":520,"line_total_ttc_cents":3120}]'::jsonb,
           '{"total_ht_cents":11200,"total_tax_cents":2240,"total_ttc_cents":13440,"gross_ht_cents":11200,"discount_applied_cents":0,"commercial_rounding_cents":0}'::jsonb,
           jsonb_build_object(
             'labor_roles', jsonb_build_array(jsonb_build_object(
               'id', 'a3210000-0000-4000-8000-000000000020',
               'tenant_id', (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
               'user_id', 'a3210000-0000-4000-8000-000000000001',
               'hourly_rate_cents', 5000)),
             'margin_tiers', '[]'::jsonb,
             'labor_split_flag', null),
           null
         ) as response$s$
    ],
    $a$select (response->>'committed') || ' ' ||
         coalesce((select result->>'code' from jsonb_array_elements(response->'results') result where result->>'status' = 'error' limit 1), '-') || ' ' ||
         (select count(*) from public.estimate_items where version_id = 'a3210000-0000-4000-8000-000000000101')::text
       from v3_batch_result$a$
  )
  ],
  array['22023 ESTIMATE_BATCH_INVALID_INPUT', '22023 ESTIMATE_BATCH_PROJECTION_MISMATCH', 'ok:true - 5'],
  'F-SQL-10 commit_estimate_batch writes a v3 only with the v3 footer and the exact v3 projection (M4)'
);

-- Revue Codex de la PR #59 (G2, 2.8b) : commit_estimate_batch est ouverte à authenticated ; un membre qui tient le
-- verrou d'un brouillon peut l'appeler directement avec une provenance forgée dans p_created_ids. La base refuse par
-- son nom toute référence (import, mapping, ligne mappée, document source) d'une autre entreprise que la version
-- cible, et n'écrit rien. Une référence inconnue (supprimée depuis) reste admise ; un membre qui étiquette ses
-- propres lignes avec une référence de sa propre entreprise est une limite acceptée (docs/testing/estimate-engine-v3-2.8b.md).
-- Isolation : l'application n'envoie jamais de provenance étrangère, aucun parcours ne passe par cet appel direct.
insert into public.estimate_projects (id, tenant_id, user_id, name, is_archived)
select 'a3210000-0000-4000-8000-000000000011', membership.tenant_id, membership.user_id, 'Projet d''une autre entreprise', false
from public.tenant_memberships membership
where membership.user_id = 'a3210000-0000-4000-8000-000000000002'
  and membership.tenant_id <> (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010');

insert into public.dpgf_imports (id, tenant_id, user_id, filename, source_format, status, row_count, parse_mode, project_id)
select fixture.id, project.tenant_id, project.user_id, fixture.filename, 'xlsx', 'completed', 1, 'server', project.id
from (values
    ('a3210000-0000-4000-8000-0000000006a0'::uuid, 'a3210000-0000-4000-8000-000000000011'::uuid, 'DPGF autre entreprise.xlsx'),
    ('a3210000-0000-4000-8000-0000000006a1'::uuid, 'a3210000-0000-4000-8000-000000000010'::uuid, 'DPGF même entreprise.xlsx')
  ) as fixture(id, project_id, filename)
join public.estimate_projects project on project.id = fixture.project_id;

insert into public.dpgf_rows_mapped (id, tenant_id, import_id, payload, status)
select 'a3210000-0000-4000-8000-0000000006a2', tenant_id, id, '{"designation":"ligne étrangère"}'::jsonb, 'mapped'
from public.dpgf_imports where id = 'a3210000-0000-4000-8000-0000000006a0';

insert into public.dpgf_mappings (id, tenant_id, import_id, status, column_mapping)
select 'a3210000-0000-4000-8000-0000000006a5', tenant_id, id, 'applied', '{}'::jsonb
from public.dpgf_imports where id = 'a3210000-0000-4000-8000-0000000006a0';

insert into public.affaire_intake_uploads (id, tenant_id, project_id, status)
select 'a3210000-0000-4000-8000-0000000006a3', tenant_id, id, 'ready'
from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000011';

insert into public.affaire_intake_documents (id, tenant_id, project_id, upload_id, file_name, upload_status)
select 'a3210000-0000-4000-8000-0000000006a4', tenant_id, project_id, id, 'CCTP autre entreprise.pdf', 'uploaded'
from public.affaire_intake_uploads where id = 'a3210000-0000-4000-8000-0000000006a3';

create function pg_temp.v3_copy_with_metadata(p_metadata jsonb)
returns text
language sql
as $copy$
  select pg_temp.v3_probe(
    array[
      'set local role authenticated',
      $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
      format($s$create temporary table v3_batch_result on commit drop as
         select public.commit_estimate_batch(
           'a3210000-0000-4000-8000-000000000101',
           gen_random_uuid(),
           (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
           'a3210000-0000-4000-8000-000000000301',
           '[{"op":"create","data":{"item_type":"section","title":"Lot copié"}}]'::jsonb,
           jsonb_build_array(jsonb_build_object('index', 0, 'id', 'a3210000-0000-4000-8000-000000000570', 'source_metadata', %L::jsonb)),
           '[{"id":"a3210000-0000-4000-8000-000000000202","pu_ht_cents":4300,"line_total_ht_cents":8600,"line_tax_cents":1720,"line_total_ttc_cents":10320},{"id":"a3210000-0000-4000-8000-000000000203","pu_ht_cents":1300,"line_total_ht_cents":2600,"line_tax_cents":520,"line_total_ttc_cents":3120}]'::jsonb,
           '{"total_ht_cents":11200,"total_tax_cents":2240,"total_ttc_cents":13440,"gross_ht_cents":11200,"discount_applied_cents":0,"commercial_rounding_cents":0}'::jsonb,
           jsonb_build_object(
             'labor_roles', jsonb_build_array(jsonb_build_object(
               'id', 'a3210000-0000-4000-8000-000000000020',
               'tenant_id', (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
               'user_id', 'a3210000-0000-4000-8000-000000000001',
               'hourly_rate_cents', 5000)),
             'margin_tiers', '[]'::jsonb,
             'labor_split_flag', null),
           null
         ) as response$s$, p_metadata)
    ],
    $a$select (response->>'committed') || ' ' ||
         (select count(*) from public.estimate_items where version_id = 'a3210000-0000-4000-8000-000000000101')::text || ' ' ||
         coalesce((select source_metadata::text from public.estimate_items where id = 'a3210000-0000-4000-8000-000000000570'), '-') || ' ' ||
         (response->'results'->0->'data'->'item' ? 'source_metadata')::text
       from v3_batch_result$a$
  )
$copy$;

select is(
  array[
    pg_temp.v3_copy_with_metadata('{"import_id":"a3210000-0000-4000-8000-0000000006a0","row_index":1}'),
    pg_temp.v3_copy_with_metadata('{"import_id":"a3210000-0000-4000-8000-0000000006a1","mapped_row_id":"a3210000-0000-4000-8000-0000000006a2"}'),
    pg_temp.v3_copy_with_metadata('{"mapping_id":"a3210000-0000-4000-8000-0000000006a5"}'),
    pg_temp.v3_copy_with_metadata('{"_timax_provenance":{"source_page":2,"source_document_id":"a3210000-0000-4000-8000-0000000006a4"}}'),
    pg_temp.v3_copy_with_metadata('{"_timax_provenance":{"sourceDocumentId":"A3210000-0000-4000-8000-0000000006A4"}}')
  ],
  array_fill('22023 ESTIMATE_BATCH_SOURCE_METADATA_FOREIGN'::text, array[5]),
  'G2 commit_estimate_batch refuses by name a provenance naming an import, mapped row or source document of another tenant, nothing written'
);

select is(
  pg_temp.v3_copy_with_metadata('{"import_id":"a3210000-0000-4000-8000-0000000006a1","mapped_row_id":"a3210000-0000-4000-8000-0000000006af","row_index":3,"_timax_provenance":{"source_page":4,"source_document_id":null}}'),
  'ok:true 5 {"import_id": "a3210000-0000-4000-8000-0000000006a1", "row_index": 3, "mapped_row_id": "a3210000-0000-4000-8000-0000000006af", "_timax_provenance": {"source_page": 4, "source_document_id": null}} false',
  'G2 a provenance of the same tenant (or a reference since deleted) is kept on the created item and not echoed by the receipt'
);

-- Revue interne de #59 (2.8b) : un lot de seules créations confie la profondeur au rejeu M6b, dont la remontée
-- des parents s'arrêtait au nombre d'éléments créés. Sur une version existante, les ancêtres sont déjà stockés :
-- une création isolée sous un sous-chapitre (niveau 3, maximum 3) passait. La base refuse, rien n'est écrit.
-- Isolation : la préparation du lot refuse ces placements avant l'appel ; seul un appel direct de la RPC les
-- envoie. Un niveau 4 est implanté hors déclencheurs (contrat de création) pour exposer aussi la ligne.
create function pg_temp.v3_create_under(p_parent uuid, p_item_type text)
returns text
language sql
as $depth$
  select pg_temp.v3_probe(
    array[
      $s$select set_config('miaouffrage.estimate_v3_writer', 'a3210000-0000-4000-8000-000000000101', true),
                set_config('miaouffrage.estimate_creation_atomic', 'a3210000-0000-4000-8000-000000000101', true)$s$,
      $s$insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title)
         select fixture.id, version.tenant_id, version.id, fixture.parent_id, 'section', 1, fixture.title
         from public.estimate_versions version
         cross join (values
           ('a3210000-0000-4000-8000-000000000580'::uuid, 'a3210000-0000-4000-8000-000000000212'::uuid, 'Chapitre'),
           ('a3210000-0000-4000-8000-000000000581'::uuid, 'a3210000-0000-4000-8000-000000000580'::uuid, 'Sous-chapitre'),
           ('a3210000-0000-4000-8000-000000000582'::uuid, 'a3210000-0000-4000-8000-000000000581'::uuid, 'Niveau 4 implanté')
         ) as fixture(id, parent_id, title)
         where version.id = 'a3210000-0000-4000-8000-000000000101'$s$,
      $s$select set_config('miaouffrage.estimate_creation_atomic', '', true),
                set_config('miaouffrage.estimate_v3_writer', '', true)$s$,
      'set local role authenticated',
      $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
      format($s$create temporary table v3_batch_result on commit drop as
         select public.commit_estimate_batch(
           'a3210000-0000-4000-8000-000000000101',
           gen_random_uuid(),
           (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
           'a3210000-0000-4000-8000-000000000301',
           jsonb_build_array(jsonb_build_object('op', 'create', 'data', jsonb_build_object(
             'item_type', %1$L, 'parent_id', %2$L, 'position', 2, 'title', 'Créé par appel direct'))),
           '[{"index":0,"id":"a3210000-0000-4000-8000-000000000583"}]'::jsonb,
           '[{"id":"a3210000-0000-4000-8000-000000000202","pu_ht_cents":4300,"line_total_ht_cents":8600,"line_tax_cents":1720,"line_total_ttc_cents":10320},{"id":"a3210000-0000-4000-8000-000000000203","pu_ht_cents":1300,"line_total_ht_cents":2600,"line_tax_cents":520,"line_total_ttc_cents":3120}]'::jsonb
             || case when %1$L = 'line' then '[{"id":"a3210000-0000-4000-8000-000000000583","pu_ht_cents":0,"line_total_ht_cents":0,"line_tax_cents":0,"line_total_ttc_cents":0}]'::jsonb else '[]'::jsonb end,
           '{"total_ht_cents":11200,"total_tax_cents":2240,"total_ttc_cents":13440,"gross_ht_cents":11200,"discount_applied_cents":0,"commercial_rounding_cents":0}'::jsonb,
           jsonb_build_object(
             'labor_roles', jsonb_build_array(jsonb_build_object(
               'id', 'a3210000-0000-4000-8000-000000000020',
               'tenant_id', (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
               'user_id', 'a3210000-0000-4000-8000-000000000001',
               'hourly_rate_cents', 5000)),
             'margin_tiers', '[]'::jsonb,
             'labor_split_flag', null),
           null
         ) as response$s$, p_item_type, p_parent)
    ],
    $a$select (response->>'committed') || ' ' ||
         (select count(*) from public.estimate_items where version_id = 'a3210000-0000-4000-8000-000000000101')::text
       from v3_batch_result$a$
  )
$depth$;

select is(
  array[
    pg_temp.v3_create_under('a3210000-0000-4000-8000-000000000581', 'section'),
    pg_temp.v3_create_under('a3210000-0000-4000-8000-000000000582', 'line'),
    pg_temp.v3_create_under('a3210000-0000-4000-8000-000000000580', 'section'),
    pg_temp.v3_create_under('a3210000-0000-4000-8000-000000000581', 'line')
  ],
  array['22023 ESTIMATE_BATCH_INVALID_INPUT', '22023 ESTIMATE_BATCH_INVALID_INPUT', 'ok:true 8', 'ok:true 8'],
  'Review of #59: a creations-only batch checks the depth against the stored ancestors (level 4 section and line under it refused, levels 3 kept)'
);

-- M4 (2.5, §1.7) : la création atomique a une branche v3 (même contrat que le lot).
select is(
  array[
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select public.atomic_create_estimate_item(
         'a3210000-0000-4000-8000-000000000101',
         '{"id":"a3210000-0000-4000-8000-000000000571","parent_id":"a3210000-0000-4000-8000-000000000201","item_type":"line","position":3,"title":"Ligne atomique"}'::jsonb,
         '[{"id":"a3210000-0000-4000-8000-000000000202","pu_ht_cents":4300,"line_total_ht_cents":8600,"line_tax_cents":1720,"line_total_ttc_cents":10320},{"id":"a3210000-0000-4000-8000-000000000203","pu_ht_cents":1300,"line_total_ht_cents":2600,"line_tax_cents":520,"line_total_ttc_cents":3120},{"id":"a3210000-0000-4000-8000-000000000571","pu_ht_cents":0,"line_total_ht_cents":0,"line_tax_cents":0,"line_total_ttc_cents":0}]'::jsonb,
         '{"total_ht_cents":11200,"total_tax_cents":2240,"total_ttc_cents":13440}'::jsonb,
         (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
         'a3210000-0000-4000-8000-000000000301',
         jsonb_build_object(
           'labor_roles', jsonb_build_array(jsonb_build_object(
             'id', 'a3210000-0000-4000-8000-000000000020',
             'tenant_id', (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
             'user_id', 'a3210000-0000-4000-8000-000000000001',
             'hourly_rate_cents', 5000)),
           'margin_tiers', '[]'::jsonb,
           'labor_split_flag', null)
       )->'totals'->>'total_ht_cents'$s$
  ]),
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select public.atomic_create_estimate_item(
         'a3210000-0000-4000-8000-000000000101',
         '{"id":"a3210000-0000-4000-8000-000000000571","parent_id":"a3210000-0000-4000-8000-000000000201","item_type":"line","position":3,"title":"Ligne atomique"}'::jsonb,
         '[{"id":"a3210000-0000-4000-8000-000000000202","pu_ht_cents":4300,"line_total_ht_cents":8600,"line_tax_cents":1720,"line_total_ttc_cents":10320},{"id":"a3210000-0000-4000-8000-000000000203","pu_ht_cents":1299,"line_total_ht_cents":2600,"line_tax_cents":520,"line_total_ttc_cents":3120},{"id":"a3210000-0000-4000-8000-000000000571","pu_ht_cents":0,"line_total_ht_cents":0,"line_tax_cents":0,"line_total_ttc_cents":0}]'::jsonb,
         '{"total_ht_cents":11200,"total_tax_cents":2240,"total_ttc_cents":13440,"gross_ht_cents":11200,"discount_applied_cents":0,"commercial_rounding_cents":0}'::jsonb,
         (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
         'a3210000-0000-4000-8000-000000000301',
         jsonb_build_object(
           'labor_roles', jsonb_build_array(jsonb_build_object(
             'id', 'a3210000-0000-4000-8000-000000000020',
             'tenant_id', (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
             'user_id', 'a3210000-0000-4000-8000-000000000001',
             'hourly_rate_cents', 5000)),
           'margin_tiers', '[]'::jsonb,
           'labor_split_flag', null)
       )->'totals'->>'total_ht_cents'$s$
  ]),
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select public.atomic_create_estimate_item(
         'a3210000-0000-4000-8000-000000000101',
         '{"id":"a3210000-0000-4000-8000-000000000571","parent_id":"a3210000-0000-4000-8000-000000000201","item_type":"line","position":3,"title":"Ligne atomique"}'::jsonb,
         '[{"id":"a3210000-0000-4000-8000-000000000202","pu_ht_cents":4300,"line_total_ht_cents":8600,"line_tax_cents":1720,"line_total_ttc_cents":10320},{"id":"a3210000-0000-4000-8000-000000000203","pu_ht_cents":1300,"line_total_ht_cents":2600,"line_tax_cents":520,"line_total_ttc_cents":3120},{"id":"a3210000-0000-4000-8000-000000000571","pu_ht_cents":0,"line_total_ht_cents":0,"line_tax_cents":0,"line_total_ttc_cents":0}]'::jsonb,
         '{"total_ht_cents":11200,"total_tax_cents":2240,"total_ttc_cents":13440,"gross_ht_cents":11200,"discount_applied_cents":0,"commercial_rounding_cents":0}'::jsonb,
         (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
         'a3210000-0000-4000-8000-000000000301',
         jsonb_build_object(
           'labor_roles', jsonb_build_array(jsonb_build_object(
             'id', 'a3210000-0000-4000-8000-000000000020',
             'tenant_id', (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
             'user_id', 'a3210000-0000-4000-8000-000000000001',
             'hourly_rate_cents', 5000)),
           'margin_tiers', '[]'::jsonb,
           'labor_split_flag', null)
       )->'totals'->>'total_ht_cents'$s$
  ])
  ],
  array['22023 ESTIMATE_CREATE_INVALID_INPUT', '22023 ESTIMATE_V3_PROJECTION_MISMATCH', 'ok'],
  'F-SQL-10 atomic_create_estimate_item writes a v3 line only with the v3 footer and the exact v3 projection (M4)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select public.bulk_update_estimate_items(
         'a3210000-0000-4000-8000-000000000101',
         '[{"id":"a3210000-0000-4000-8000-000000000202","pu_ht_cents":1100,"line_total_ht_cents":2200,"line_tax_cents":440,"line_total_ttc_cents":2640}]'::jsonb,
         '{"total_ht_cents":4200,"total_tax_cents":840,"total_ttc_cents":5040}'::jsonb,
         (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101')
       )$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 bulk_update_estimate_items cannot write v3 amounts'
);

-- M4 (2.5, §1.7) : les réglages ont une branche v3 ; l'ancien contrat (pied v2) et une forme v2
-- (paliers) sont refusés, un coefficient de vente est enregistré.
select is(
  array[
  pg_temp.v3_probe(
    array[
      'set local role service_role',
      $s$select public.save_estimate_settings_atomic(
           'a3210000-0000-4000-8000-000000000107',
           (select tenant_id from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'),
           'a3210000-0000-4000-8000-000000000001',
           (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'),
           (select content_revision from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'),
           'a3210000-0000-4000-8000-000000000302',
           '{"margin_bp":1500}'::jsonb,
           '[]'::jsonb,
           '{"total_ht_cents":0,"total_tax_cents":0,"total_ttc_cents":0,"rounding_adjustment_cents":0}'::jsonb,
           '{"labor_roles":[],"margin_tiers":[],"labor_split_flag":null}'::jsonb
         )$s$
    ]
  ),
  pg_temp.v3_probe(
    array[
      'set local role service_role',
      $s$select public.save_estimate_settings_atomic(
           'a3210000-0000-4000-8000-000000000107',
           (select tenant_id from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'),
           'a3210000-0000-4000-8000-000000000001',
           (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'),
           (select content_revision from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'),
           'a3210000-0000-4000-8000-000000000302',
           '{"margin_mode":"tiered"}'::jsonb,
           '[]'::jsonb,
           '{"total_ht_cents":0,"total_tax_cents":0,"total_ttc_cents":0,"rounding_adjustment_cents":0,"gross_ht_cents":0,"discount_applied_cents":0,"commercial_rounding_cents":0}'::jsonb,
           '{"labor_roles":[],"margin_tiers":[],"labor_split_flag":null}'::jsonb
         )$s$
    ]
  ),
  pg_temp.v3_probe(
    array[
      'set local role service_role',
      $s$select public.save_estimate_settings_atomic(
           'a3210000-0000-4000-8000-000000000107',
           (select tenant_id from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'),
           'a3210000-0000-4000-8000-000000000001',
           (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'),
           (select content_revision from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'),
           'a3210000-0000-4000-8000-000000000302',
           '{"sale_coefficient_fo":1.5}'::jsonb,
           '[]'::jsonb,
           '{"total_ht_cents":0,"total_tax_cents":0,"total_ttc_cents":0,"rounding_adjustment_cents":0,"gross_ht_cents":0,"discount_applied_cents":0,"commercial_rounding_cents":0}'::jsonb,
           '{"labor_roles":[],"margin_tiers":[],"labor_split_flag":null}'::jsonb
         )$s$
    ],
    $a$select sale_coefficient_fo::text from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000107'$a$
  )
  ],
  array['22023 ESTIMATE_SETTINGS_INVALID_INPUT', '22023 ESTIMATE_SETTINGS_INVALID_INPUT', 'ok:1.5000'],
  'F-SQL-10 save_estimate_settings_atomic changes v3 settings only through the v3 branch (M4)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select public.commit_generated_ouvrages(
         'a3210000-0000-4000-8000-000000000101',
         'a3210000-0000-4000-8000-000000000409',
         gen_random_uuid(),
         (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
         'a3210000-0000-4000-8000-000000000301',
         '[{"candidateId":"a3210000-0000-4000-8000-000000000580","designation":"Ouvrage généré","unit":"u","quantity":1,"lotId":null,"reviewToken":"0000000000000000000000000000000000000000000000000000000000000000"}]'::jsonb,
         '[{"candidateId":"a3210000-0000-4000-8000-000000000580","subdetailId":"a3210000-0000-4000-8000-000000000586","estimateItemId":"a3210000-0000-4000-8000-000000000581","assemblyId":"a3210000-0000-4000-8000-000000000582","applicationId":"a3210000-0000-4000-8000-000000000583","snapshotId":"a3210000-0000-4000-8000-000000000584","resolvedLotId":"a3210000-0000-4000-8000-000000000585","placementMode":"fallback_unclassified","estimateItemMapping":{},"componentProjections":[],"item":{}}]'::jsonb,
         '{"id":"a3210000-0000-4000-8000-000000000585","created":true}'::jsonb,
         '[]'::jsonb,
         '{"total_ht_cents":0,"total_tax_cents":0,"total_ttc_cents":0}'::jsonb,
         '{}'::jsonb,
         (select jsonb_build_object('id', id, 'name', name, 'hourly_rate_cents', hourly_rate_cents, 'is_active', is_active, 'position', position)
          from public.labor_roles where id = 'a3210000-0000-4000-8000-000000000020')
       )$s$
  ]),
  '22023 GENERATED_OUVRAGE_INVALID_INPUT',
  'F-SQL-10 commit_generated_ouvrages refuses a client projection into a v3 (M6: amounts of the v3 engine)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select public.commit_generated_ouvrages(
         'a3210000-0000-4000-8000-000000000101',
         'a3210000-0000-4000-8000-000000000409',
         gen_random_uuid(),
         (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
         'a3210000-0000-4000-8000-000000000301',
         '[{"candidateId":"a3210000-0000-4000-8000-000000000580","designation":"Ouvrage généré","unit":"u","quantity":1,"lotId":null,"reviewToken":"0000000000000000000000000000000000000000000000000000000000000000"}]'::jsonb,
         '[{"candidateId":"a3210000-0000-4000-8000-000000000580","subdetailId":"a3210000-0000-4000-8000-000000000586","estimateItemId":"a3210000-0000-4000-8000-000000000581","assemblyId":"a3210000-0000-4000-8000-000000000582","applicationId":"a3210000-0000-4000-8000-000000000583","snapshotId":"a3210000-0000-4000-8000-000000000584","resolvedLotId":"a3210000-0000-4000-8000-000000000585","placementMode":"fallback_unclassified","estimateItemMapping":{},"componentProjections":[],"item":{}}]'::jsonb,
         '{"id":"a3210000-0000-4000-8000-000000000585","created":true}'::jsonb,
         '[]'::jsonb,
         '{}'::jsonb,
         '{}'::jsonb,
         (select jsonb_build_object('id', id, 'name', name, 'hourly_rate_cents', hourly_rate_cents, 'is_active', is_active, 'position', position)
          from public.labor_roles where id = 'a3210000-0000-4000-8000-000000000020')
       )$s$
  ]),
  'P0002 GENERATED_OUVRAGE_NOT_FOUND',
  'F-SQL-10 commit_generated_ouvrages writes the fallback section of a v3 under its writer contract, then checks the review (M6)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select public.finalize_estimate_assembly_calculation(
         'a3210000-0000-4000-8000-000000000101',
         (select updated_at from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
         (select content_revision from public.estimate_versions where id = 'a3210000-0000-4000-8000-000000000101'),
         'a3210000-0000-4000-8000-000000000301',
         array['a3210000-0000-4000-8000-000000000202'::uuid],
         '[
           {"id":"a3210000-0000-4000-8000-000000000202","pu_ht_cents":1200,"line_total_ht_cents":2400,"line_tax_cents":480,"line_total_ttc_cents":2880},
           {"id":"a3210000-0000-4000-8000-000000000203","pu_ht_cents":1000,"line_total_ht_cents":2000,"line_tax_cents":400,"line_total_ttc_cents":2400}
         ]'::jsonb,
         '{"total_ht_cents":4400,"total_tax_cents":880,"total_ttc_cents":5280}'::jsonb,
         jsonb_build_object(
           'labor_roles', jsonb_build_array(jsonb_build_object(
             'id', 'a3210000-0000-4000-8000-000000000020',
             'tenant_id', (select tenant_id from public.estimate_projects where id = 'a3210000-0000-4000-8000-000000000010'),
             'user_id', 'a3210000-0000-4000-8000-000000000001',
             'hourly_rate_cents', 5000)),
           'margin_tiers', '[]'::jsonb,
           'labor_split_flag', null)
       )$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 finalize_estimate_assembly_calculation cannot write v3 amounts'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select count(*) from public.insert_estimate_assembly_into_version(
         'a3210000-0000-4000-8000-000000000101',
         'a3210000-0000-4000-8000-000000000403',
         null
       )$s$
  ],
  $a$select format('%s|%s',
       (select count(*) from public.estimate_items where version_id = 'a3210000-0000-4000-8000-000000000101'
          and title = 'Robinet' and unit_code = 'u' and h_mo_per_unit = 0),
       coalesce(nullif(current_setting('miaouffrage.estimate_v3_writer', true), ''), 'closed'))$a$),
  'ok:1|closed',
  'F-SQL-10 a library assembly enters a v3 under its writer contract, closed after the call (M6)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select count(*) from public.apply_takeoff_job_guarded_atomic(
         'a3210000-0000-4000-8000-000000000405',
         'append',
         'a3210000-0000-4000-8000-000000000201',
         '[{"item_id":"a3210000-0000-4000-8000-000000000406","source_order":0,"rule_id":null,"action":"set_price","designation":"Tube cuivre","unit_price_cents":2500,"category_id":null,"assembly_id":null}]'::jsonb
       )$s$
  ],
  $a$select format('%s|%s',
       (select count(*) from public.estimate_items where version_id = 'a3210000-0000-4000-8000-000000000101'
          and title = 'Tube cuivre' and unit_code = 'ml' and pricing_status = 'priced' and quantity = 2
          and unit_price_ht_cents = 2500 and source_provider = 'takeoff'),
       coalesce(nullif(current_setting('miaouffrage.estimate_v3_writer', true), ''), 'closed'))$a$),
  'ok:1|closed',
  'F-SQL-10 a takeoff job enters a v3 under its writer contract, closed after the call (M2 v0.1)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select count(*) from public.insert_estimate_template_into_version(
         'a3210000-0000-4000-8000-000000000101',
         'a3210000-0000-4000-8000-000000000401',
         null
       )$s$
  ],
  $a$select format('%s|%s',
       (select count(*) from public.estimate_items where version_id = 'a3210000-0000-4000-8000-000000000101'
          and title = 'Ligne de modèle' and unit_code = 'u' and h_mo_per_unit = 0),
       coalesce(nullif(current_setting('miaouffrage.estimate_v3_writer', true), ''), 'closed'))$a$),
  'ok:1|closed',
  'F-SQL-10 a template enters a v3 under its writer contract, closed after the call (M6)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select * from public.apply_estimate_structure_draft(
         'a3210000-0000-4000-8000-000000000407',
         'a3210000-0000-4000-8000-000000000101',
         'a3210000-0000-4000-8000-000000000001',
         '[{"id":"a3210000-0000-4000-8000-000000000590","parent_id":null,"item_type":"section","position":9,"title":"Structure IA"}]'::jsonb,
         '[]'::jsonb,
         '[]'::jsonb,
         now()
       )$s$
  ],
  $a$select format('%s|%s',
       (select count(*) from public.estimate_items where id = 'a3210000-0000-4000-8000-000000000590'
          and version_id = 'a3210000-0000-4000-8000-000000000101' and item_type = 'section'),
       coalesce(nullif(current_setting('miaouffrage.estimate_v3_writer', true), ''), 'closed'))$a$),
  'ok:1|closed',
  'F-SQL-10 an AI structure draft enters a v3 under its writer contract, closed after the call (lot 3.2, entrée 2)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select * from public.materialize_estimate_version_zero_draft(
         'a3210000-0000-4000-8000-000000000408',
         'a3210000-0000-4000-8000-000000000108',
         'a3210000-0000-4000-8000-000000000001',
         '[{"id":"a3210000-0000-4000-8000-000000000591","position":1,"title":"Lot version zéro"}]'::jsonb,
         '[]'::jsonb,
         '[]'::jsonb,
         '[]'::jsonb,
         now()
       )$s$
  ]),
  '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'F-SQL-10 a version-zero draft cannot be materialized into a v3'
);

-- ---------------------------------------------------------------------------
-- F-SQL-11 : duplication d'une v3.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select public.duplicate_estimate_version('a3210000-0000-4000-8000-000000000101', false)$s$
  ], $a$select calc_engine_version || ':' || coalesce(variant_label, '-') from public.estimate_versions
       where project_id = 'a3210000-0000-4000-8000-000000000010' order by version_number desc limit 1$a$),
  'ok:3:-',
  'F-SQL-11 a v3 is duplicated as a v3 through the duplicate_source_v3 contract (M4)'
);

select is(
  pg_temp.v3_probe(array[
    'set local role authenticated',
    $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000001', true)$s$,
    $s$select public.duplicate_estimate_version('a3210000-0000-4000-8000-000000000101', true)$s$
  ], $a$select calc_engine_version || ':' || coalesce(variant_label, '-') from public.estimate_versions
       where project_id = 'a3210000-0000-4000-8000-000000000010' order by version_number desc limit 1$a$),
  'ok:3:A',
  'F-SQL-11 a v3 is duplicated as a v3 variant as well (M4)'
);

-- ---------------------------------------------------------------------------
-- F-SQL-13 : la file d'approbation n'applique jamais la formule de marge v2 à une v3.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.v3_probe(
    array[
      'set local role authenticated',
      $s$select set_config('request.jwt.claim.sub', 'a3210000-0000-4000-8000-000000000003', true)$s$
    ],
    $a$select coalesce(queue.margin_bp::text, 'null')
       from public.list_approval_queue('priority') queue
       where queue.version_id = 'a3210000-0000-4000-8000-000000000105'$a$
  ),
  'ok:null',
  'F-SQL-13 the approval queue reports an unavailable (NULL) margin for a v3 under review'
);

select * from finish();
rollback;
