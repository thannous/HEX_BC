create function private.invalidate_material_request_line_duplicate_acknowledgement()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  old_material text := old.material;
begin
  -- The earlier line write trigger has checked that a newly retained quote owns this write.
  -- Recording the request's confirmed material on the line keeps the same duplicate identity.
  if old.price_quote_id is null and new.price_quote_id is not null
    and old.imputation = 'project' and pg_catalog.btrim(coalesce(old.material, '')) = '' then
    old_material := new.material;
  end if;

  if (new.product_type, new.dimension, new.material, new.zone, new.imputation)
      is distinct from (old.product_type, old.dimension, old_material, old.zone, old.imputation) then
    new.duplicate_acknowledged := false;
  end if;
  return new;
end;
$$;

revoke all on function private.invalidate_material_request_line_duplicate_acknowledgement() from public, anon, authenticated;

create trigger invalidate_material_request_line_duplicate_acknowledgement
  before update on public.material_request_lines
  for each row when (new.duplicate_acknowledged)
  execute function private.invalidate_material_request_line_duplicate_acknowledgement();
