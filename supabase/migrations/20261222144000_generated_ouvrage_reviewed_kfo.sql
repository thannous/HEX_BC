-- An ouvrage generated straight into a v3 keeps the supply coefficient its review projected.
--
-- private.generated_ouvrage_insert_line wrote the parent line's K FO without saying whether it was chosen. With a K FO of
-- 1, the line's own trigger then took it for « no choice » and put the company's automatic coefficient in its place: a
-- reviewed cost of 12,50 € came out at 16,58 € instead of 16,25 €. A reuse of the same ouvrage from the library already
-- keeps the reviewed value (public.materialize_estimate_assembly_tree marks an unmarked component as fixed).
--
-- In a v3, the line with a supply cost now carries « k_fo_manual ». Without one (labour only), nothing was projected on a supply:
-- the coefficient stays automatic, as the library leaves a labour component. No existing line is rewritten.
begin;

do $patch$
declare
  definition text := pg_catalog.pg_get_functiondef(
    'private.generated_ouvrage_insert_line(uuid,uuid,jsonb,jsonb)'::regprocedure);
  columns_before constant text := 'tax_rate_bp,k_fo,h_mo,h_mo_majoration';
  values_before constant text := 'item.tax_rate_bp,item.k_fo,item.h_mo,';
begin
  if cardinality(string_to_array(definition, columns_before)) <> 2
    or cardinality(string_to_array(definition, values_before)) <> 2 then
    raise exception 'Unexpected generated ouvrage line writer';
  end if;
  definition := replace(definition, columns_before, 'tax_rate_bp,k_fo,k_fo_manual,h_mo,h_mo_majoration');
  execute replace(definition, values_before,
    'item.tax_rate_bp,item.k_fo,case when v.calc_engine_version=3 and has_supply and data->>''k_fo'' is not null then true end,item.h_mo,');
end
$patch$;

commit;
