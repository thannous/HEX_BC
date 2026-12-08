-- PU imposé d'une ligne du moteur 3 (décision du 08/12/2026).
--
-- Un chiffreur reprend pour un même client les PU HT déjà vendus, au centime, même quand ils ont été imposés
-- commercialement et ne suivent pas le sous-détail. imposed_pu_ht_cents porte ce PU de vente :
-- - PU = PU imposé, brut = ⌈Q × PU⌋ ; déboursé, heures, coefficients restent les saisies : la marge reste vraie ;
-- - un changement de coefficient de vente de la version ne change pas une ligne à PU imposé ; la remise de version
--   s'y applique comme ailleurs (répartie au brut) ;
-- - FO/MO bruts : au prorata des parts de vente calculées ; sans aucune part, la MO s'il y a des heures par unité,
--   sinon la FO ; la MO entre atelier et chantier par leurs heures (chantier sans heures ou sans ventilation) ;
-- - nul = PU calculé ; réservé aux lignes du moteur 3 ; aucune ligne existante ne change.
--
-- Le jumeau SQL du moteur (lecture, calcul, entrée canonique) suit le moteur TS (src/lib/estimates/engine-v3/line.ts).
-- Les écrivains gardés (lot, création unitaire, duplication de version, annulation de création) apprennent la
-- colonne par des remplacements ancrés, comme 20261205101937 : chaque ancre est comptée avant d'être remplacée.
begin;
set local lock_timeout = '2s';

alter table public.estimate_items add column imposed_pu_ht_cents integer;
-- Ajoutée NOT VALID, puis validée à part : l'ajout ne parcourt pas la table, la validation lit une colonne encore
-- vide. Dans cette transaction, le verrou exclusif pris par l'ajout de colonne reste tenu jusqu'au commit.
alter table public.estimate_items add constraint estimate_items_imposed_pu_check check (
  imposed_pu_ht_cents is null or (item_type = 'line'::public.estimate_item_type and imposed_pu_ht_cents > 0)
) not valid;
alter table public.estimate_items validate constraint estimate_items_imposed_pu_check;
comment on column public.estimate_items.imposed_pu_ht_cents is
  'PU de vente HT imposé (centimes, moteur 3) : remplace le PU calculé de la ligne chiffrée ; nul = PU calculé. Le déboursé reste celui des saisies.';

-- Réservée au moteur 3 (copie de 20261017162000, une condition ajoutée).
CREATE OR REPLACE FUNCTION public.guard_estimate_item_engine_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  target_engine_version smallint;
  previous_engine_version smallint;
begin
  select version.calc_engine_version
    into target_engine_version
  from public.estimate_versions version
  where version.id = new.version_id;

  if tg_op = 'UPDATE' and old.version_id is distinct from new.version_id then
    select version.calc_engine_version
      into previous_engine_version
    from public.estimate_versions version
    where version.id = old.version_id;
  end if;

  -- Lot 2, sub-lot 2.5 (M4): the v3 line columns are reserved to engine 3 (D4, D9).
  if target_engine_version is distinct from 3
    and (
      new.unit_code is not null
      or new.pricing_status is distinct from 'priced'::public.estimate_line_pricing_status
      or new.h_mo_per_unit is not null
      or new.h_mo_atelier_per_unit is not null
      or new.h_mo_chantier_per_unit is not null
      or new.snapshot_gross_ht_cents is not null
      or new.snapshot_gross_fo_ht_cents is not null
      or new.imposed_pu_ht_cents is not null -- PU imposé (ajout)
    )
  then
    raise exception using
      errcode = '0A000',
      message = 'ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED';
  end if;

  if target_engine_version is distinct from 3
    and previous_engine_version is distinct from 3
  then
    return new;
  end if;

  if tg_op = 'UPDATE'
    and old.version_id is not distinct from new.version_id
    and to_jsonb(new) - array['title', 'position', 'aid', 'parent_id', 'updated_at']
      = to_jsonb(old) - array['title', 'position', 'aid', 'parent_id', 'updated_at']
  then
    return new;
  end if;

  if previous_engine_version is not distinct from 3
    or coalesce(
      pg_catalog.current_setting('miaouffrage.estimate_v3_writer', true),
      ''
    ) <> new.version_id::text
  then
    raise exception using
      errcode = '0A000',
      message = 'ESTIMATE_V3_WRITER_NOT_SUPPORTED';
  end if;

  return new;
end;
$function$;

-- Jumeau SQL : un 20e attribut d'entrée (la provision FO se repliait dans K FO ; un PU imposé ne se replie pas).
alter type private.estimate_v3_item_input add attribute imposed_pu_ht_cents numeric;

-- Lecture (copie de 20261024142907, précision de K FO de 20261112093830 ; une lecture ajoutée).
CREATE OR REPLACE FUNCTION private.estimate_v3_read_item(p_item jsonb)
 RETURNS private.estimate_v3_item_input
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
declare
  item private.estimate_v3_item_input;
  uuid_pattern constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
begin
  if jsonb_typeof(p_item) is distinct from 'object'
    or jsonb_typeof(p_item -> 'id') is distinct from 'string'
    or (p_item ->> 'id') !~ uuid_pattern
    or jsonb_typeof(p_item -> 'item_type') is distinct from 'string'
    or (p_item ->> 'item_type') not in ('section', 'line')
    or coalesce(jsonb_typeof(p_item -> 'parent_id'), 'null') not in ('null', 'string')
    or (jsonb_typeof(p_item -> 'parent_id') = 'string' and (p_item ->> 'parent_id') !~ uuid_pattern) then
    raise exception using errcode = '22023', message = 'ESTIMATE_V3_INPUT_INVALID',
      detail = 'every item is an object with a uuid id, an item_type section or line and a null or uuid parent_id';
  end if;
  item.id := (p_item ->> 'id')::uuid;
  item.item_type := p_item ->> 'item_type';
  item.parent_id := (p_item ->> 'parent_id')::uuid;
  if item.item_type = 'section' then
    return item;
  end if;

  if jsonb_typeof(p_item -> 'pricing_status') is distinct from 'string'
    or (p_item ->> 'pricing_status') not in ('priced', 'included', 'for_memory', 'not_priced', 'out_of_scope', 'not_applicable')
    or coalesce(jsonb_typeof(p_item -> 'unit_code'), 'null') not in ('null', 'string') then
    raise exception using errcode = '22023', message = 'ESTIMATE_V3_INPUT_INVALID',
      detail = format('line %s needs one of the six pricing statuses and a null or text unit_code', item.id);
  end if;
  item.pricing_status := p_item ->> 'pricing_status';
  item.unit_code := p_item ->> 'unit_code';
  item.tax_rate_bp := private.estimate_v3_input_number(p_item, 'tax_rate_bp', 0, 10000, null, false);
  item.quantity := private.estimate_v3_input_number(p_item, 'quantity', 3, 999999999.999, 0, false);
  item.unit_price_ht_cents := private.estimate_v3_input_number(p_item, 'unit_price_ht_cents', 0, 2147483647, 0, false);
  item.k_fo := private.estimate_v3_input_number(p_item, 'k_fo', 6, 999999999.999, 1, false);
  -- TI-534 (ajout) : provision FO de la ligne, numeric(4,3), 1 si absente, repliée dans K FO par un
  -- produit exact : FO_u = P × provision × K FO. Le type d'entrée garde ses 19 attributs.
  item.k_fo := item.k_fo * private.estimate_v3_input_number(p_item, 'fo_provision', 3, 9.999, 1, false);
  -- Heures par unité nullables : une colonne nulle donne des heures de ligne nulles (I-04) et
  -- vaut 0 dans la MO.
  item.h_mo_per_unit := private.estimate_v3_input_number(p_item, 'h_mo_per_unit', 4, 99999999.9999, null, true);
  item.h_mo_atelier_per_unit := private.estimate_v3_input_number(p_item, 'h_mo_atelier_per_unit', 4, 99999999.9999, null, true);
  item.h_mo_chantier_per_unit := private.estimate_v3_input_number(p_item, 'h_mo_chantier_per_unit', 4, 99999999.9999, null, true);
  item.h_mo_majoration := private.estimate_v3_input_number(p_item, 'h_mo_majoration', 4, 99999999.9999, 1, false);
  item.k_mo := private.estimate_v3_input_number(p_item, 'k_mo', 3, 999999999.999, 1, false);
  item.k_mo_atelier := private.estimate_v3_input_number(p_item, 'k_mo_atelier', 3, 999999999.999, 1, false);
  item.k_mo_chantier := private.estimate_v3_input_number(p_item, 'k_mo_chantier', 3, 999999999.999, 1, false);
  item.labor_rate_cents := private.estimate_v3_input_number(p_item, 'labor_rate_cents', 0, 2147483647, 0, false);
  item.labor_rate_atelier_cents := private.estimate_v3_input_number(p_item, 'labor_rate_atelier_cents', 0, 2147483647, null, true);
  item.labor_rate_chantier_cents := private.estimate_v3_input_number(p_item, 'labor_rate_chantier_cents', 0, 2147483647, null, true);
  -- PU imposé (ajout) : centimes entiers, > 0 ; absent ou nul = PU calculé.
  item.imposed_pu_ht_cents := private.estimate_v3_input_number(p_item, 'imposed_pu_ht_cents', 0, 2147483647, null, true);
  if item.imposed_pu_ht_cents = 0 then
    raise exception using errcode = '22023', message = 'ESTIMATE_V3_INPUT_INVALID',
      detail = format('line %s: an imposed PU is at least 1 cent', item.id);
  end if;
  return item;
end;
$function$;

-- Calcul d'une ligne (copie de 20261017134443 ; PU imposé ajouté).
CREATE OR REPLACE FUNCTION private.estimate_v3_line_values(p_item private.estimate_v3_item_input, p_params private.estimate_v3_params_input)
 RETURNS private.estimate_v3_line_gross
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
declare
  line private.estimate_v3_line_gross;
  uses_split boolean;
  fo_unit numeric;
  mo_atelier_unit numeric;
  mo_chantier_unit numeric;
  fo_weight numeric;
  mo_weight numeric;
  atelier_weight numeric;
  chantier_weight numeric;
  parts bigint[];
  line_hours numeric[];
begin
  if p_item.item_type is distinct from 'line' then
    raise exception using errcode = '22023', message = 'ESTIMATE_V3_INPUT_INVALID',
      detail = 'only a line is priced; a section carries no amount';
  end if;
  line.id := p_item.id;
  line.pricing_status := p_item.pricing_status;
  line.tax_rate_bp := p_item.tax_rate_bp;
  if p_item.pricing_status <> 'priced' then
    line.pu_ht_cents := null;
    line.gross_ht_cents := 0;
    line.gross_fo_ht_cents := 0;
    line.gross_mo_ht_cents := 0;
    line.gross_mo_atelier_ht_cents := 0;
    line.gross_mo_chantier_ht_cents := 0;
    line.cost_ht_cents := 0;
    line.h_mo := case when p_item.h_mo_per_unit is not null then '0.000' end;
    line.h_mo_atelier := case when p_item.h_mo_atelier_per_unit is not null then '0.000' end;
    line.h_mo_chantier := case when p_item.h_mo_chantier_per_unit is not null then '0.000' end;
    return line;
  end if;

  uses_split := p_params.labor_split_enabled and (
    coalesce(p_item.h_mo_atelier_per_unit, 0) > 0
    or p_item.labor_rate_atelier_cents is not null
    or coalesce(p_item.h_mo_chantier_per_unit, 0) > 0
    or p_item.labor_rate_chantier_cents is not null
    or p_item.k_mo_atelier <> 1
    or p_item.k_mo_chantier <> 1
  );
  fo_unit := p_item.unit_price_ht_cents * p_item.k_fo;
  if uses_split then
    mo_atelier_unit := p_item.h_mo_majoration * coalesce(p_item.h_mo_atelier_per_unit, 0)
      * coalesce(p_item.labor_rate_atelier_cents, 0) * p_item.k_mo_atelier;
    mo_chantier_unit := p_item.h_mo_majoration * coalesce(p_item.h_mo_chantier_per_unit, 0)
      * coalesce(p_item.labor_rate_chantier_cents, 0) * p_item.k_mo_chantier;
  else
    mo_atelier_unit := 0;
    mo_chantier_unit := p_item.h_mo_majoration * coalesce(p_item.h_mo_per_unit, 0)
      * p_item.labor_rate_cents * p_item.k_mo;
  end if;
  fo_weight := fo_unit * p_params.sale_coefficient_fo;
  mo_weight := (mo_atelier_unit + mo_chantier_unit) * p_params.sale_coefficient_mo;

  atelier_weight := mo_atelier_unit;
  chantier_weight := mo_chantier_unit;

  line.pu_ht_cents := private.estimate_v3_amount(private.estimate_round_half_up(fo_weight + mo_weight), 'pu_ht_cents');
  -- PU imposé (ajout) : il remplace le PU calculé ; le déboursé et les heures restent ceux des saisies. Le brut se
  -- répartit au prorata des parts de vente calculées ; sans aucune, en MO s'il y a des heures par unité, sinon en FO,
  -- et la MO entre atelier et chantier par leurs heures (chantier sans heures ou sans ventilation).
  if p_item.imposed_pu_ht_cents is not null then
    line.pu_ht_cents := p_item.imposed_pu_ht_cents;
    if fo_weight = 0 and mo_weight = 0 then
      if coalesce(p_item.h_mo_per_unit, 0) > 0 or coalesce(p_item.h_mo_atelier_per_unit, 0) > 0
        or coalesce(p_item.h_mo_chantier_per_unit, 0) > 0 then
        mo_weight := 1;
      else
        fo_weight := 1;
      end if;
    end if;
    if atelier_weight = 0 and chantier_weight = 0 then
      if uses_split then
        atelier_weight := coalesce(p_item.h_mo_atelier_per_unit, 0);
        chantier_weight := coalesce(p_item.h_mo_chantier_per_unit, 0);
      end if;
      if atelier_weight = 0 and chantier_weight = 0 then
        chantier_weight := 1;
      end if;
    end if;
  end if;
  line.gross_ht_cents := private.estimate_v3_amount(
    private.estimate_round_half_up(p_item.quantity * line.pu_ht_cents), 'gross_ht_cents');
  parts := private.estimate_allocate_exact(line.gross_ht_cents, array[fo_weight, mo_weight]);
  line.gross_fo_ht_cents := parts[1];
  line.gross_mo_ht_cents := parts[2];
  parts := private.estimate_allocate_exact(line.gross_mo_ht_cents, array[atelier_weight, chantier_weight]);
  line.gross_mo_atelier_ht_cents := parts[1];
  line.gross_mo_chantier_ht_cents := parts[2];
  line.cost_ht_cents := private.estimate_v3_amount(
    private.estimate_round_half_up(p_item.quantity * (fo_unit + mo_atelier_unit + mo_chantier_unit)), 'cost_ht_cents');
  line_hours := array[
    private.estimate_round_half_up(p_item.quantity * p_item.h_mo_per_unit, 3),
    private.estimate_round_half_up(p_item.quantity * p_item.h_mo_atelier_per_unit, 3),
    private.estimate_round_half_up(p_item.quantity * p_item.h_mo_chantier_per_unit, 3)
  ];
  if exists (select 1 from unnest(line_hours) as hours where hours >= 1000000000) then
    raise exception using errcode = '22003', message = 'ESTIMATE_AMOUNT_OVERFLOW',
      detail = format('line %s: derived line hours exceed numeric(12,3) and are never clamped', p_item.id);
  end if;
  line.h_mo := line_hours[1]::text;
  line.h_mo_atelier := line_hours[2]::text;
  line.h_mo_chantier := line_hours[3]::text;
  return line;
end;
$function$;

-- Heures dérivées : le constructeur prend le 20e attribut ; une ligne qui n'est plus chiffrée perd son PU imposé
-- (copie de 20261017162000).
CREATE OR REPLACE FUNCTION private.derive_estimate_item_v3_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target_engine_version smallint;
  version_tax_rate_bp integer;
  derived private.estimate_v3_line_gross;
begin
  if new.item_type is distinct from 'line'::public.estimate_item_type then
    return new;
  end if;

  select version.calc_engine_version, version.tax_rate_bp
    into target_engine_version, version_tax_rate_bp
  from public.estimate_versions version
  where version.id = new.version_id;

  if target_engine_version is distinct from 3 then
    return new;
  end if;

  if new.tax_rate_bp is null then
    new.tax_rate_bp := version_tax_rate_bp;
  end if;

  if tg_op = 'INSERT' then
    if (coalesce(new.h_mo, 0) > 0 and new.h_mo_per_unit is null)
      or (coalesce(new.h_mo_atelier, 0) > 0 and new.h_mo_atelier_per_unit is null)
      or (coalesce(new.h_mo_chantier, 0) > 0 and new.h_mo_chantier_per_unit is null)
    then
      raise exception using
        errcode = '22023',
        message = 'ESTIMATE_V3_LABOR_HOURS_PER_UNIT_REQUIRED';
    end if;
  elsif (
      new.h_mo is distinct from old.h_mo
      or new.h_mo_atelier is distinct from old.h_mo_atelier
      or new.h_mo_chantier is distinct from old.h_mo_chantier
    )
    and new.quantity is not distinct from old.quantity
    and new.h_mo_per_unit is not distinct from old.h_mo_per_unit
    and new.h_mo_atelier_per_unit is not distinct from old.h_mo_atelier_per_unit
    and new.h_mo_chantier_per_unit is not distinct from old.h_mo_chantier_per_unit
    and new.pricing_status is not distinct from old.pricing_status
  then
    raise exception using
      errcode = '22023',
      message = 'ESTIMATE_V3_LABOR_HOURS_PER_UNIT_REQUIRED';
  end if;

  -- Seules les heures sont lues : les autres entrées sont neutres (aucun montant n'est stocké ici).
  derived := private.estimate_v3_line_values(
    row(
      new.id, 'line', new.parent_id, new.pricing_status::text, new.tax_rate_bp, new.unit_code,
      coalesce(new.quantity, 0), 0, 1, new.h_mo_per_unit, new.h_mo_atelier_per_unit,
      new.h_mo_chantier_per_unit, 1, 1, 1, 1, 0, null, null, null
    )::private.estimate_v3_item_input,
    row(1, 1, null, 0, 'none', 1, false, false)::private.estimate_v3_params_input
  );
  new.h_mo := coalesce(derived.h_mo::numeric, 0);
  new.h_mo_atelier := derived.h_mo_atelier::numeric;
  new.h_mo_chantier := derived.h_mo_chantier::numeric;
  -- PU imposé (ajout) : une ligne qui quitte « Chiffrée » perd son PU imposé, par tout écrivain ; il ne revient pas
  -- caché quand elle est de nouveau chiffrée.
  if new.pricing_status is distinct from 'priced'::public.estimate_line_pricing_status then
    new.imposed_pu_ht_cents := null;
  end if;

  return new;
end;
$function$;

-- Entrée canonique depuis les lignes stockées (copie de 20261024142907, une clé ajoutée).
CREATE OR REPLACE FUNCTION private.estimate_v3_canonical_input(p_version_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  target_version public.estimate_versions%rowtype;
  project_owner_id uuid;
  labor_split_enabled boolean;
  canonical_items jsonb;
  context_labor_roles jsonb;
begin
  select version.*
    into target_version
  from public.estimate_versions version
  where version.id = p_version_id;

  if target_version.id is null or target_version.calc_engine_version is distinct from 3 then
    raise exception using errcode = '22023', message = 'ESTIMATE_V3_VERSION_REQUIRED';
  end if;

  select project.user_id
    into project_owner_id
  from public.estimate_projects project
  where project.id = target_version.project_id
    and project.tenant_id = target_version.tenant_id;

  select coalesce(bool_or(flag.enabled), false)
    into labor_split_enabled
  from public.feature_flags flag
  where flag.tenant_id = target_version.tenant_id
    and flag.flag_key = 'EST_031_LABOR_SPLIT';

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', item.id,
      'item_type', 'line',
      'parent_id', item.parent_id,
      'pricing_status', item.pricing_status,
      'tax_rate_bp', item.tax_rate_bp,
      'unit_code', item.unit_code,
      'quantity', coalesce(item.quantity, 0),
      'unit_price_ht_cents', coalesce(item.unit_price_ht_cents, 0),
      'k_fo', coalesce(item.k_fo, 1),
      'fo_provision', coalesce(item.fo_provision, 1), -- TI-534 (ajout)
      'h_mo_per_unit', item.h_mo_per_unit,
      'h_mo_atelier_per_unit', item.h_mo_atelier_per_unit,
      'h_mo_chantier_per_unit', item.h_mo_chantier_per_unit,
      'h_mo_majoration', coalesce(item.h_mo_majoration, 1),
      'k_mo', coalesce(item.k_mo, 1),
      'k_mo_atelier', coalesce(item.k_mo_atelier, 1),
      'k_mo_chantier', coalesce(item.k_mo_chantier, 1),
      'labor_rate_cents', coalesce(role_legacy.hourly_rate_cents, 0),
      'labor_rate_atelier_cents', role_atelier.hourly_rate_cents,
      'labor_rate_chantier_cents', role_chantier.hourly_rate_cents,
      'imposed_pu_ht_cents', item.imposed_pu_ht_cents -- PU imposé (ajout)
    ) order by item.id), '[]'::jsonb)
    into canonical_items
  from public.estimate_items item
  left join public.labor_roles role_legacy
    on role_legacy.id = item.labor_role_id
   and role_legacy.tenant_id = target_version.tenant_id
   and role_legacy.user_id = project_owner_id
  left join public.labor_roles role_atelier
    on role_atelier.id = item.labor_role_atelier_id
   and role_atelier.tenant_id = target_version.tenant_id
   and role_atelier.user_id = project_owner_id
  left join public.labor_roles role_chantier
    on role_chantier.id = item.labor_role_chantier_id
   and role_chantier.tenant_id = target_version.tenant_id
   and role_chantier.user_id = project_owner_id
  where item.version_id = target_version.id
    and item.tenant_id = target_version.tenant_id
    and item.item_type = 'line'::public.estimate_item_type;

  -- Contexte figé (§6.5) : rôles cités par les lignes, par id croissant, comme le gel v2.
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', referenced.role_id,
      'hourly_rate_cents', coalesce(role.hourly_rate_cents, 0)
    ) order by referenced.role_id), '[]'::jsonb)
    into context_labor_roles
  from (
    select item.labor_role_id as role_id
    from public.estimate_items item
    where item.version_id = target_version.id
      and item.tenant_id = target_version.tenant_id
    union
    select item.labor_role_atelier_id
    from public.estimate_items item
    where item.version_id = target_version.id
      and item.tenant_id = target_version.tenant_id
    union
    select item.labor_role_chantier_id
    from public.estimate_items item
    where item.version_id = target_version.id
      and item.tenant_id = target_version.tenant_id
  ) referenced
  left join public.labor_roles role
    on role.id = referenced.role_id
   and role.tenant_id = target_version.tenant_id
   and role.user_id = project_owner_id
  where referenced.role_id is not null;

  return jsonb_build_object(
    'params', jsonb_build_object(
      'sale_coefficient_fo', target_version.sale_coefficient_fo,
      'sale_coefficient_mo', target_version.sale_coefficient_mo,
      'discount_amount_cents', target_version.discount_amount_cents,
      'discount_bp', target_version.discount_bp,
      'rounding_mode', target_version.rounding_mode::text,
      'rounding_step_cents', target_version.rounding_step_cents,
      'reverse_charge', target_version.contractor_role = 'subcontractor',
      'labor_split_enabled', labor_split_enabled
    ),
    'items', canonical_items,
    'labor_roles', context_labor_roles
  );
end;
$function$;

-- Écrivains gardés : la colonne suit la saisie par lot, la duplication de version et l'annulation de création.
do $migration$
declare
  definition text;
  edit record;
begin
  for edit in select * from (values
    ('private.canonical_estimate_batch_operations(jsonb)'::regprocedure, 1,
      $old$'status_reason']; -- TI-682 (ajout) : status_reason$old$,
      $new$'status_reason','imposed_pu_ht_cents']; -- TI-682 (ajout) : status_reason ; PU imposé (ajout)$new$),
    ('private.canonical_estimate_batch_operations(jsonb)'::regprocedure, 1,
      $old$'h_mo_per_unit','h_mo_atelier_per_unit','h_mo_chantier_per_unit') then continue; end if;$old$,
      $new$'h_mo_per_unit','h_mo_atelier_per_unit','h_mo_chantier_per_unit','imposed_pu_ht_cents') then continue; end if;$new$),
    ('private.canonical_estimate_batch_operations(jsonb)'::regprocedure, 1,
      $old$if key in('position','source_page','unit_price_ht_cents','tax_rate_bp') or key=any(money_keys) then$old$,
      $new$if key in('position','source_page','unit_price_ht_cents','tax_rate_bp','imposed_pu_ht_cents') or key=any(money_keys) then$new$),
    ('private.canonical_estimate_batch_operations(jsonb)'::regprocedure, 1,
      $old$if key in('position','source_page') and (data->>key)::numeric<1$old$,
      $new$if key in('position','source_page','imposed_pu_ht_cents') and (data->>key)::numeric<1$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 2,
      $old$h_mo_chantier_per_unit,source_metadata,status_reason) -- TI-682 (ajout) : status_reason$old$,
      $new$h_mo_chantier_per_unit,source_metadata,status_reason,imposed_pu_ht_cents) -- TI-682 (ajout) : status_reason ; PU imposé (ajout)$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$'{}'::jsonb),i.status_reason -- TI-682 (ajout) : i.status_reason$old$,
      $new$'{}'::jsonb),i.status_reason,i.imposed_pu_ht_cents -- TI-682 (ajout) : i.status_reason ; PU imposé (ajout)$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$item.status_reason); -- TI-682 (ajout) : item.status_reason$old$,
      $new$item.status_reason,item.imposed_pu_ht_cents); -- TI-682 (ajout) : item.status_reason ; PU imposé (ajout)$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$status_reason=item.status_reason,$old$,
      $new$status_reason=item.status_reason,imposed_pu_ht_cents=item.imposed_pu_ht_cents,$new$),
    -- Le reçu d'une création omet la colonne quand elle est nulle, comme status_reason : les reçus d'avant restent égaux.
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$case when i.offer_choice is null then 'offer_choice' end],null)$old$,
      $new$case when i.offer_choice is null then 'offer_choice' end,case when i.imposed_pu_ht_cents is null then 'imposed_pu_ht_cents' end],null)$new$),
    -- La création unitaire (annulation d'une suppression hors lot) recrée la ligne à son PU imposé.
    ('public.atomic_create_estimate_item(uuid,jsonb,jsonb,jsonb,timestamptz,uuid,jsonb)'::regprocedure, 1,
      $old$'h_mo_per_unit','h_mo_atelier_per_unit','h_mo_chantier_per_unit'] <> '{}'::jsonb$old$,
      $new$'h_mo_per_unit','h_mo_atelier_per_unit','h_mo_chantier_per_unit','imposed_pu_ht_cents'] <> '{}'::jsonb$new$),
    -- Un PU imposé illisible (pas un entier de centimes > 0, ou sur une section) est refusé par son nom.
    ('public.atomic_create_estimate_item(uuid,jsonb,jsonb,jsonb,timestamptz,uuid,jsonb)'::regprocedure, 1,
      $old$    or p_item->>'position' !~ '^[0-9]+$'
  then raise exception$old$,
      $new$    or p_item->>'position' !~ '^[0-9]+$'
    or coalesce(p_item->'imposed_pu_ht_cents', 'null'::jsonb) <> 'null'::jsonb and (p_item->>'item_type' <> 'line'
      or jsonb_typeof(p_item->'imposed_pu_ht_cents') <> 'number' or p_item->>'imposed_pu_ht_cents' !~ '^[1-9][0-9]{0,9}$'
      or (p_item->>'imposed_pu_ht_cents')::numeric > 2147483647) -- PU imposé (ajout)
  then raise exception$new$),
    ('public.atomic_create_estimate_item(uuid,jsonb,jsonb,jsonb,timestamptz,uuid,jsonb)'::regprocedure, 1,
      $old$unit_code,pricing_status,h_mo_per_unit,h_mo_atelier_per_unit,h_mo_chantier_per_unit)$old$,
      $new$unit_code,pricing_status,h_mo_per_unit,h_mo_atelier_per_unit,h_mo_chantier_per_unit,imposed_pu_ht_cents)$new$),
    ('public.atomic_create_estimate_item(uuid,jsonb,jsonb,jsonb,timestamptz,uuid,jsonb)'::regprocedure, 1,
      $old$item_row.h_mo_atelier_per_unit,item_row.h_mo_chantier_per_unit);$old$,
      $new$item_row.h_mo_atelier_per_unit,item_row.h_mo_chantier_per_unit,item_row.imposed_pu_ht_cents);$new$),
    -- Une nouvelle version garde le PU imposé de chaque ligne.
    ('public.duplicate_estimate_version_without_product_id(uuid,boolean)'::regprocedure, 1,
      E'    status_reason, -- TI-682 (ajout) : et le motif interne\n',
      E'    status_reason, -- TI-682 (ajout) : et le motif interne\n    imposed_pu_ht_cents, -- PU imposé (ajout)\n'),
    ('public.duplicate_estimate_version_without_product_id(uuid,boolean)'::regprocedure, 1,
      E'    src.status_reason, -- TI-682 (ajout)\n',
      E'    src.status_reason, -- TI-682 (ajout)\n    src.imposed_pu_ht_cents, -- PU imposé (ajout)\n'),
    -- Une création imposée depuis n'est plus une création intacte : son annulation est refusée.
    ('private.estimate_batch_can_undo_creation(public.estimate_items,uuid,uuid)'::regprocedure, 1,
      $old$'fo_price_origin','k_fo','k_fo_manual',$old$,
      $new$'fo_price_origin','k_fo','k_fo_manual','imposed_pu_ht_cents',$new$)
  ) as patches(target, expected, old_text, new_text) loop
    definition := pg_get_functiondef(edit.target);
    if cardinality(string_to_array(definition, edit.old_text)) <> edit.expected + 1 then
      raise exception 'Unexpected shared estimate function: % (%)', edit.target, left(edit.old_text, 60);
    end if;
    execute replace(definition, edit.old_text, edit.new_text);
  end loop;
end
$migration$;

commit;
