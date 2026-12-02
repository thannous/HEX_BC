-- Approved plan proposals use the same immutable revision and writer as other item list sources.
alter table public.takeoff_list_items
  drop constraint takeoff_list_items_origin_kind_check,
  add constraint takeoff_list_items_origin_kind_check check (origin_kind in ('dpgf', 'template', 'manual', 'dossier'));
alter table public.takeoff_list_revision_entries
  drop constraint takeoff_list_revision_entries_origin_kind_check,
  add constraint takeoff_list_revision_entries_origin_kind_check check (origin_kind in ('dpgf', 'template', 'manual', 'dossier'));

do $$
declare
  definition text := pg_catalog.pg_get_functiondef(
    'public.record_takeoff_list_revision(uuid,uuid,uuid,integer,uuid,text,text,jsonb,jsonb,jsonb)'::regprocedure);
  previous constant text := $list$not in ('dpgf', 'template', 'manual')$list$;
begin
  if definition is null or pg_catalog.strpos(definition, previous) = 0 then
    raise exception 'Unexpected item list origin validation';
  end if;
  execute pg_catalog.replace(definition, previous, $list$not in ('dpgf', 'template', 'manual', 'dossier')$list$);
end
$$;
