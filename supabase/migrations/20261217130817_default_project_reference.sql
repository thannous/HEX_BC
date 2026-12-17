-- Reuse the number already allocated on INSERT. Never consume a second counter,
-- touch existing projects or change a frozen offer. Preserve both security contexts.
do $migration$
declare
  number_body text := pg_get_functiondef('private.assign_estimate_project_reference()'::regprocedure);
  code_body text := pg_get_functiondef('private.assign_document_code()'::regprocedure);
  quote_body text := pg_get_functiondef('private.name_estimate_document()'::regprocedure);
  order_body text := pg_get_functiondef('public.validate_purchase_order_internally(uuid,bigint)'::regprocedure);
  quote_fallback text := $part$coalesce(nullif(btrim(captured->>'reference'),''),captured->>'name')$part$;
  order_fallback text := $part$coalesce(nullif(btrim(reference),''),name)$part$;
  assign_number text := $part$new.estimate_reference:=private.next_document_reference(new.tenant_id,'DEV');$part$;
  read_reference text := $part$reference_code:=nullif(btrim(new.reference),'');$part$;
begin
  if array_length(string_to_array(quote_body,quote_fallback),1) is distinct from 2
    or array_length(string_to_array(order_body,order_fallback),1) is distinct from 2
    or array_length(string_to_array(number_body,assign_number),1) is distinct from 2
    or array_length(string_to_array(code_body,read_reference),1) is distinct from 2 then
    raise exception 'Unexpected project numbering definition';
  end if;
  execute replace(number_body,assign_number,assign_number || $part$
    if new.reference is null or new.reference ~ '^[[:space:]]*$' then
      new.reference:=new.estimate_reference;
    end if;$part$);

  -- The short code stays based on the project name unless a custom reference was given.
  execute replace(code_body,read_reference,read_reference || $part$
    if reference_code = new.estimate_reference and reference_code ~ '^[A-Z0-9]{1,5}-DEV-' then
      reference_code:=null;
    end if;$part$);
  -- Without a short code, do not repeat or truncate the DEV number in filenames.
  -- For the quote, only the name captured when reserving the document may be used.
  execute replace(quote_body,quote_fallback,
    $part$coalesce(nullif(nullif(btrim(captured->>'reference'),''),base),captured->>'name')$part$);
  execute replace(order_body,order_fallback,
    $part$coalesce(nullif(nullif(btrim(reference),''),case when estimate_reference ~ '^[A-Z0-9]{1,5}-DEV-' then estimate_reference end),name)$part$);
end
$migration$;
