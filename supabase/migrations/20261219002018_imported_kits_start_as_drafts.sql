-- A kit created by the MergeOne workbook import starts as a draft, like one created in the library: it goes through
-- validation before it can be placed in an estimate. Kits the import updates keep their state (their composition
-- change already sends a validated kit back to review). Generated ouvrages keep the column default.
-- The function is patched in place to keep its later additions; on replay the replacements are already present.
do $migration$
declare
  definition text := pg_catalog.pg_get_functiondef('public.apply_mergeone_workbook(uuid, jsonb)'::regprocedure);
  anchor text;
  replacement text;
  changed boolean := false;
begin
  for anchor, replacement in values
    ($old$  insert into public.estimate_assemblies (id, tenant_id, name, reference_code, unit, description, created_by)$old$,
     $new$  insert into public.estimate_assemblies (id, tenant_id, name, reference_code, unit, description, created_by, review_state)$new$),
    ($old$  select row.id, p_tenant_id, row.name, row.reference_code, row.unit, row.description, auth.uid()$old$,
     $new$  select row.id, p_tenant_id, row.name, row.reference_code, row.unit, row.description, auth.uid(), 'draft'$new$)
  loop
    if pg_catalog.strpos(definition, replacement) = 0 then
      if pg_catalog.strpos(definition, anchor) = 0 then
        raise exception 'MERGEONE_WORKBOOK_KIT_DRAFT_ANCHOR';
      end if;
      definition := pg_catalog.replace(definition, anchor, replacement);
      changed := true;
    end if;
  end loop;
  if changed then
    execute definition;
  end if;
end;
$migration$;
