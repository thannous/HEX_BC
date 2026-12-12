-- A lot edit and its remapped sources share the brief's revision and RLS.
-- Older clients omit lots. Clearing a list requires an explicit empty array.
create or replace function public.save_affaire_brief_edit(
  p_project_id uuid, p_brief_id uuid, p_expected_updated_at timestamptz,
  p_changes jsonb, p_sources jsonb
) returns boolean
language plpgsql security invoker set search_path = '' as $$
begin
  if p_changes ? 'lots' then
    if jsonb_typeof(p_changes->'lots') is distinct from 'array' then
      raise exception 'Liste de lots invalide.' using errcode = '22023';
    end if;
    if jsonb_array_length(p_changes->'lots') > 20 or exists (
      select 1 from jsonb_array_elements(p_changes->'lots') as item(value)
      where jsonb_typeof(item.value) <> 'string'
        or (item.value #>> '{}') !~ '[^[:space:]]'
        or char_length(item.value #>> '{}') > 160
    ) then
      raise exception 'Liste de lots invalide.' using errcode = '22023';
    end if;
  end if;

  update public.affaire_briefs set
    summary = p_changes->>'summary', scope = p_changes->'scope',
    lots = coalesce(p_changes->'lots', lots),
    vigilance_points = p_changes->'vigilance_points', assumptions = p_changes->'assumptions',
    missing_elements = p_changes->'missing_elements', generation_metadata = p_changes->'generation_metadata',
    status = 'a_confirmer', confirmed_at = null, confirmed_by = null, updated_by = auth.uid()
  where id = p_brief_id and project_id = p_project_id and updated_at = p_expected_updated_at;
  if not found then return false; end if;

  delete from public.affaire_brief_source_links where brief_id = p_brief_id;
  insert into public.affaire_brief_source_links
    (brief_id,source_document_id,created_by,block_key,entry_index,source_file_name,rationale)
    select p_brief_id,s."sourceDocumentId",auth.uid(),s."blockKey",s."entryIndex",s."sourceFileName",s.rationale
    from jsonb_to_recordset(p_sources) s("sourceDocumentId" uuid,"blockKey" text,"entryIndex" integer,"sourceFileName" text,rationale text);
  return true;
end;
$$;
