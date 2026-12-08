-- A table of BIM quantities can establish a poste's affaire-wide quantity before any plan reading.
begin;
set local lock_timeout = '5s';

do $$
declare
  definition text := pg_catalog.pg_get_functiondef('private.write_takeoff_item_review(uuid,uuid,jsonb)'::regprocedure);
  declaration constant text := $anchor$  marked uuid;$anchor$;
  work_tables constant text := $anchor$  -- Its work tables are its own, made by this call:$anchor$;
  eligibility constant text := $anchor$      when 'enter_quantity' then l.state not in ('not_found', 'uncertain')$anchor$;
  anchor text;
begin
  foreach anchor in array array[declaration, work_tables, eligibility] loop
    if definition is null or (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, anchor, '')))
      <> pg_catalog.length(anchor) then
      raise exception 'Unexpected takeoff item review writer at BIM survey admission';
    end if;
  end loop;

  definition := pg_catalog.replace(definition, declaration, declaration || $replacement$
  survey_note text := pg_catalog.btrim(p_command #>> '{entry,note}');
  survey_document_id uuid;$replacement$);

  -- The writer has authorized the actor and handled the replay before this lookup. Use the same
  -- lock and write path as other entries. The dossier read is scoped here even for direct RPC calls.
  definition := pg_catalog.replace(definition, work_tables, $replacement$  if gesture = 'enter_quantity' and survey_note ~
    '^Relevé BIM · [0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' then
    if p_command #>> '{entry,category}' is distinct from 'documented_calculation'
      or pg_catalog.jsonb_array_length(p_command -> 'targets') <> 1
      or pg_catalog.jsonb_array_length(p_command -> 'values') <> 1 then
      raise exception 'TAKEOFF_ITEM_REVIEW_INVALID' using errcode = '22023';
    end if;
    select d.id into survey_document_id from public.affaire_intake_documents d
    where d.tenant_id = p_tenant_id and d.project_id = p_project_id
      and d.id = pg_catalog.substr(survey_note, pg_catalog.length('Relevé BIM · ') + 1)::uuid
      and d.upload_status = 'uploaded' and d.mime_type = 'text/csv'
      and d.storage_path is not null and d.deleted_at is null and d.deletion_token is null
    for share;
    if survey_document_id is null then
      raise exception 'TAKEOFF_BIM_SURVEY_PROOF_REQUIRED' using errcode = '22023';
    end if;
  end if;

$replacement$ || work_tables);

  definition := pg_catalog.replace(definition, eligibility, $replacement$      when 'enter_quantity' then (
        l.state not in ('not_found', 'uncertain')
          and not (survey_document_id is not null and scope_plan is null and l.state = 'to_measure')
        or (survey_document_id is not null and coalesce(pg_catalog.btrim(l.expected_unit), '') <> ''
          and pg_catalog.btrim(l.expected_unit) is distinct from pg_catalog.btrim(p_command #>> '{values,0,unit}'))
      )$replacement$);
  execute definition;
end;
$$;

commit;
