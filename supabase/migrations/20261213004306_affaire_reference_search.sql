-- Match the same project reference in the list and its counters. Keep the
-- existing invoker, tenant/owner checks, favorites, pagination and grants.
do $migration$
declare
  page_body text := replace(pg_get_functiondef(
    'public.list_affaires_page(uuid,uuid,integer,text,public.estimate_status[],timestamptz,text,integer,uuid,text,text,boolean)'::regprocedure
  ), chr(13), '');
  counters_body text := replace(pg_get_functiondef(
    'public.get_affaires_counters(uuid,uuid,text,public.estimate_status[],boolean)'::regprocedure
  ), chr(13), '');
  page_match text := $part$or p.name ilike '%' || v_search || '%'$part$;
  counter_columns text := $part$project.name,
      project.client_name,$part$;
  counter_match text := $part$or sp.name ilike '%' || v_search || '%'$part$;
begin
  if array_length(string_to_array(page_body, page_match), 1) is distinct from 2
    or array_length(string_to_array(counters_body, counter_columns), 1) is distinct from 2
    or array_length(string_to_array(counters_body, counter_match), 1) is distinct from 2 then
    raise exception 'Unexpected affaire search definition';
  end if;

  execute replace(page_body, page_match, page_match || $part$
        or coalesce(p.reference, '') ilike '%' || v_search || '%'$part$);
  counters_body := replace(counters_body, counter_columns, $part$project.name,
      project.reference,
      project.client_name,$part$);
  execute replace(counters_body, counter_match, counter_match || $part$
            or coalesce(sp.reference, '') ilike '%' || v_search || '%'$part$);
end
$migration$;
