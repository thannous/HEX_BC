-- Optional tender details. Keep clients with no tender metadata compatible.
alter table public.estimate_projects
  add column project_type text check (project_type in ('building','house','factory','office','renovation')),
  add column lot_name text check (char_length(btrim(lot_name)) between 1 and 120),
  add column submission_deadline_at timestamptz check (isfinite(submission_deadline_at));

-- Extend only the new-project branch of the canonical transaction. The existing
-- tenant/customer triggers apply on insert, including membership of the contact.
do $migration$
declare
  body text := replace(pg_get_functiondef(
    'public.persist_estimate_creation_atomic(uuid,uuid,uuid,jsonb,jsonb,jsonb,uuid)'::regprocedure
  ), chr(13), '');
  marker text;
  replacement text;
begin
  for marker, replacement in values
    ($part$'client_name',
        'notes'$part$, $part$'client_name',
        'notes', 'project_type', 'lot_name', 'submission_deadline_at', 'customer_id', 'customer_contact_id'$part$),
    ($part$client_name,
      notes,
      is_archived$part$, $part$client_name,
      notes, project_type, lot_name, submission_deadline_at, customer_id, customer_contact_id,
      is_archived$part$),
    ($part$nullif(btrim(p_project_payload->>'notes'), ''),
      false$part$, $part$nullif(btrim(p_project_payload->>'notes'), ''),
      p_project_payload->>'project_type',
      nullif(btrim(p_project_payload->>'lot_name'), ''),
      (p_project_payload->>'submission_deadline_at')::timestamptz,
      (p_project_payload->>'customer_id')::uuid,
      (p_project_payload->>'customer_contact_id')::uuid,
      false$part$)
  loop
    if array_length(string_to_array(body, marker), 1) is distinct from 2 then
      raise exception 'Unexpected canonical project insert for %', marker;
    end if;
    body := replace(body, marker, replacement);
  end loop;
  execute body;
end
$migration$;
