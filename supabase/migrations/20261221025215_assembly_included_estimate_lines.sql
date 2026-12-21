-- Carry full inclusion across the shared editor/takeoff insertion path.
-- Set the status before the V3 writer computes amounts. Existing quotes stay frozen.
do $migration$
declare
  definition text := pg_get_functiondef(
    'public.materialize_estimate_assembly_tree(uuid,uuid,uuid,integer,numeric,integer,jsonb)'::regprocedure
  );
  columns_marker constant text := 'h_mo_per_unit, product_id,
        selected_supplier_price_id';
  values_marker constant text := 'hours_per_unit,
        assembly_item.product_id,
        chosen_tariff';
begin
  -- Require each marker to be unique and to end its list, including on a replay.
  if cardinality(string_to_array(definition, columns_marker)) <> 2
    or position(columns_marker || E'\n      )' in definition) = 0
    or position(values_marker || E'\n      )' in definition) = 0
    or cardinality(string_to_array(definition, values_marker)) <> 2 then
    raise exception 'Unexpected assembly materializer for included lines';
  end if;
  definition := replace(definition, columns_marker, columns_marker || ', pricing_status');
  execute replace(definition, values_marker, values_marker || $status$,
        case
          -- A zero price alone is not an inclusion. Protect payable labour, including
          -- a positive unit time rounded down to zero on a fractional quantity.
          when target_version.calc_engine_version = 3
            and assembly_item.cost_type <> 'labor'
            and assembly_item.product_id is null
            and assembly_item.unit_cost_ht_cents = 0
            and assembly_item.h_mo = 0 and hours_per_unit = 0
            and assembly_item.source_metadata @> '{"supply_reason":"included","labor_reason":"included"}'::jsonb
            and not (assembly_item.source_metadata @> '{"article_to_choose":true}'::jsonb)
          then 'included'::public.estimate_line_pricing_status
          else 'priced'::public.estimate_line_pricing_status
        end$status$);
end;
$migration$;
