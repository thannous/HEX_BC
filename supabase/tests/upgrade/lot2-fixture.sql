-- Lot 2, sous-lot 2.0 : jeu de données du test de montée de version sur base peuplée
-- (conception du lot 2, §10.2, étape 2).
--
-- Chargé par `scripts/engine-v3/upgrade-check.ts`, en tant que `postgres`, sur une pile
-- Supabase native jetable remise à la dernière migration publiée avant le lot 2
-- (`20261015190000`). Ce fichier est hors de `supabase/tests/database` : pgTAP ne le lit pas.
--
-- Contenu (entreprise dédiée b2000000-…-000000000010) :
--   A1  v1 envoyée et scellée (historique : marqueur de sceau absent, document hérité,
--       envoi et jeton de portail du contrat 1) ;
--   A2  v1 brouillon, remise en cascade ;
--   O   une offre fournisseur à 0 € (unité « ML ») ;
--   T   un modèle de devis.
--
-- Les montants sont saisis à la main et cohérents avec les contraintes et les identités de
-- totaux ; ce ne sont pas des sorties du moteur. Ce test prouve que les lignes stockées ne
-- bougent pas pendant la montée de version ; le corpus figé couvre le calcul.
--
-- `session_replication_role = replica` sert UNIQUEMENT à l'historique synthétique : passage
-- d’A1 à l’état envoyé, puis insertion du document, de l’envoi et du jeton de
-- portail. Ces états ne s'obtiennent que par le parcours complet d'émission (rendu PDF,
-- fournisseur d'e-mail), hors de portée d'une fixture SQL. Tout le reste passe par les
-- déclencheurs réels. Le mode replica ne contrôle pas non plus les clés étrangères : la fin
-- du fichier vérifie donc explicitement les références et la validité de l'historique avec
-- les contrôles SQL du dépôt, et échoue au moindre écart.

begin;

set local search_path = public, extensions, pg_catalog;

-- Compte, profil et entreprise ---------------------------------------------------------------

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
values (
  '00000000-0000-0000-0000-000000000000',
  'b2000000-0000-4000-8000-000000000001',
  'authenticated',
  'authenticated',
  'lot2.upgrade.fixture@example.test',
  extensions.crypt('lot2-upgrade-fixture', extensions.gen_salt('bf')),
  now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{"full_name":"Camille Durand-Lot","job_title":"Chargée d''affaires","phone":"+33 1 23 45 67 89"}'::jsonb,
  now(),
  now(),
  '',
  '',
  '',
  ''
);

insert into public.tenants (id, name, slug, created_by, is_active)
values (
  'b2000000-0000-4000-8000-000000000010',
  'Entreprise montée de version lot 2',
  'lot2-upgrade-fixture',
  'b2000000-0000-4000-8000-000000000001',
  true
);

insert into public.tenant_memberships (id, tenant_id, user_id, role, is_default)
values (
  'b2000000-0000-4000-8000-000000000011',
  'b2000000-0000-4000-8000-000000000010',
  'b2000000-0000-4000-8000-000000000001',
  'admin'::public.tenant_role,
  false
);

insert into public.labor_roles (id, tenant_id, user_id, name, hourly_rate_cents, is_active, position)
values (
  'b2000000-0000-4000-8000-000000000020',
  'b2000000-0000-4000-8000-000000000010',
  'b2000000-0000-4000-8000-000000000001',
  'Plombier chauffagiste (lot 2)',
  4000,
  true,
  0
);

insert into public.margin_tiers (id, tenant_id, threshold_cents, multiplier, position)
values
  ('b2000000-0000-4000-8000-000000000021', 'b2000000-0000-4000-8000-000000000010', 0, 1.30, 0),
  ('b2000000-0000-4000-8000-000000000022', 'b2000000-0000-4000-8000-000000000010', 500000, 1.20, 1);

-- Offre à 0 € (scénario A7) ------------------------------------------------------------------

insert into public.suppliers (id, tenant_id, name)
values (
  'b2000000-0000-4000-8000-000000000030',
  'b2000000-0000-4000-8000-000000000010',
  'Négoce lot 2'
);

insert into public.products (id, tenant_id, reference, designation, unit, unit_price_cents)
values (
  'b2000000-0000-4000-8000-000000000031',
  'b2000000-0000-4000-8000-000000000010',
  'L2-PER-16',
  'Tube multicouche Ø16',
  'ML',
  0
);

insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku)
values (
  'b2000000-0000-4000-8000-000000000032',
  'b2000000-0000-4000-8000-000000000010',
  'b2000000-0000-4000-8000-000000000030',
  'b2000000-0000-4000-8000-000000000031',
  'NEG-L2-PER16'
);

insert into public.supplier_pricebook (
  id, tenant_id, supplier_catalog_item_id, supplier_id, product_id,
  unit, unit_price_cents, valid_from, valid_to, notes
)
values (
  'b2000000-0000-4000-8000-000000000033',
  'b2000000-0000-4000-8000-000000000010',
  'b2000000-0000-4000-8000-000000000032',
  'b2000000-0000-4000-8000-000000000030',
  'b2000000-0000-4000-8000-000000000031',
  'ML',
  0,
  '2026-10-01',
  '2027-03-31',
  'Prix 0 € : fourniture incluse dans le forfait du négoce (scénario A7).'
);

-- Affaires ------------------------------------------------------------------------------------

insert into public.estimate_projects (
  id, tenant_id, user_id, name, reference, client_name, site_address, is_archived
)
values
  (
    'b2000000-0000-4000-8000-000000000100',
    'b2000000-0000-4000-8000-000000000010',
    'b2000000-0000-4000-8000-000000000001',
    'Plomberie historique (moteur 1)',
    'L2-A',
    'Client historique SARL',
    '3 rue des Archives, 69002 Lyon',
    false
  );

-- Versions, toutes créées en brouillon par les déclencheurs réels -------------------------------

insert into public.estimate_versions (
  id, tenant_id, project_id, version_number, status, calc_engine_version, title,
  date_devis, validite_jours, margin_mode, margin_multiplier, margin_bp,
  discount_bp, discount_amount_cents, discount_mode, discount_steps, tax_rate_bp,
  total_ht_cents, total_tax_cents, total_ttc_cents
)
values
  -- A1 : v1, envoyée plus bas (historique synthétique).
  (
    'b2000000-0000-4000-8000-000000000101', 'b2000000-0000-4000-8000-000000000010',
    'b2000000-0000-4000-8000-000000000100', 1, 'draft'::public.estimate_status, 1,
    'Plomberie : réseau cuivre', '2026-07-15', 30, 'fixed'::public.estimate_margin_mode, 1, 0,
    0, null, 'simple'::public.estimate_discount_mode, '{}'::integer[], 2000,
    34613, 6923, 41536
  ),
  -- A2 : v1 brouillon, remise en cascade 5 % puis 2 %.
  (
    'b2000000-0000-4000-8000-000000000102', 'b2000000-0000-4000-8000-000000000010',
    'b2000000-0000-4000-8000-000000000100', 2, 'draft'::public.estimate_status, 1,
    'Plomberie : sanitaires', '2026-08-02', 30, 'fixed'::public.estimate_margin_mode, 1, 0,
    0, null, 'cascade'::public.estimate_discount_mode, '{500,200}'::integer[], 2000,
    26859, 5372, 32231
  );

-- Lignes (description = unité affichée) -------------------------------------------------------

insert into public.estimate_items (
  id, tenant_id, version_id, parent_id, item_type, position, title
)
values
  ('b2000000-0000-4000-8000-000000000111', 'b2000000-0000-4000-8000-000000000010',
    'b2000000-0000-4000-8000-000000000101', null, 'section'::public.estimate_item_type, 0, 'Réseau cuivre'),
  ('b2000000-0000-4000-8000-000000000121', 'b2000000-0000-4000-8000-000000000010',
    'b2000000-0000-4000-8000-000000000102', null, 'section'::public.estimate_item_type, 0, 'Sanitaires');

insert into public.estimate_items (
  id, tenant_id, version_id, parent_id, item_type, position, title, description,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
  labor_role_id, product_id, selected_supplier_price_id,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
)
values
  -- A1
  ('b2000000-0000-4000-8000-000000000112', 'b2000000-0000-4000-8000-000000000010',
    'b2000000-0000-4000-8000-000000000101', 'b2000000-0000-4000-8000-000000000111',
    'line'::public.estimate_item_type, 0, 'Tube cuivre écroui Ø22', 'ml',
    12.5, 1234, 2000, 1.2, 0, 1, 1, null, null, null, 1481, 18513, 3703, 22216),
  ('b2000000-0000-4000-8000-000000000113', 'b2000000-0000-4000-8000-000000000010',
    'b2000000-0000-4000-8000-000000000101', 'b2000000-0000-4000-8000-000000000111',
    'line'::public.estimate_item_type, 1, 'Pose et raccordement', 'ens',
    1, 0, 2000, 1, 3.5, 1, 1.15, 'b2000000-0000-4000-8000-000000000020', null, null,
    16100, 16100, 3220, 19320),
  -- A2
  ('b2000000-0000-4000-8000-000000000122', 'b2000000-0000-4000-8000-000000000010',
    'b2000000-0000-4000-8000-000000000102', 'b2000000-0000-4000-8000-000000000121',
    'line'::public.estimate_item_type, 0, 'Lavabo céramique 60 cm', 'u',
    2, 8900, 2000, 1.25, 1.5, 1, 1.1, 'b2000000-0000-4000-8000-000000000020', null, null,
    14425, 28850, 5770, 34620);

-- Modèle ---------------------------------------------------------------------------------------

insert into public.estimate_templates (
  id, tenant_id, created_by, name, description, margin_multiplier, tax_rate_bp, validite_jours
)
values (
  'b2000000-0000-4000-8000-000000000401',
  'b2000000-0000-4000-8000-000000000010',
  'b2000000-0000-4000-8000-000000000001',
  'Modèle lot 2 : salle d''eau',
  'Modèle du test de montée de version.',
  1.2,
  2000,
  30
);

insert into public.estimate_template_items (
  id, tenant_id, template_id, parent_id, item_type, position, title
)
values (
  'b2000000-0000-4000-8000-000000000411',
  'b2000000-0000-4000-8000-000000000010',
  'b2000000-0000-4000-8000-000000000401',
  null,
  'section'::public.estimate_item_type,
  0,
  'Salle d''eau'
);

insert into public.estimate_template_items (
  id, tenant_id, template_id, parent_id, item_type, position, title, description,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, labor_role_id,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents
)
values (
  'b2000000-0000-4000-8000-000000000412',
  'b2000000-0000-4000-8000-000000000010',
  'b2000000-0000-4000-8000-000000000401',
  'b2000000-0000-4000-8000-000000000411',
  'line'::public.estimate_item_type,
  0,
  'Receveur extra-plat 90 × 90',
  'u',
  1, 25000, 2000, 1.2, 4, 1.15, 'b2000000-0000-4000-8000-000000000020',
  48400, 48400, 9680, 58080
);

-- Historique synthétique (replica) -------------------------------------------------------------

set local session_replication_role = replica;

-- A1 : envoi historique, antérieur au contrat d'offre (marqueur de sceau absent).
update public.estimate_versions
set status = 'sent'::public.estimate_status,
  seal_hash = encode(sha256(convert_to('lot2-upgrade-fixture:A1:seal', 'UTF8')), 'hex')
where id = 'b2000000-0000-4000-8000-000000000101';

-- A1 : document hérité (sans contrat client), envoi et jeton du contrat 1.
insert into public.estimate_documents (
  id, created_at, updated_at, tenant_id, version_id, file_path, sha256_hash, file_size_bytes,
  generated_by, generated_at, status, layout_options, terms_snapshot,
  published_purpose, published_content_revision
)
select
  'b2000000-0000-4000-8000-000000000301',
  '2026-07-15 09:30:00+00', '2026-07-15 09:30:00+00',
  version.tenant_id, version.id,
  version.tenant_id || '/' || version.project_id || '/Devis_lot2_historique_v1.pdf',
  encode(sha256(convert_to('lot2-upgrade-fixture:D1', 'UTF8')), 'hex'),
  48213,
  'b2000000-0000-4000-8000-000000000001', '2026-07-15 09:30:00+00', 'ready',
  '{"preset":"client_detailed","detailLevel":"lines","priceMode":"unit_and_total","density":"standard","showNumbering":true,"showSectionSubtotals":true,"conditionsPlacement":"auto","includeTerms":true}'::jsonb,
  '{"templateId":"lot2-fixture-cgv","title":"Conditions générales de vente","body":"Conditions fictives du test de montée de version.","version":1,"legalReviewedAt":"2026-06-30","capturedAt":"2026-07-15T09:30:00.000Z"}'::jsonb,
  'legacy', version.content_revision
from public.estimate_versions version
where version.id = 'b2000000-0000-4000-8000-000000000101';

insert into public.estimate_emails (
  id, created_at, updated_at, tenant_id, version_id, recipient, subject, body,
  type, status, provider_id, sent_at, request_contract_version
)
values (
  'b2000000-0000-4000-8000-000000000311',
  '2026-07-15 09:35:00+00', '2026-07-15 09:35:00+00',
  'b2000000-0000-4000-8000-000000000010', 'b2000000-0000-4000-8000-000000000101',
  'client.historique@example.test', 'Votre devis de plomberie',
  'Bonjour, veuillez trouver notre devis.',
  'initial', 'sent', 'lot2-fixture-legacy-message', '2026-07-15 09:35:00+00', 1
);

insert into public.portal_tokens (
  id, created_at, tenant_id, version_id, token, email, expires_at, status,
  capability_contract_version, estimate_email_dispatch_id
)
values (
  'b2000000-0000-4000-8000-000000000321',
  '2026-07-15 09:35:00+00',
  'b2000000-0000-4000-8000-000000000010', 'b2000000-0000-4000-8000-000000000101',
  'b2000000-0000-4000-8000-000000000331', 'client.historique@example.test',
  '2026-08-15 22:00:00+00', 'expired', 1, null
);

set local session_replication_role = origin;

-- Contrôles : l'historique synthétique doit être valide pour les contrôles SQL du dépôt ----

do $$
declare
  failures text[] := '{}';
  a1 public.estimate_versions;
  d1 public.estimate_documents;
begin
  select * into a1 from public.estimate_versions where id = 'b2000000-0000-4000-8000-000000000101';
  select * into d1 from public.estimate_documents where id = 'b2000000-0000-4000-8000-000000000301';

  -- Scénarios attendus.
  if a1.status is distinct from 'sent' or a1.calc_engine_version <> 1 or a1.seal_hash is null
    or a1.seal_payload_version is not null then
    failures := array_append(failures, 'A1 must be a sealed historical v1 without seal marker');
  end if;
  if not exists (
    select 1 from public.estimate_versions
    where id = 'b2000000-0000-4000-8000-000000000102' and status = 'draft' and calc_engine_version = 1
  ) then
    failures := array_append(failures, 'A2 must be a v1 draft');
  end if;
  if not exists (
    select 1 from public.supplier_pricebook
    where id = 'b2000000-0000-4000-8000-000000000033' and unit_price_cents = 0
  ) then
    failures := array_append(failures, 'the zero-price supplier offer is missing');
  end if;
  if (select count(*) from public.estimate_template_items
      where template_id = 'b2000000-0000-4000-8000-000000000401') <> 2 then
    failures := array_append(failures, 'the template must keep its section and line');
  end if;

  -- Références que le mode replica n'a pas contrôlées.
  if d1.version_id is distinct from a1.id
    or not exists (
      select 1 from public.portal_tokens
      where id = 'b2000000-0000-4000-8000-000000000321' and version_id = a1.id
    )
    or not exists (
      select 1 from public.estimate_emails
      where id = 'b2000000-0000-4000-8000-000000000311' and version_id = a1.id
    ) then
    failures := array_append(failures, 'synthetic history references are inconsistent');
  end if;

  -- Contrôles SQL du dépôt.
  if public.estimate_offer_document_valid(d1, a1, true) is not true then
    failures := array_append(failures, 'D1 must be a valid legacy document');
  end if;
  if public.estimate_offer_document_valid(d1, a1, false) is not false then
    failures := array_append(failures, 'D1 must stay outside the strict offer contract');
  end if;
  if cardinality(failures) > 0 then
    raise exception using
      errcode = '23514',
      message = 'LOT2_UPGRADE_FIXTURE_INVALID',
      detail = array_to_string(failures, '; ');
  end if;
end;
$$;

commit;
