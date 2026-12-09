-- Hand measures on a plan no reading answered: the last page of the confirmed copy, also from the count its confirmation
-- made on its bytes.
--
-- A tracé on the copy the affaire's confirmed preparation names (20261209055226_takeoff_plan_trace_confirmed_copy.sql) is
-- bounded by the copy's last page: the confirmed source's page_count, else the one a launch of the affaire sealed for these
-- bytes (its manifest), else the copy's row's (plan_files.page_count). A PDF confirmed while its row knew no page count,
-- and never launched plan by plan, had none: every page was refused.
--
-- The confirmation counts the pages of the bytes it seals (sealPreparationSources, src/lib/takeoff/preparation-server.ts).
-- It now records that count beside the dossier's, in the confirmed source's sealed_page_count: page_count stays the
-- dossier's, which a launch compares with the file's row (private.enforce_takeoff_job_preparation, unchanged). The last
-- page is now, in this order: page_count, then sealed_page_count (the same check, an integer from 1 to 100,000), then the
-- launches' manifests, then the row's. A source confirmed before this change has no sealed_page_count: its last page is
-- the one it had.
--
-- Objects: private.takeoff_plan_trace_confirmed_copy, replaced from its installed definition with that one change (same
-- signature, result, security definer, empty search_path; no API role may call it). The writer that calls it,
-- public.edit_takeoff_plan_traces, its locks and its rules are unchanged. No table, column, constraint, policy or grant
-- changes; nothing is copied or backfilled; no table lock is taken.
--
-- What the previous application version sees while this is applied and after: the same writer, which accepts more pages
-- on such a copy only once a confirmation recorded its count, which that version never writes.
begin;

set local lock_timeout = '5s';

-- The copy of a plan the affaire's preparation names at this revision (the one the writer holds), confirmed, still its
-- piece's current copy: its copy, its generation and its last page (null when none is known), or no row. No revision, no
-- row.
create or replace function private.takeoff_plan_trace_confirmed_copy(p_tenant_id uuid, p_project_id uuid,
  p_preparation_revision integer, p_plan_logical_id uuid, p_plan_file_id uuid, p_plan_content_sha256 text)
returns table (plan_file_id uuid, plan_generation text, page_count integer)
language sql stable security definer set search_path = '' as $$
  select f.id,
    case when l.source_kind = 'intake_document' then f.metadata ->> 'intake_generation' end,
    coalesce(
      case when private.takeoff_item_answer_is_number(s.value -> 'page_count', 1, 100000, true)
        then (s.value ->> 'page_count')::numeric::integer end,
      -- The count the confirmation made on these bytes (the source's digest is the one named, checked below).
      case when private.takeoff_item_answer_is_number(s.value -> 'sealed_page_count', 1, 100000, true)
        then (s.value ->> 'sealed_page_count')::numeric::integer end,
      (select max((m.value ->> 'page_count')::numeric::integer)
        from public.takeoff_launch_requests r
        cross join lateral pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(r.manifest -> 'plans') = 'array'
          then r.manifest -> 'plans' else '[]'::jsonb end) m(value)
        where r.tenant_id = p_tenant_id and r.project_id = p_project_id
          and pg_catalog.lower(m.value ->> 'plan_file_id') = f.id::text
          and m.value ->> 'content_sha256' = p_plan_content_sha256
          and private.takeoff_item_answer_is_number(m.value -> 'page_count', 1, 100000, true)),
      case when f.page_count between 1 and 100000 then f.page_count end)
  from public.takeoff_preparations p
  cross join lateral pg_catalog.jsonb_array_elements(
    case when pg_catalog.jsonb_typeof(p.confirmed_snapshot #> '{preparation,sources}') = 'array'
      then p.confirmed_snapshot #> '{preparation,sources}' else '[]'::jsonb end) s(value)
  join public.plan_files f on f.id = p_plan_file_id and f.tenant_id = p.tenant_id
  join public.plan_sets ps on ps.id = f.plan_set_id and ps.tenant_id = p.tenant_id and ps.project_id = p.project_id
  join public.takeoff_plan_location_sources l on l.plan_file_id = f.id and l.tenant_id = p.tenant_id
    and l.project_id = p.project_id
  -- Still the current copy of its piece (or an upload), under the same source as recorded.
  cross join lateral private.resolve_takeoff_plan_location_source(p.tenant_id, p.project_id, f.id) r
  where p.tenant_id = p_tenant_id and p.project_id = p_project_id and p.revision = p_preparation_revision
    and p.confirmed_snapshot is not null
    and r.current_copy is true and r.source_kind = l.source_kind and r.source_id = l.source_id
    and s.value ->> 'kind' = 'plan' and s.value -> 'active' = 'true'::jsonb and s.value -> 'confirmed' = 'true'::jsonb
    and pg_catalog.lower(s.value ->> 'document_id') = f.id::text
    and pg_catalog.lower(s.value ->> 'plan_set_id') = f.plan_set_id::text
    and pg_catalog.lower(s.value ->> 'content_hash') = p_plan_content_sha256
    and ((l.source_kind = 'intake_document' and l.source_id = p_plan_logical_id
        and f.metadata ->> 'source' = 'affaire-intake')
      or (l.source_kind = 'plan_file' and l.source_id = f.id and f.id = p_plan_logical_id
        and (f.metadata ->> 'source') is distinct from 'affaire-intake'))
  limit 1
$$;

revoke all on function private.takeoff_plan_trace_confirmed_copy(uuid, uuid, integer, uuid, uuid, text)
  from public, anon, authenticated, service_role;

commit;
