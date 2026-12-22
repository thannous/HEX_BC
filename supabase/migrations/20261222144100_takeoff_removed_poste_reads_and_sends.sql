-- A poste added by hand and removed (20261209172605): two follow-ups of its removal.
--
-- 1. A plan sent whole. A poste counted as sent as soon as a row of the plan named it, even when the send had left that
--    row out (excluded, or a « skip » rule). private.takeoff_item_contributed_to_send now reads the rows the send wrote:
--    the parts its receipt keeps, each naming its takeoff line. A receipt without that list still protects the poste.
--
-- 2. An analysis launched before the removal and published after it. Its answer, its rows and its marks on the poste
--    removed are left out; the rest of the reading is published as before. The publication keeps the number of answers
--    the reading gave (« answer_count »): it tells whether the whole list was asked.
--    - public.publish_takeoff_item_answers leaves the answer and its rows out, once the reading is checked whole.
--    - public.publish_takeoff_count_marks leaves its proposals out, and a mark no other poste proposes.
--    - public.remove_takeoff_manual_poste waits for the readings of the affaire under way: it holds their jobs for share,
--      with those of the poste's own readings, in the same identifier order. The publication holds its job for update from
--      its first step: whichever comes second sees what the first committed, its counts included.
--    No new kind of lock, no order changed, no row rewritten.
begin;

create or replace function private.takeoff_item_contributed_to_send(p_tenant_id uuid, p_project_id uuid, p_item_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.takeoff_item_send_parts s
      where s.tenant_id = p_tenant_id and s.project_id = p_project_id and s.item_id = p_item_id)
    or exists (select 1 from public.takeoff_item_send_targets s
      where s.tenant_id = p_tenant_id and s.project_id = p_project_id and s.item_id = p_item_id)
    or exists (select 1 from public.takeoff_item_send_pages s
      where s.tenant_id = p_tenant_id and s.project_id = p_project_id and p_item_id = any (s.item_ids))
    or exists (select 1 from public.takeoff_item_answers a
      join public.takeoff_item_answer_observations o on o.answer_id = a.id and o.takeoff_item_id is not null
      join public.takeoff_send_receipts r on r.job_id = a.job_id and r.tenant_id = a.tenant_id and r.command_kind = 'send'
      where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id
        and (pg_catalog.jsonb_typeof(r.write_plan -> 'parts') is distinct from 'array'
          or r.write_plan -> 'parts' @> pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object('takeoff_item_id', o.takeoff_item_id))))
$$;

do $$
declare
  patches constant text[] := array[
    -- The answers: filtered once every check of the reading passed, before anything is written.
    ['public.publish_takeoff_item_answers(uuid,uuid,timestamptz,text,text,jsonb,integer[],jsonb,jsonb,jsonb,jsonb,jsonb)',
      $anchor$  written integer;
$anchor$,
      $new$  written integer;
  asked integer;
  left_out text[];
$new$],
    ['public.publish_takeoff_item_answers(uuid,uuid,timestamptz,text,text,jsonb,integer[],jsonb,jsonb,jsonb,jsonb,jsonb)',
      $anchor$  select * into plan from private.takeoff_item_answer_plans(request.manifest, unit);
$anchor$,
      $new$  select * into plan from private.takeoff_item_answer_plans(request.manifest, unit);

  -- A poste removed from the list since the launch takes no answer, nor a row of the result.
  asked := pg_catalog.jsonb_array_length(p_answers);
  if exists (select 1 from public.takeoff_list_item_removals r
      where r.tenant_id = job.tenant_id and r.project_id = job.project_id) then
    left_out := array(select pg_catalog.lower(o.value ->> 'takeoff_item_id')
      from pg_catalog.jsonb_array_elements(p_answers) a(value)
      cross join lateral pg_catalog.jsonb_array_elements(a.value -> 'observations') o(value)
      where o.value ->> 'takeoff_item_id' is not null
        and private.takeoff_list_item_removed(job.tenant_id, job.project_id, (a.value ->> 'item_id')::uuid));
    p_items := coalesce((select pg_catalog.jsonb_agg(i.value order by i.position)
      from pg_catalog.jsonb_array_elements(p_items) with ordinality i(value, position)
      where pg_catalog.lower(i.value ->> 'id') <> all (left_out)), '[]'::jsonb);
    p_answers := coalesce((select pg_catalog.jsonb_agg(a.value order by a.position)
      from pg_catalog.jsonb_array_elements(p_answers) with ordinality a(value, position)
      where not private.takeoff_list_item_removed(job.tenant_id, job.project_id, (a.value ->> 'item_id')::uuid)), '[]'::jsonb);
  end if;
$new$],
    ['public.publish_takeoff_item_answers(uuid,uuid,timestamptz,text,text,jsonb,integer[],jsonb,jsonb,jsonb,jsonb,jsonb)',
      $anchor$plan.pages, pg_catalog.jsonb_array_length(p_answers),$anchor$,
      $new$plan.pages, asked,$new$],
    ['public.publish_takeoff_item_answers(uuid,uuid,timestamptz,text,text,jsonb,integer[],jsonb,jsonb,jsonb,jsonb,jsonb)',
      $anchor$  return query select new_result, false, written;$anchor$,
      $new$  return query select new_result, false, asked;$new$],
    -- The marks: a generation published with the answers, or later by the same attempt.
    ['public.publish_takeoff_count_marks(uuid,uuid,integer,jsonb,jsonb)',
      $anchor$  -- The job's answers by item: every proposal names one, the mark's page is in its scope, its observation is its own.
$anchor$,
      $new$  -- A poste removed from the list takes no proposal.
  if exists (select 1 from public.takeoff_list_item_removals r
      where r.tenant_id = job.tenant_id and r.project_id = job.project_id) then
    p_marks := coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_set(m.value, '{proposals}', kept.proposals) order by m.position)
      from pg_catalog.jsonb_array_elements(p_marks) with ordinality m(value, position)
      cross join lateral (select pg_catalog.jsonb_agg(p.value order by p.position) as proposals
        from pg_catalog.jsonb_array_elements(m.value -> 'proposals') with ordinality p(value, position)
        where not private.takeoff_list_item_removed(job.tenant_id, job.project_id, (p.value ->> 'item_id')::uuid)) kept
      where kept.proposals is not null), '[]'::jsonb);
  end if;
  -- The job's answers by item: every proposal names one, the mark's page is in its scope, its observation is its own.
$new$],
    -- The removal: the readings under way too.
    ['public.remove_takeoff_manual_poste(uuid,uuid,uuid,integer,uuid,integer,integer)',
      $anchor$    where j.tenant_id = p_tenant_id and j.id in (select a.job_id from public.takeoff_item_answers a
      where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id)
    order by j.id for share) held;$anchor$,
      $new$    where j.tenant_id = p_tenant_id and (j.id in (select a.job_id from public.takeoff_item_answers a
      where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id)
      or j.project_id = p_project_id and j.status = 'processing')
    order by j.id for share) held;$new$]];
  definition text;
begin
  for i in 1 .. pg_catalog.array_length(patches, 1) loop
    definition := pg_catalog.pg_get_functiondef(patches[i][1]::regprocedure);
    if pg_catalog.cardinality(pg_catalog.string_to_array(definition, patches[i][2])) <> 2 then
      raise exception 'Unexpected body of % (patch %)', patches[i][1], i;
    end if;
    execute pg_catalog.replace(definition, patches[i][2], patches[i][3]);
  end loop;
end
$$;

commit;
