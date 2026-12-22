-- Préparer le PDF d'un gros devis : le gel des montants et le contrôle du contrat client traitent les lignes par lot.
-- Sur un devis de 2 031 lignes, le gel passait 2,7 s dans dix déclencheurs par ligne, et chaque contrôle du contrat
-- relisait toutes les lignes une fois par section, deux fois par publication. Aucun montant, aucune règle, aucune ligne
-- de journal et aucun droit ne changent.
begin;

-- Les heures d'une ligne, seules : le déclencheur qui les dérive calculait tous les montants de la ligne pour les lire.
-- estimate_v3_line_values les prend ici aussi : la règle n'est écrite qu'une fois.
create function private.estimate_v3_line_hours(
  p_item_id uuid, p_pricing_status text, p_quantity numeric,
  p_h_mo_per_unit numeric, p_h_mo_atelier_per_unit numeric, p_h_mo_chantier_per_unit numeric
) returns numeric[] language plpgsql immutable parallel safe set search_path = '' as $$
declare
  line_hours numeric[];
begin
  if p_pricing_status <> 'priced' then
    return array[
      case when p_h_mo_per_unit is not null then 0.000 end,
      case when p_h_mo_atelier_per_unit is not null then 0.000 end,
      case when p_h_mo_chantier_per_unit is not null then 0.000 end
    ];
  end if;
  line_hours := array[
    private.estimate_round_half_up(p_quantity * p_h_mo_per_unit, 3),
    private.estimate_round_half_up(p_quantity * p_h_mo_atelier_per_unit, 3),
    private.estimate_round_half_up(p_quantity * p_h_mo_chantier_per_unit, 3)
  ];
  if line_hours[1] >= 1000000000 or line_hours[2] >= 1000000000 or line_hours[3] >= 1000000000 then
    raise exception using errcode = '22003', message = 'ESTIMATE_AMOUNT_OVERFLOW',
      detail = format('line %s: derived line hours exceed numeric(12,3) and are never clamped', p_item_id);
  end if;
  return line_hours;
end;
$$;

-- Le gel v3 de cette version est en cours, dans la fonction du rôle de service qui l'a verrouillée et contrôlée.
create function private.freezing_estimate_v3(p_version_id uuid)
returns boolean language plpgsql stable set search_path = '' as $$
begin
  return coalesce(
    pg_catalog.current_setting('miaouffrage.estimate_v3_freeze_items', true) = p_version_id::text
    and pg_catalog.current_setting('miaouffrage.estimate_v3_writer', true) = p_version_id::text
    and pg_catalog.current_setting('miaouffrage.estimate_snapshot_freeze', true) = 'on'
    and pg_catalog.current_setting('role', true) = 'service_role', false);
end;
$$;

-- La même ligne de devis, aux montants gelés près.
create function private.same_line_but_frozen_amounts(p_old record, p_new record)
returns boolean language plpgsql immutable set search_path = '' as $$
begin
  if p_new.item_type is distinct from 'line'::public.estimate_item_type then return false; end if;
  p_old.pu_ht_cents := p_new.pu_ht_cents;
  p_old.snapshot_pu_ht_cents := p_new.snapshot_pu_ht_cents;
  p_old.snapshot_gross_ht_cents := p_new.snapshot_gross_ht_cents;
  p_old.snapshot_gross_fo_ht_cents := p_new.snapshot_gross_fo_ht_cents;
  p_old.snapshot_fo_ht_cents := p_new.snapshot_fo_ht_cents;
  p_old.snapshot_mo_ht_cents := p_new.snapshot_mo_ht_cents;
  p_old.snapshot_mo_atelier_ht_cents := p_new.snapshot_mo_atelier_ht_cents;
  p_old.snapshot_mo_chantier_ht_cents := p_new.snapshot_mo_chantier_ht_cents;
  p_old.line_total_ht_cents := p_new.line_total_ht_cents;
  p_old.line_tax_cents := p_new.line_tax_cents;
  p_old.line_total_ttc_cents := p_new.line_total_ttc_cents;
  p_old.updated_at := p_new.updated_at;
  return p_old is not distinct from p_new;
end;
$$;

revoke all on function private.estimate_v3_line_hours(uuid,text,numeric,numeric,numeric,numeric) from public, anon, authenticated, service_role;
revoke all on function private.freezing_estimate_v3(uuid) from public, anon, authenticated, service_role;
revoke all on function private.same_line_but_frozen_amounts(record,record) from public, anon, authenticated, service_role;

do $migration$
declare
  definition text;
  current_target regprocedure;
  edit record;
begin
  -- Les retouches d'une même fonction s'appliquent ensemble : chaque définition n'est remplacée qu'une fois.
  for edit in select patches.*, lead(target) over (order by rank) as next_target from (values
    (1, 'private.estimate_allocate_exact(bigint,numeric[])'::regprocedure,
      $old$  weight_total numeric;
  allocation bigint[];
begin
$old$,
      $new$  weight_total numeric;
  allocation bigint[];
  first_part bigint;
begin
  -- Deux parts (FO/MO, atelier/chantier) : quatre répartitions par ligne et par calcul, sans requête. Le centime restant
  -- va au plus grand reste, à la première part à égalité. Toute entrée refusée suit le chemin général.
  if weight_count = 2 and p_amount >= 0 and p_weights[1] >= 0 and p_weights[2] >= 0 then
    weight_total := p_weights[1] + p_weights[2];
    if weight_total = 0 then
      return array[p_amount - p_amount / 2, p_amount / 2];
    end if;
    first_part := div(p_amount * p_weights[1], weight_total)::bigint;
    if first_part + div(p_amount * p_weights[2], weight_total)::bigint < p_amount
      and mod(p_amount * p_weights[1], weight_total) >= mod(p_amount * p_weights[2], weight_total)
    then
      first_part := first_part + 1;
    end if;
    return array[first_part, p_amount - first_part];
  end if;
$new$),
    (2, 'private.estimate_v3_line_values(private.estimate_v3_item_input,private.estimate_v3_params_input)'::regprocedure,
      $old$  line.tax_rate_bp := p_item.tax_rate_bp;
$old$,
      $new$  line.tax_rate_bp := p_item.tax_rate_bp;
  line_hours := private.estimate_v3_line_hours(p_item.id, p_item.pricing_status, p_item.quantity,
    p_item.h_mo_per_unit, p_item.h_mo_atelier_per_unit, p_item.h_mo_chantier_per_unit);
  line.h_mo := line_hours[1]::text;
  line.h_mo_atelier := line_hours[2]::text;
  line.h_mo_chantier := line_hours[3]::text;
$new$),
    (3, 'private.estimate_v3_line_values(private.estimate_v3_item_input,private.estimate_v3_params_input)'::regprocedure,
      $old$    line.cost_ht_cents := 0;
    line.h_mo := case when p_item.h_mo_per_unit is not null then '0.000' end;
    line.h_mo_atelier := case when p_item.h_mo_atelier_per_unit is not null then '0.000' end;
    line.h_mo_chantier := case when p_item.h_mo_chantier_per_unit is not null then '0.000' end;
$old$,
      $new$    line.cost_ht_cents := 0;
$new$),
    (4, 'private.estimate_v3_line_values(private.estimate_v3_item_input,private.estimate_v3_params_input)'::regprocedure,
      $old$  line_hours := array[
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
$old$,
      $new$$new$),
    (5, 'private.derive_estimate_item_v3_columns()'::regprocedure,
      $old$  derived private.estimate_v3_line_gross;
$old$,
      $new$  line_hours numeric[];
$new$),
    (6, 'private.derive_estimate_item_v3_columns()'::regprocedure,
      $old$  -- Seules les heures sont lues : les autres entrées sont neutres (aucun montant n'est stocké ici).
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
$old$,
      $new$  -- Seules les heures sont écrites ici : aucun montant n'est calculé.
  line_hours := private.estimate_v3_line_hours(new.id, new.pricing_status::text, coalesce(new.quantity, 0),
    new.h_mo_per_unit, new.h_mo_atelier_per_unit, new.h_mo_chantier_per_unit);
  new.h_mo := coalesce(line_hours[1], 0);
  new.h_mo_atelier := line_hours[2];
  new.h_mo_chantier := line_hours[3];
$new$),
    (7, 'public.guard_estimate_item_engine_columns()'::regprocedure,
      $old$  if tg_op = 'UPDATE'
    and old.version_id is not distinct from new.version_id
    and to_jsonb(new)$old$,
      $new$  -- L'écrivain v3 de cette version est admis plus bas quoi qu'il change : inutile de comparer les deux lignes.
  if tg_op = 'UPDATE'
    and old.version_id is not distinct from new.version_id
    and pg_catalog.current_setting('miaouffrage.estimate_v3_writer', true) = new.version_id::text
  then
    return new;
  end if;

  if tg_op = 'UPDATE'
    and old.version_id is not distinct from new.version_id
    and to_jsonb(new)$new$),
    (8, 'public.bump_estimate_content_revision_from_item()'::regprocedure,
      $old$  if tg_op = 'UPDATE'
    and pg_catalog.current_setting('role', true) = 'service_role'
    and old.id = new.id and old.version_id = new.version_id and old.tenant_id = new.tenant_id
    and old.item_type = 'line'::public.estimate_item_type and new.item_type = old.item_type
    and new.version_id::text = coalesce(pg_catalog.current_setting('miaouffrage.estimate_v3_freeze_items', true), '')
    and new.version_id::text = coalesce(pg_catalog.current_setting('miaouffrage.estimate_v3_writer', true), '')
    and coalesce(pg_catalog.current_setting('miaouffrage.estimate_snapshot_freeze', true), '') = 'on'
    and (to_jsonb(new) - array['pu_ht_cents','snapshot_pu_ht_cents','snapshot_gross_ht_cents','snapshot_gross_fo_ht_cents','snapshot_fo_ht_cents','snapshot_mo_ht_cents','snapshot_mo_atelier_ht_cents','snapshot_mo_chantier_ht_cents','line_total_ht_cents','line_tax_cents','line_total_ttc_cents','updated_at']) is not distinct from (to_jsonb(old) - array['pu_ht_cents','snapshot_pu_ht_cents','snapshot_gross_ht_cents','snapshot_gross_fo_ht_cents','snapshot_fo_ht_cents','snapshot_mo_ht_cents','snapshot_mo_atelier_ht_cents','snapshot_mo_chantier_ht_cents','line_total_ht_cents','line_tax_cents','line_total_ttc_cents','updated_at'])
  then return new;
  end if;
$old$,
      $new$  if tg_op = 'UPDATE' then
    if private.freezing_estimate_v3(new.version_id) and private.same_line_but_frozen_amounts(old, new) then
      return new;
    end if;
  end if;
$new$),
    (9, 'private.source_coverage_invalidate()'::regprocedure,
      $old$  if tg_op='UPDATE' and tg_table_name='estimate_items' then
$old$,
      $new$  if tg_op='UPDATE' and tg_table_name='estimate_items' then
    -- The v3 freeze writes amounts only: none of them is technical.
    if private.freezing_estimate_v3(new.version_id) and private.same_line_but_frozen_amounts(old,new) then return null; end if;
$new$),
    (10, 'public.log_estimate_audit()'::regprocedure,
      $old$  elsif tg_op = 'UPDATE' and tg_table_name = 'estimate_items' then
$old$,
      $new$  elsif tg_op = 'UPDATE' and tg_table_name = 'estimate_items' then
    -- The v3 freeze journals every line it writes itself, in the statement that writes them.
    if old.version_id = new.version_id and private.freezing_estimate_v3(new.version_id) then
      return new;
    end if;
$new$),
    (11, 'public.assign_tenant_id()'::regprocedure,
      $old$    audit_estimate_version_id := nullif(to_jsonb(new)->>'estimate_version_id', '')::uuid;
$old$,
      $new$    audit_estimate_version_id := new.estimate_version_id;
$new$),
    (12, 'public.freeze_estimate_v3_snapshot(uuid,uuid,timestamptz,bigint,uuid,text,jsonb,jsonb,jsonb)'::regprocedure,
      $old$  -- Only revision bumps are batched; item audit and source coverage triggers still run.
$old$,
      $new$  -- The row triggers leave these writes to this function: revision steps and audit rows are written once, below.
$new$),
    (13, 'public.freeze_estimate_v3_snapshot(uuid,uuid,timestamptz,bigint,uuid,text,jsonb,jsonb,jsonb)'::regprocedure,
      $old$  returning prior.before_data, to_jsonb(item.*) as after_data
  ) select count(*)$old$,
      $new$  returning item.id, item.tenant_id, prior.before_data, to_jsonb(item.*) as after_data
  ), journal as (
    insert into public.audit_logs (tenant_id,user_id,table_name,record_id,estimate_version_id,action,before_data,after_data)
    select written.tenant_id, coalesce((select auth.uid()), project_owner_id), 'estimate_items', written.id,
      target_version.id, 'UPDATE', written.before_data, written.after_data
    from writes written
  ) select count(*)$new$),
    (14, 'public.estimate_offer_client_valid_v2(jsonb,jsonb)'::regprocedure,
      $old$  for row_value in select r from jsonb_array_elements(rows_value)r where r->>'kind'='section' loop
    with recursive descendants(descendant_value) as (
      select r from jsonb_array_elements(rows_value)r where r->'parentId'=row_value->'id'
      union all select r from jsonb_array_elements(rows_value)r join descendants d on r->'parentId'=d.descendant_value->'id'
    ) select coalesce(sum((descendant_value->>'saleHtCents')::numeric),0),
      coalesce(sum((descendant_value->>'foSaleHtCents')::numeric),0),coalesce(sum((descendant_value->>'moSaleHtCents')::numeric),0)
      into section_sum,section_fo,section_mo from descendants where descendant_value->>'kind'='line';
    if section_sum<>(row_value->>'saleHtCents')::numeric or (portions and
      (section_fo<>(row_value->>'foSaleHtCents')::numeric or section_mo<>(row_value->>'moSaleHtCents')::numeric)) then return false; end if;
  end loop;
$old$,
      $new$  -- Each line climbs to its ancestors once, instead of one descent through every row per section.
  if exists(
    with recursive offer_rows as materialized (
      select r->>'id' as id,r->>'parentId' as parent_id,r->>'kind' as kind,(r->>'saleHtCents')::numeric as sale,
        (r->>'foSaleHtCents')::numeric as fo,(r->>'moSaleHtCents')::numeric as mo from jsonb_array_elements(rows_value)r
    ), climbing as (
      select parent_id,sale,fo,mo from offer_rows where kind='line'
      union all
      select section.parent_id,line.sale,line.fo,line.mo from climbing line join offer_rows section on section.id=line.parent_id
    ), section_sums as (
      select parent_id,sum(sale) as sale,sum(fo) as fo,sum(mo) as mo from climbing group by parent_id
    )
    select 1 from offer_rows section left join section_sums sums on sums.parent_id=section.id
    where section.kind='section' and (coalesce(sums.sale,0)<>section.sale
      or (portions and (coalesce(sums.fo,0)<>section.fo or coalesce(sums.mo,0)<>section.mo)))
  ) then return false; end if;
$new$),
    (15, 'public.estimate_offer_client_valid_v2(jsonb,jsonb)'::regprocedure,
      $old$  row_sum numeric; section_sum numeric; section_fo numeric; section_mo numeric; quantity numeric;
$old$,
      $new$  row_sum numeric; quantity numeric;
$new$)
  ) as patches(rank, target, old_text, new_text) order by rank loop
    if edit.target is distinct from current_target then
      current_target := edit.target;
      definition := pg_get_functiondef(edit.target);
    end if;
    if cardinality(string_to_array(definition, edit.old_text)) <> 2 then
      raise exception 'Unexpected shared estimate function: % (%)', edit.target, left(edit.old_text, 60);
    end if;
    definition := replace(definition, edit.old_text, edit.new_text);
    if edit.next_target is distinct from edit.target then
      execute definition;
    end if;
  end loop;
end
$migration$;

commit;
