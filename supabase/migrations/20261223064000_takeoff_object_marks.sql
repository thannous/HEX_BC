-- « Compter les objets »: what a reading found becomes marks to check on the postes. Nothing is paid here, and nothing is
-- counted before a person's click. Which finds a poste already knows is decided by the server (object-reading/merge.ts),
-- on the marks and the revision read here; the publication refuses when either has moved since, and the server looks again.
-- A mark says what proposed it by its method, 'sheet_object', and by its source_ref, 'reading:<reading>:<kind>'.
-- No existing table, constraint or function changes.
-- Lock order: the affaire, the reading, the book, the affaire's decisions (advisory, as review_takeoff_items), then as an
-- edit of the marks: the jobs, the answers with the state of their marks, the page.
begin;
set local lock_timeout = '5s';

-- The poste a kind's finds go to, on the sheet of a reading: its present answer there, the revision of its marks, and why
-- nothing is proposed on it (null: it can be). A poste that the present list no longer holds is removed, whether a person
-- or an updated DPGF took it out. The last two reasons are a person's decision, which the person may set aside.
create function private.takeoff_object_poste(p_reading public.takeoff_object_readings, p_item uuid)
returns table (answer_id uuid, marks_revision integer, held text) language plpgsql stable security definer set search_path = '' as $$
declare
  answer public.takeoff_item_answers;
  job_status text;
begin
  select a.* into answer from public.takeoff_item_answers a
  where a.tenant_id = p_reading.tenant_id and a.project_id = p_reading.project_id and a.item_id = p_item
    and a.plan_logical_id = p_reading.plan_logical_id and private.takeoff_count_answer_is_current(a);
  select j.status::text into job_status from public.takeoff_jobs j where j.id = answer.job_id;
  answer_id := answer.id;
  marks_revision := private.takeoff_count_marks_revision(answer.id);
  held := case
    when not exists (select 1 from public.takeoff_list_revision_entries e where e.item_id = p_item and e.revision_id = (
      select v.id from public.takeoff_list_revisions v where v.tenant_id = p_reading.tenant_id and v.project_id = p_reading.project_id
      order by v.revision desc limit 1)) then 'poste_removed'
    when (p_reading.page = any (private.takeoff_count_answer_scope(answer))) is not true then 'not_on_sheet'
    when answer.plan_content_sha256 <> p_reading.plan_content_sha256 or not exists (select 1
      from private.resolve_takeoff_plan_location_source(answer.tenant_id, answer.project_id, answer.plan_file_id) f
      where f.current_copy and f.source_id = answer.plan_logical_id) then 'plan_replaced'
    when not exists (select 1 from public.takeoff_list_revision_entries e where e.revision_id = answer.list_revision_id
      and e.item_id = p_item and private.takeoff_count_unit_counts(e.expected_unit)) then 'not_counted'
    when job_status = 'applied' then 'sent'
    when job_status is distinct from 'completed' then 'not_ready'
    when exists (select 1 from public.takeoff_item_entries e where e.tenant_id = answer.tenant_id and e.project_id = answer.project_id
        and e.item_id = p_item and e.included and coalesce(e.plan_logical_id, answer.plan_logical_id) = answer.plan_logical_id)
      or exists (select 1 from public.takeoff_item_answer_decisions d where d.answer_id = answer.id
        and private.takeoff_item_decision_effective(d.kind, exists (select 1 from public.takeoff_item_answer_observations o
          join public.takeoff_items i on i.id = o.takeoff_item_id
          where o.answer_id = answer.id and o.role = 'contribution' and not i.is_verified), d.marks_revision,
          takeoff_object_poste.marks_revision) <> 'none') then 'decided'
    when exists (select 1 from public.takeoff_count_answer_pages p where p.answer_id = answer.id and p.page = p_reading.page
      and p.verified_revision >= p.changed_revision) then 'verified'
  end;
  return next;
end;
$$;

-- The marks that a reading proposed and that nobody decided yet, on another poste than the one their kind now goes to:
-- they follow the kind, each as the find it was. They leave only a poste that could still take them: on one that is
-- decided, verified or sent since, nothing moves.
create function private.takeoff_object_marks_elsewhere(p_reading public.takeoff_object_readings, p_page_id uuid, p_kinds text[], p_item uuid)
returns table (mark_id uuid, answer_id uuid, state text, find jsonb) language sql stable security definer set search_path = '' as $$
  with undecided as (
    select distinct on (t.mark_id, t.answer_id) t.mark_id, t.answer_id, t.state, a.item_id, m.x, m.y, q.confidence,
      pg_catalog.string_to_array(q.source_key, ':') as named, split_part(q.source_ref, ':', 3) as kind
    from public.takeoff_count_mark_attributions t
    join public.takeoff_count_marks m on m.id = t.mark_id
    join public.takeoff_item_answers a on a.id = t.answer_id
    join public.takeoff_count_mark_proposals q on q.mark_id = t.mark_id and q.answer_id = t.answer_id and q.method = 'sheet_object'
    where m.page_id = p_page_id and t.state in ('proposed', 'to_attribute') and a.item_id <> p_item
      and split_part(q.source_ref, ':', 3) = any (p_kinds)
  )
  select u.mark_id, u.answer_id, u.state, pg_catalog.jsonb_build_object('mark', u.mark_id, 'from', u.answer_id, 'reading', u.named[2], 'tile', u.named[3]::integer,
    'rank', u.named[4]::integer, 'kind', u.kind, 'x', u.x, 'y', u.y, 'question', u.state = 'to_attribute', 'confidence', u.confidence)
  from (select distinct item_id from undecided) i
  cross join lateral private.takeoff_object_poste(p_reading, i.item_id) p
  join undecided u on u.item_id = i.item_id and u.answer_id = p.answer_id
  where p.held is null
$$;

-- Where the finds of a reading stand, one row for each poste its kinds go to in the affaire's present book (item_id null:
-- the kinds without a poste; a kind in no row is no longer counted). `marks`: those that stand for an object the poste
-- already has or that a person took away, each at every place it was seen; `kind`: for the finds of that kind only.
-- `elsewhere`: the finds that would leave another poste for this one, and `elsewhere_seal`, what tells that they are still
-- the same, at the same place (null: none). `to_check`: the marks that wait for a person on it, on
-- this sheet, whatever proposed them.
create function public.read_takeoff_object_postes(p_reading uuid)
returns table (item_id uuid, kinds text[], label text, answer_id uuid, marks_revision integer, held text, to_check bigint, elsewhere jsonb, elsewhere_seal text, marks jsonb)
language sql stable security definer set search_path = '' as $$
  with reading as (
    select r, g.id as page_id from public.takeoff_object_readings r
    left join public.takeoff_count_pages g on g.tenant_id = r.tenant_id and g.project_id = r.project_id
      and g.plan_logical_id = r.plan_logical_id and g.plan_content_sha256 = r.plan_content_sha256 and g.page = r.page
    where r.id = p_reading
  ), linked as (
    select (k.value ->> 'itemId')::uuid as item_id, pg_catalog.array_agg(k.value ->> 'key') as kinds
    from reading join public.takeoff_object_books b on b.project_id = (reading.r).project_id
    cross join lateral pg_catalog.jsonb_array_elements(b.kinds) k
    where k.value @> '{"enabled":true}'
      and (reading.r).book -> 'kinds' @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('key', k.value -> 'key', 'enabled', true))
    group by 1
  )
  select l.item_id, l.kinds,
    (select e.label from public.takeoff_list_revision_entries e join public.takeoff_list_revisions v on v.id = e.revision_id
      where e.item_id = l.item_id and e.project_id = (reading.r).project_id order by v.revision desc limit 1),
    p.answer_id, p.marks_revision, p.held,
    (select count(*) from public.takeoff_count_mark_attributions t where t.answer_id = p.answer_id and t.page_id = reading.page_id
      and t.state in ('proposed', 'to_attribute')),
    coalesce(leaving.finds, '[]'), private.takeoff_sha256(leaving.finds),
    coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('mark', m.id, 'kind', known.kind, 'places', (
        select pg_catalog.jsonb_agg(distinct pg_catalog.jsonb_build_object('x', place.x, 'y', place.y))
        from (select m.x, m.y union all select q.x, q.y from public.takeoff_count_mark_proposals q where q.mark_id = m.id) place)))
      from public.takeoff_count_marks m
      cross join lateral (
        -- On the poste, in any state, a mark given to another poste by hand included; or proposed there and still to be
        -- examined (a later reading of the plan); or refused on an earlier reading of the plan. Not as a duplicate then:
        -- the mark kept beside it stayed on that reading, and a find of the same object would be lost with it.
        select null::text as kind, 1 as rank
        where exists (select 1 from public.takeoff_count_mark_attributions t join public.takeoff_item_answers a on a.id = t.answer_id
            where t.mark_id = m.id and a.item_id = l.item_id
              and case when t.answer_id = p.answer_id then t.reason_code is distinct from 'reattributed' or exists (select 1
                  from public.takeoff_count_mark_attributions o where o.mark_id = m.id and o.answer_id <> t.answer_id)
                else t.reason_code in ('not_this_item', 'legend_or_detail', 'not_installed', 'outside_scope', 'other') end)
          or exists (select 1 from public.takeoff_count_mark_proposals q where q.mark_id = m.id and q.answer_id = p.answer_id
            and not exists (select 1 from public.takeoff_count_mark_attributions t where t.mark_id = m.id and t.answer_id = p.answer_id))
        union all
        -- Decided on the poste this kind went to before: counted there, or not an object to count, whichever reading of
        -- the plan it was refused on.
        select split_part(q.source_ref, ':', 3), 2 from public.takeoff_count_mark_proposals q
        where q.mark_id = m.id and q.method = 'sheet_object' and split_part(q.source_ref, ':', 3) = any (l.kinds)
          and exists (select 1 from public.takeoff_count_mark_attributions t join public.takeoff_item_answers a on a.id = t.answer_id
            where t.mark_id = m.id and a.item_id <> l.item_id and (t.state = 'retained' or t.reason_code not in ('not_this_item', 'reattributed'))
              and (t.reason_code in ('legend_or_detail', 'not_installed', 'outside_scope', 'other') or private.takeoff_count_answer_is_current(a)))
        order by rank limit 1
      ) known
      where m.page_id = reading.page_id and l.item_id is not null
    ), '[]')
  from linked l cross join reading
  left join lateral private.takeoff_object_poste(reading.r, l.item_id) p on l.item_id is not null
  cross join lateral (select pg_catalog.jsonb_agg(e.find order by e.mark_id) as finds
    from private.takeoff_object_marks_elsewhere(reading.r, reading.page_id, l.kinds, l.item_id) e) leaving
$$;

-- Proposes finds of an ended reading on postes. p_answers: [{ answer_id, revision, elsewhere, again, marks: [{ reading, kind,
-- tile, rank, x, y, question, confidence }] }], `revision` being that of the marks the finds were compared with, `elsewhere` the
-- seal of those to leave another poste, `again` the person's « proposer quand même » on a poste they decided or verified,
-- and `reading` the earlier one a find comes from, when it is not this one. All or nothing: anything that moved since is refused,
-- and compared anew.
create function public.publish_takeoff_object_marks(p_reading uuid, p_actor uuid, p_answers jsonb, p_geometry jsonb default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  reading public.takeoff_object_readings := private.lock_takeoff_object_reading(p_reading);
  this_command uuid := pg_catalog.gen_random_uuid();
  book jsonb;
  evidence uuid;
  named uuid[];
  entry record;
  answer public.takeoff_item_answers;
  poste record;
  fed text[];
  taken record;
  added integer;
begin
  select b.kinds into book from public.takeoff_object_books b where b.project_id = reading.project_id for share;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-item-review:' || reading.project_id::text, 0));
  -- The answers named, and those of the sheet that a reading ever proposed on: their marks may leave them.
  select g.id into evidence from public.takeoff_count_pages g where g.tenant_id = reading.tenant_id and g.project_id = reading.project_id
    and g.plan_logical_id = reading.plan_logical_id and g.plan_content_sha256 = reading.plan_content_sha256 and g.page = reading.page;
  named := array(select (e.value ->> 'answer_id')::uuid from pg_catalog.jsonb_array_elements(p_answers) e
    union select q.answer_id from public.takeoff_count_marks m join public.takeoff_count_mark_proposals q on q.mark_id = m.id
      where m.page_id = evidence and q.method = 'sheet_object');
  perform 1 from (select j.id from public.takeoff_jobs j where j.id in (select a.job_id from public.takeoff_item_answers a
    where a.id = any (named) and a.project_id = reading.project_id) order by j.id for share) held;
  perform 1 from (select a.id from public.takeoff_item_answers a where a.id = any (named) and a.project_id = reading.project_id
    order by a.id for key share) held;
  for answer in select a.* from public.takeoff_item_answers a where a.id = any (named) and a.project_id = reading.project_id order by a.id loop
    insert into public.takeoff_count_answer_states (answer_id, tenant_id, project_id, revision, member_edited)
    values (answer.id, answer.tenant_id, answer.project_id, 0, false) on conflict (answer_id) do nothing;
    perform 1 from public.takeoff_count_answer_states s where s.answer_id = answer.id for update;
  end loop;

  if private.takeoff_item_actor_writer(reading.tenant_id, reading.project_id, p_actor) is not true then
    raise exception 'TAKEOFF_OBJECTS_FORBIDDEN' using errcode = '42501';
  end if;
  if public.takeoff_object_reading_is_active(reading.tenant_id) is not true then
    raise exception 'TAKEOFF_OBJECTS_DISABLED' using errcode = '55000';
  end if;
  if reading.state = 'reading' then
    raise exception 'TAKEOFF_OBJECTS_RUNNING' using errcode = '55000';
  end if;

  for entry in select e.answer_id, e.revision, e.elsewhere, coalesce(e.again, false) as again, coalesce(e.marks, '[]') as marks
    from pg_catalog.jsonb_to_recordset(p_answers) as e(answer_id uuid, revision integer, elsewhere text, again boolean, marks jsonb) order by e.answer_id
  loop
    select a.* into answer from public.takeoff_item_answers a where a.id = entry.answer_id and a.project_id = reading.project_id;
    select p.* into poste from private.takeoff_object_poste(reading, answer.item_id) p;
    if poste.answer_id is distinct from entry.answer_id or poste.marks_revision is distinct from entry.revision
      or not (poste.held is null or entry.again and poste.held in ('decided', 'verified')) then
      raise exception 'TAKEOFF_OBJECTS_MARKS_CHANGED' using errcode = '40001';
    end if;
    -- The kinds that go to this poste now, among those that were read.
    fed := array(select k.value ->> 'key' from pg_catalog.jsonb_array_elements(book) k
      where k.value @> '{"enabled":true}' and (k.value ->> 'itemId')::uuid = answer.item_id
        and reading.book -> 'kinds' @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('key', k.value -> 'key', 'enabled', true)));
    if exists (select 1 from pg_catalog.jsonb_array_elements(entry.marks) m where (m.value ->> 'kind' = any (fed)) is not true) then
      raise exception 'TAKEOFF_OBJECTS_BOOK_CHANGED' using errcode = '40001';
    end if;

    -- The kind went to another poste before: what nobody decided there leaves it, and is among the finds given here. One
    -- that a person moved since would arrive where it no longer is.
    if (select private.takeoff_sha256(pg_catalog.jsonb_agg(e.find order by e.mark_id))
        from private.takeoff_object_marks_elsewhere(reading, evidence, fed, answer.item_id) e) is distinct from entry.elsewhere then
      raise exception 'TAKEOFF_OBJECTS_MARKS_CHANGED' using errcode = '40001';
    end if;
    for taken in select e.* from private.takeoff_object_marks_elsewhere(reading, evidence, fed, answer.item_id) e order by e.answer_id, e.mark_id loop
      update public.takeoff_count_mark_attributions t set state = 'removed', prior_state = taken.state, reason_code = 'reattributed',
        decided_by = p_actor, decided_at = pg_catalog.clock_timestamp()
      where t.mark_id = taken.mark_id and t.answer_id = taken.answer_id;
      perform private.takeoff_count_mark_event(this_command, reading.tenant_id, reading.project_id, taken.answer_id,
        private.takeoff_count_marks_revision(taken.answer_id) + 1, 'reattribute_out', taken.mark_id, reading.page,
        pg_catalog.jsonb_build_object('state', taken.state),
        pg_catalog.jsonb_build_object('state', 'removed', 'to_answer_id', answer.id), 'reattributed', null, p_actor);
    end loop;

    evidence := coalesce(evidence, private.takeoff_count_page_for(answer, reading.page, p_geometry));
    with given as materialized (
      select pg_catalog.gen_random_uuid() as mark_id, m.*, case when m.question then 'to_attribute' else 'proposed' end as state,
        coalesce(m.reading, reading.id) as found_by, pg_catalog.concat_ws(':', 'objets', coalesce(m.reading, reading.id), m.tile, m.rank) as source_key
      from pg_catalog.jsonb_to_recordset(entry.marks)
        as m(reading uuid, kind text, tile integer, rank integer, x numeric, y numeric, question boolean, confidence numeric)
    ), placed as (
      insert into public.takeoff_count_marks (id, tenant_id, project_id, page_id, origin, x, y, position_revision, created_job_id)
      select g.mark_id, reading.tenant_id, reading.project_id, evidence, 'machine', g.x, g.y, 1, answer.job_id from given g
    ), attributed as (
      insert into public.takeoff_count_mark_attributions (mark_id, answer_id, tenant_id, project_id, page_id, state)
      select g.mark_id, answer.id, reading.tenant_id, reading.project_id, evidence, g.state from given g
    )
    insert into public.takeoff_count_mark_proposals (tenant_id, project_id, mark_id, page_id, answer_id, job_id, generation,
      source_key, method, method_version, proposed_state, x, y, source_ref, subtype, confidence)
    select reading.tenant_id, reading.project_id, g.mark_id, evidence, answer.id, answer.job_id,
      -- A find that comes back to a poste its kind had left.
      1 + coalesce((select max(q.generation) from public.takeoff_count_mark_proposals q where q.answer_id = answer.id and q.source_key = g.source_key), 0),
      g.source_key, 'sheet_object', 'objets-v1', g.state, g.x, g.y, pg_catalog.concat_ws(':', 'reading', g.found_by, g.kind),
      (select k.value ->> 'label' from pg_catalog.jsonb_array_elements(book) k where k.value ->> 'key' = g.kind), g.confidence
    from given g;
    get diagnostics added = row_count;
    if added > 0 then
      perform private.takeoff_count_mark_event(this_command, reading.tenant_id, reading.project_id, answer.id, entry.revision + 1,
        'proposed', null, reading.page, null, pg_catalog.jsonb_build_object('proposed', added, 'object_reading', reading.id), null, null, p_actor);
    end if;
  end loop;

  if exists (select 1 from public.takeoff_count_mark_attributions t where t.answer_id = any (named) group by t.answer_id having count(*) > 20000) then
    raise exception 'TAKEOFF_MARKS_LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  -- Each answer that changed: one revision more, its page changed, its journal's head.
  insert into public.takeoff_count_answer_pages (answer_id, page, tenant_id, project_id, changed_revision)
  select distinct e.answer_id, e.page, e.tenant_id, e.project_id, e.revision from public.takeoff_count_mark_events e where e.command_id = this_command
  on conflict (answer_id, page) do update set changed_revision = excluded.changed_revision;
  insert into public.takeoff_count_mark_commands (id, tenant_id, project_id, kind, intent_key, actor_id, content_sha256, revisions, result)
  select this_command, reading.tenant_id, reading.project_id, 'edit', this_command, p_actor, private.takeoff_sha256(p_answers),
    pg_catalog.jsonb_object_agg(s.answer_id, pg_catalog.jsonb_build_object('expected', s.revision, 'new', s.revision + 1)),
    pg_catalog.jsonb_build_object('object_reading', reading.id)
  from public.takeoff_count_answer_states s
  where s.answer_id in (select e.answer_id from public.takeoff_count_mark_events e where e.command_id = this_command)
  having count(*) > 0;
  update public.takeoff_count_answer_states s set revision = s.revision + 1, updated_at = pg_catalog.clock_timestamp(),
    last_event_id = (select e.id from public.takeoff_count_mark_events e where e.command_id = this_command and e.answer_id = s.answer_id
      order by e.ordinal desc limit 1)
  where s.answer_id in (select e.answer_id from public.takeoff_count_mark_events e where e.command_id = this_command);
end;
$$;

revoke all on function private.takeoff_object_poste(public.takeoff_object_readings, uuid),
  private.takeoff_object_marks_elsewhere(public.takeoff_object_readings, uuid, text[], uuid) from public, anon, authenticated, service_role;
revoke all on function public.read_takeoff_object_postes(uuid), public.publish_takeoff_object_marks(uuid, uuid, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.read_takeoff_object_postes(uuid), public.publish_takeoff_object_marks(uuid, uuid, jsonb, jsonb) to service_role;
commit;
