-- A template line may carry its « reference »: the code of its kit (an ouvrage's code) or, without one, of its article
-- in the company's costing bible. Free text, never a link to the catalogue: the bible may not be imported yet. The key
-- is optional, so every definition published or saved before it (contract 1) still validates unchanged; when present it
-- is a string of 1 to 64 characters with no whitespace (space, tab, new line...) at either end. The personal templates' trigger and the company template's draft and
-- publication all validate their lines through this function.
create or replace function private.takeoff_item_definition_valid(p_line jsonb, p_with_id boolean)
returns boolean language sql immutable set search_path = '' as $$
  select jsonb_typeof(p_line) = 'object'
    and (p_line - array['id', 'label', 'expectedUnit', 'measurementBasis', 'qualifiers', 'synonyms', 'reference'])
      = '{}'::jsonb
    and (not p_with_id or coalesce(p_line ->> 'id', '') ~ '^[a-z0-9][a-z0-9-]{0,63}$')
    and (p_with_id or not (p_line ? 'id'))
    and jsonb_typeof(p_line -> 'label') = 'string' and pg_catalog.char_length(p_line ->> 'label') between 1 and 300
    and p_line ->> 'label' = pg_catalog.btrim(p_line ->> 'label')
    and coalesce(jsonb_typeof(p_line -> 'expectedUnit'), 'null') in ('null', 'string')
    and (jsonb_typeof(p_line -> 'expectedUnit') is distinct from 'string'
      or pg_catalog.char_length(p_line ->> 'expectedUnit') between 1 and 16)
    and coalesce(jsonb_typeof(p_line -> 'measurementBasis'), 'null') in ('null', 'string')
    and (jsonb_typeof(p_line -> 'measurementBasis') is distinct from 'string'
      or pg_catalog.char_length(p_line ->> 'measurementBasis') between 1 and 300)
    and coalesce(jsonb_typeof(p_line -> 'qualifiers'), 'object') = 'object'
    and (coalesce(p_line -> 'qualifiers', '{}'::jsonb) - array['network', 'material', 'diameter', 'convention', 'scope'])
      = '{}'::jsonb
    and not exists (select 1 from jsonb_each(coalesce(p_line -> 'qualifiers', '{}'::jsonb)) q
      where jsonb_typeof(q.value) <> 'string' or pg_catalog.char_length(q.value #>> '{}') not between 1 and 120)
    and coalesce(jsonb_typeof(p_line -> 'synonyms'), 'array') = 'array'
    and jsonb_array_length(coalesce(p_line -> 'synonyms', '[]'::jsonb)) <= 20
    and not exists (select 1 from jsonb_array_elements(coalesce(p_line -> 'synonyms', '[]'::jsonb)) s
      where jsonb_typeof(s.value) <> 'string' or pg_catalog.char_length(s.value #>> '{}') not between 1 and 120)
    and (not (p_line ? 'reference') or (jsonb_typeof(p_line -> 'reference') = 'string'
      and pg_catalog.char_length(p_line ->> 'reference') between 1 and 64
      and p_line ->> 'reference' !~ '(^[[:space:]]|[[:space:]]$)'))
$$;
revoke all on function private.takeoff_item_definition_valid(jsonb, boolean) from public, anon, authenticated, service_role;
