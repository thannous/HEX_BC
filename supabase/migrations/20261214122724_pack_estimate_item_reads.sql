-- Each page of read_estimate_version_items scans the entire version. Pack
-- complete reads in one snapshot, through the same function and caller.
-- One value for a constant column, n otherwise. Never share a JSON object.
-- Part -1 and no columns asks the caller to revert to ordinary pagination.
-- The client restores the usual (position, id) order before any calculation.
begin;

create function public.read_estimate_version_item_blocks(p_tenant_id uuid, p_version_id uuid)
returns table(part integer, total integer, n integer, columns json)
language sql stable security invoker
set search_path = ''
as $$
  with source as materialized (
    select r.*
    from public.read_estimate_version_items(p_tenant_id, p_version_id) r
    limit 12001
  ), budget as materialized (
    -- Bound work before packing, including common large TOAST values.
    select count(*)::integer as rows,
      count(*) > 12000 or sum(pg_column_size(s)::bigint + octet_length(s.title)
        + coalesce(octet_length(s.description), 0) + coalesce(octet_length(s.source_metadata::text), 0))
        > 16777216 as overflow
    from source s
  ), grouped as (
    -- Put siblings from the same batch together. Combine the small batches
    -- so isolated edits cannot create thousands of tiny blocks.
    select s.*, case when count(*) over batch >= 32 then min(id::text) over batch end as batch_id
    from source s where not (select overflow from budget)
    window batch as (partition by parent_id, created_at, updated_at)
  ), numbered as (
    -- Each aggregate uses the same unique ordinal, including ties.
    select g.*, row_number() over (partition by batch_id order by position, id) as seq
    from grouped g
  ), blocks as (
    select batch_id, (seq - 1) / 200 as slice, count(*)::integer as block_size,
      array_agg(id order by seq) as id,
      array_agg(created_at order by seq) as created_at,
      array_agg(updated_at order by seq) as updated_at,
      array_agg(version_id order by seq) as version_id,
      array_agg(parent_id order by seq) as parent_id,
      array_agg(item_type order by seq) as item_type,
      array_agg(position order by seq) as position,
      array_agg(title order by seq) as title,
      array_agg(description order by seq) as description,
      array_agg(quantity order by seq) as quantity,
      array_agg(unit_price_ht_cents order by seq) as unit_price_ht_cents,
      array_agg(tax_rate_bp order by seq) as tax_rate_bp,
      array_agg(k_fo order by seq) as k_fo,
      array_agg(h_mo order by seq) as h_mo,
      array_agg(k_mo order by seq) as k_mo,
      array_agg(pu_ht_cents order by seq) as pu_ht_cents,
      array_agg(labor_role_id order by seq) as labor_role_id,
      array_agg(category_id order by seq) as category_id,
      array_agg(line_total_ht_cents order by seq) as line_total_ht_cents,
      array_agg(line_tax_cents order by seq) as line_tax_cents,
      array_agg(line_total_ttc_cents order by seq) as line_total_ttc_cents,
      array_agg(tenant_id order by seq) as tenant_id,
      array_agg(supply_type_id order by seq) as supply_type_id,
      array_agg(h_mo_majoration order by seq) as h_mo_majoration,
      array_agg(h_mo_atelier order by seq) as h_mo_atelier,
      array_agg(k_mo_atelier order by seq) as k_mo_atelier,
      array_agg(labor_role_atelier_id order by seq) as labor_role_atelier_id,
      array_agg(h_mo_chantier order by seq) as h_mo_chantier,
      array_agg(k_mo_chantier order by seq) as k_mo_chantier,
      array_agg(labor_role_chantier_id order by seq) as labor_role_chantier_id,
      array_agg(selected_supplier_price_id order by seq) as selected_supplier_price_id,
      array_agg(aid order by seq) as aid,
      array_agg(source_provider order by seq) as source_provider,
      array_agg(source_job_id order by seq) as source_job_id,
      array_agg(source_file_name order by seq) as source_file_name,
      array_agg(source_page order by seq) as source_page,
      array_agg(source_metadata order by seq) as source_metadata,
      array_agg(snapshot_pu_ht_cents order by seq) as snapshot_pu_ht_cents,
      array_agg(snapshot_fo_ht_cents order by seq) as snapshot_fo_ht_cents,
      array_agg(snapshot_mo_ht_cents order by seq) as snapshot_mo_ht_cents,
      array_agg(snapshot_mo_atelier_ht_cents order by seq) as snapshot_mo_atelier_ht_cents,
      array_agg(snapshot_mo_chantier_ht_cents order by seq) as snapshot_mo_chantier_ht_cents,
      array_agg(line_nature order by seq) as line_nature,
      array_agg(product_id order by seq) as product_id,
      array_agg(unit_code order by seq) as unit_code,
      array_agg(pricing_status order by seq) as pricing_status,
      array_agg(h_mo_per_unit order by seq) as h_mo_per_unit,
      array_agg(h_mo_atelier_per_unit order by seq) as h_mo_atelier_per_unit,
      array_agg(h_mo_chantier_per_unit order by seq) as h_mo_chantier_per_unit,
      array_agg(snapshot_gross_ht_cents order by seq) as snapshot_gross_ht_cents,
      array_agg(snapshot_gross_fo_ht_cents order by seq) as snapshot_gross_fo_ht_cents,
      array_agg(fo_provision order by seq) as fo_provision,
      array_agg(fo_price_origin order by seq) as fo_price_origin,
      array_agg(status_reason order by seq) as status_reason,
      array_agg(was_not_priced order by seq) as was_not_priced,
      array_agg(offer_choice order by seq) as offer_choice,
      array_agg(k_fo_manual order by seq) as k_fo_manual,
      array_agg(imposed_pu_ht_cents order by seq) as imposed_pu_ht_cents
    from numbered
    group by 1, 2
  ), packed as materialized (
    select (row_number() over (order by a.batch_id, a.slice) - 1)::integer as part,
      a.block_size as n, row_to_json(fields) as columns
    from blocks a
    cross join lateral (
      select
        a.id,
        case when cardinality(array_remove(a.created_at, a.created_at[1])) = 0 then a.created_at[1:1] else a.created_at end as created_at,
        case when cardinality(array_remove(a.updated_at, a.updated_at[1])) = 0 then a.updated_at[1:1] else a.updated_at end as updated_at,
        case when cardinality(array_remove(a.version_id, a.version_id[1])) = 0 then a.version_id[1:1] else a.version_id end as version_id,
        case when cardinality(array_remove(a.parent_id, a.parent_id[1])) = 0 then a.parent_id[1:1] else a.parent_id end as parent_id,
        case when cardinality(array_remove(a.item_type, a.item_type[1])) = 0 then a.item_type[1:1] else a.item_type end as item_type,
        a.position,
        a.title,
        case when cardinality(array_remove(a.description, a.description[1])) = 0 then a.description[1:1] else a.description end as description,
        case when cardinality(array_remove(a.quantity, a.quantity[1])) = 0 then a.quantity[1:1] else a.quantity end as quantity,
        case when cardinality(array_remove(a.unit_price_ht_cents, a.unit_price_ht_cents[1])) = 0 then a.unit_price_ht_cents[1:1] else a.unit_price_ht_cents end as unit_price_ht_cents,
        case when cardinality(array_remove(a.tax_rate_bp, a.tax_rate_bp[1])) = 0 then a.tax_rate_bp[1:1] else a.tax_rate_bp end as tax_rate_bp,
        case when cardinality(array_remove(a.k_fo, a.k_fo[1])) = 0 then a.k_fo[1:1] else a.k_fo end as k_fo,
        case when cardinality(array_remove(a.h_mo, a.h_mo[1])) = 0 then a.h_mo[1:1] else a.h_mo end as h_mo,
        case when cardinality(array_remove(a.k_mo, a.k_mo[1])) = 0 then a.k_mo[1:1] else a.k_mo end as k_mo,
        case when cardinality(array_remove(a.pu_ht_cents, a.pu_ht_cents[1])) = 0 then a.pu_ht_cents[1:1] else a.pu_ht_cents end as pu_ht_cents,
        case when cardinality(array_remove(a.labor_role_id, a.labor_role_id[1])) = 0 then a.labor_role_id[1:1] else a.labor_role_id end as labor_role_id,
        case when cardinality(array_remove(a.category_id, a.category_id[1])) = 0 then a.category_id[1:1] else a.category_id end as category_id,
        case when cardinality(array_remove(a.line_total_ht_cents, a.line_total_ht_cents[1])) = 0 then a.line_total_ht_cents[1:1] else a.line_total_ht_cents end as line_total_ht_cents,
        case when cardinality(array_remove(a.line_tax_cents, a.line_tax_cents[1])) = 0 then a.line_tax_cents[1:1] else a.line_tax_cents end as line_tax_cents,
        case when cardinality(array_remove(a.line_total_ttc_cents, a.line_total_ttc_cents[1])) = 0 then a.line_total_ttc_cents[1:1] else a.line_total_ttc_cents end as line_total_ttc_cents,
        case when cardinality(array_remove(a.tenant_id, a.tenant_id[1])) = 0 then a.tenant_id[1:1] else a.tenant_id end as tenant_id,
        case when cardinality(array_remove(a.supply_type_id, a.supply_type_id[1])) = 0 then a.supply_type_id[1:1] else a.supply_type_id end as supply_type_id,
        case when cardinality(array_remove(a.h_mo_majoration, a.h_mo_majoration[1])) = 0 then a.h_mo_majoration[1:1] else a.h_mo_majoration end as h_mo_majoration,
        case when cardinality(array_remove(a.h_mo_atelier, a.h_mo_atelier[1])) = 0 then a.h_mo_atelier[1:1] else a.h_mo_atelier end as h_mo_atelier,
        case when cardinality(array_remove(a.k_mo_atelier, a.k_mo_atelier[1])) = 0 then a.k_mo_atelier[1:1] else a.k_mo_atelier end as k_mo_atelier,
        case when cardinality(array_remove(a.labor_role_atelier_id, a.labor_role_atelier_id[1])) = 0 then a.labor_role_atelier_id[1:1] else a.labor_role_atelier_id end as labor_role_atelier_id,
        case when cardinality(array_remove(a.h_mo_chantier, a.h_mo_chantier[1])) = 0 then a.h_mo_chantier[1:1] else a.h_mo_chantier end as h_mo_chantier,
        case when cardinality(array_remove(a.k_mo_chantier, a.k_mo_chantier[1])) = 0 then a.k_mo_chantier[1:1] else a.k_mo_chantier end as k_mo_chantier,
        case when cardinality(array_remove(a.labor_role_chantier_id, a.labor_role_chantier_id[1])) = 0 then a.labor_role_chantier_id[1:1] else a.labor_role_chantier_id end as labor_role_chantier_id,
        case when cardinality(array_remove(a.selected_supplier_price_id, a.selected_supplier_price_id[1])) = 0 then a.selected_supplier_price_id[1:1] else a.selected_supplier_price_id end as selected_supplier_price_id,
        case when cardinality(array_remove(a.aid, a.aid[1])) = 0 then a.aid[1:1] else a.aid end as aid,
        case when cardinality(array_remove(a.source_provider, a.source_provider[1])) = 0 then a.source_provider[1:1] else a.source_provider end as source_provider,
        case when cardinality(array_remove(a.source_job_id, a.source_job_id[1])) = 0 then a.source_job_id[1:1] else a.source_job_id end as source_job_id,
        case when cardinality(array_remove(a.source_file_name, a.source_file_name[1])) = 0 then a.source_file_name[1:1] else a.source_file_name end as source_file_name,
        case when cardinality(array_remove(a.source_page, a.source_page[1])) = 0 then a.source_page[1:1] else a.source_page end as source_page,
        a.source_metadata,
        case when cardinality(array_remove(a.snapshot_pu_ht_cents, a.snapshot_pu_ht_cents[1])) = 0 then a.snapshot_pu_ht_cents[1:1] else a.snapshot_pu_ht_cents end as snapshot_pu_ht_cents,
        case when cardinality(array_remove(a.snapshot_fo_ht_cents, a.snapshot_fo_ht_cents[1])) = 0 then a.snapshot_fo_ht_cents[1:1] else a.snapshot_fo_ht_cents end as snapshot_fo_ht_cents,
        case when cardinality(array_remove(a.snapshot_mo_ht_cents, a.snapshot_mo_ht_cents[1])) = 0 then a.snapshot_mo_ht_cents[1:1] else a.snapshot_mo_ht_cents end as snapshot_mo_ht_cents,
        case when cardinality(array_remove(a.snapshot_mo_atelier_ht_cents, a.snapshot_mo_atelier_ht_cents[1])) = 0 then a.snapshot_mo_atelier_ht_cents[1:1] else a.snapshot_mo_atelier_ht_cents end as snapshot_mo_atelier_ht_cents,
        case when cardinality(array_remove(a.snapshot_mo_chantier_ht_cents, a.snapshot_mo_chantier_ht_cents[1])) = 0 then a.snapshot_mo_chantier_ht_cents[1:1] else a.snapshot_mo_chantier_ht_cents end as snapshot_mo_chantier_ht_cents,
        case when cardinality(array_remove(a.line_nature, a.line_nature[1])) = 0 then a.line_nature[1:1] else a.line_nature end as line_nature,
        case when cardinality(array_remove(a.product_id, a.product_id[1])) = 0 then a.product_id[1:1] else a.product_id end as product_id,
        case when cardinality(array_remove(a.unit_code, a.unit_code[1])) = 0 then a.unit_code[1:1] else a.unit_code end as unit_code,
        case when cardinality(array_remove(a.pricing_status, a.pricing_status[1])) = 0 then a.pricing_status[1:1] else a.pricing_status end as pricing_status,
        case when cardinality(array_remove(a.h_mo_per_unit, a.h_mo_per_unit[1])) = 0 then a.h_mo_per_unit[1:1] else a.h_mo_per_unit end as h_mo_per_unit,
        case when cardinality(array_remove(a.h_mo_atelier_per_unit, a.h_mo_atelier_per_unit[1])) = 0 then a.h_mo_atelier_per_unit[1:1] else a.h_mo_atelier_per_unit end as h_mo_atelier_per_unit,
        case when cardinality(array_remove(a.h_mo_chantier_per_unit, a.h_mo_chantier_per_unit[1])) = 0 then a.h_mo_chantier_per_unit[1:1] else a.h_mo_chantier_per_unit end as h_mo_chantier_per_unit,
        case when cardinality(array_remove(a.snapshot_gross_ht_cents, a.snapshot_gross_ht_cents[1])) = 0 then a.snapshot_gross_ht_cents[1:1] else a.snapshot_gross_ht_cents end as snapshot_gross_ht_cents,
        case when cardinality(array_remove(a.snapshot_gross_fo_ht_cents, a.snapshot_gross_fo_ht_cents[1])) = 0 then a.snapshot_gross_fo_ht_cents[1:1] else a.snapshot_gross_fo_ht_cents end as snapshot_gross_fo_ht_cents,
        case when cardinality(array_remove(a.fo_provision, a.fo_provision[1])) = 0 then a.fo_provision[1:1] else a.fo_provision end as fo_provision,
        case when cardinality(array_remove(a.fo_price_origin, null)) = 0 then a.fo_price_origin[1:1] else a.fo_price_origin end as fo_price_origin,
        case when cardinality(array_remove(a.status_reason, null)) = 0 then a.status_reason[1:1] else a.status_reason end as status_reason,
        case when cardinality(array_remove(a.was_not_priced, a.was_not_priced[1])) = 0 then a.was_not_priced[1:1] else a.was_not_priced end as was_not_priced,
        case when cardinality(array_remove(a.offer_choice, null)) = 0 then a.offer_choice[1:1] else a.offer_choice end as offer_choice,
        case when cardinality(array_remove(a.k_fo_manual, a.k_fo_manual[1])) = 0 then a.k_fo_manual[1:1] else a.k_fo_manual end as k_fo_manual,
        case when cardinality(array_remove(a.imposed_pu_ht_cents, a.imposed_pu_ht_cents[1])) = 0 then a.imposed_pu_ht_cents[1:1] else a.imposed_pu_ht_cents end as imposed_pu_ht_cents
    ) fields
  ), measured as materialized (
    -- Measure after escaping. Reserve 128 bytes per block for the envelope
    -- (part, total, n, columns, punctuation and the surrounding JSON array).
    select b.rows, b.overflow or coalesce((
      select sum(octet_length(p.columns::text) + 128) > 16777216 from packed p
    ), false) as overflow from budget b
  )
  select p.part, m.rows, p.n, p.columns from packed p cross join measured m where not m.overflow
  union all
  select -1, m.rows, 0, null::json from measured m where m.overflow;
$$;

revoke all on function public.read_estimate_version_item_blocks(uuid, uuid) from public, anon;
grant execute on function public.read_estimate_version_item_blocks(uuid, uuid) to authenticated, service_role;

commit;
