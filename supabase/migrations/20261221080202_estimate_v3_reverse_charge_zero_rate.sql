-- Zero is a valid stored line rate under reverse charge. Keep the tenant
-- allowlist for every other rate and preserve the existing signature and ACL.
do $migration$
declare
  target regprocedure := 'public.freeze_estimate_v3_snapshot(uuid,uuid,timestamptz,bigint,uuid,text,jsonb,jsonb,jsonb)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  original text := '      and not (item.tax_rate_bp = any(allowed_tax_rates))';
  adjusted text := original || chr(10) ||
    '      and (target_version.contractor_role is distinct from ''subcontractor'' or item.tax_rate_bp <> 0)';
begin
  if array_length(string_to_array(definition, original), 1) <> 2
     or strpos(definition, 'ESTIMATE_V3_TAX_RATE_NOT_ALLOWED') = 0 then
    raise exception 'Unexpected VAT guard in freeze_estimate_v3_snapshot';
  end if;
  if strpos(definition, adjusted) = 0 then
    execute replace(definition, original, adjusted);
  end if;
end;
$migration$;
