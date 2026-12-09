-- Removing a poste added by hand by mistake (« Supprimer ce poste »).
--
-- A poste added by hand (« Ajouter un poste », « Nouveau poste ») could not leave the affaire's list. Now a member who
-- writes the list may remove it, in one command, when nothing was established on it yet:
--   - only a poste whose identity and latest entry are manual, that no finding of a reading proposed (« Ouvrages
--     repérés », public.takeoff_find_decisions) and to which no other source was accepted: a template's, a DPGF's, a
--     dossier's or a reading's line an operator recognised as this poste (takeoff_list_item_sources, « continuity »)
--     makes it that source's poste. A poste from the DPGF, a template, the dossier or a reading is never removed;
--   - never once sent to an estimate, by its own contribution: a part, a target or a page of a send by item that names
--     it, or a row of its own in a plan sent whole (today's send). Another poste of the same plan sent does not count:
--     the send attaches the whole plan to the draft (status « applied »), not every poste it read;
--   - never with a quantity retained: an accepted decision on a current reading, an entered quantity (any scope), or an
--     active vertical part. The member withdraws it first (« Retirez d'abord la quantité retenue »).
-- Its live tracés and its marks (proposed, to attribute or retained, on its current readings) are removed with it: the
-- member confirmed their counts, which the command compares under its locks (TAKEOFF_POSTE_REMOVAL_CHANGED otherwise).
-- What lies on a plan already sent (read only: its marks' and tracés' writers refuse every gesture there) stays as that
-- plan's history and is not counted.
--
-- A poste removed takes no gesture any more (its readings stay as history): the marks' writer, the identical-symbols
-- search and the tracés' writer refuse it under their own locks (TAKEOFF_MARKS_ITEM_REMOVED, TAKEOFF_SYMBOL_SCOPE_CHANGED,
-- TAKEOFF_TRACES_ITEM_REMOVED), so that no mark is restored or added, and no tracé laid, on a poste no longer listed. A
-- writer that committed first changes the counts the member confirmed: the removal is then refused.
--
-- What it writes, each in its own journal: a revision of the list without the poste (cause « item_removed », the entries
-- of the revision read kept whole, through public.record_takeoff_list_revision); a removal of each tracé (one command per
-- page and per 50 tracés, a « removed » event each, as public.edit_takeoff_plan_traces writes it); a removal of each mark
-- with the reason « not_this_item » (private.edit_takeoff_marks_in_scope, the marks' own writer, 500 gestures per
-- command); and the removal itself (public.takeoff_list_item_removals: the poste, its label, the revision, the counts,
-- who and when). Nothing is deleted: the poste's identity, its earlier revisions, its readings and their history stay.
-- A poste removed leaves every screen that reads the latest list (the item table and the detail, the next launch).
--
-- Objects:
--   - takeoff_list_revisions.cause accepts « item_removed »; record_takeoff_list_revision accepts it (its body patched
--     in place, the anchor found once, as 20261202212933 does).
--   - public.takeoff_list_item_removals: the journal of removals, immutable, read by the affaire's readers.
--   - private.takeoff_manual_poste_removal_facts: the rule and the counts, read by the preview and by the command;
--     private.takeoff_item_contributed_to_send: a poste's own contribution to a send, in every mode.
--   - private.takeoff_list_item_removed, and the guard it adds to private.edit_takeoff_marks_in_scope,
--     public.save_takeoff_symbol_search and public.edit_takeoff_plan_traces (their bodies patched in place, each anchor
--     found once).
--   - public.read_takeoff_manual_poste_removal: the preview, for the member of the session.
--   - public.remove_takeoff_manual_poste: the command, for the member of the session.
--
-- Locks of the command, in the takeoff order: the affaire's row for no key update (as a send: it excludes the tracés'
-- writer, the entries, the retained measures and the vertical parts, which hold it for share), the affaire's review key
-- takeoff-item-review:<affaire> (the review decisions and the send), the jobs of the poste's readings for share in
-- identifier order, the list's key, then the current readings for key share and their marks states for update, in
-- identifier order (the marks' writer, called after, takes the same rows in the same order). The tracés' writer takes the
-- affaire for share before any page key, so none holds a page key while this command holds the affaire. The rights are
-- decided after membership then tenant are locked for share (private.lock_takeoff_measure_reviewer), after every wait.
--
-- What the previous application version sees while this is applied and after: nothing changes in its writes, except a
-- gesture on a poste removed, refused with a code it does not name (its generic failure). A list history that holds a
-- removal shows a revision whose cause it does not name.
--
-- Locks of this migration: taken first, in one statement (at most 5 s of wait: a busy table then refuses the migration,
-- nothing applied); held for the DDL and the check of the causes, a scan of the list's revisions. Nothing is copied.
begin;

set local lock_timeout = '5s';
-- The bodies are validated when they first run (the database tests run every one), as #447 does.
set local check_function_bodies = off;

lock table public.takeoff_list_revisions, public.takeoff_list_items in access exclusive mode;

-- 1. The cause of a removal.
alter table public.takeoff_list_revisions
  drop constraint takeoff_list_revisions_cause_check,
  add constraint takeoff_list_revisions_cause_check check (cause in ('initial', 'proposal', 'item_added', 'item_removed'));

do $$
declare
  definition text := pg_catalog.pg_get_functiondef(
    'public.record_takeoff_list_revision(uuid,uuid,uuid,integer,uuid,text,text,jsonb,jsonb,jsonb)'::regprocedure);
  previous constant text := $cause$p_cause not in ('initial', 'proposal', 'item_added')$cause$;
begin
  if definition is null or (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, previous, '')))
      / pg_catalog.length(previous) <> 1 then
    raise exception 'Unexpected item list cause validation';
  end if;
  execute pg_catalog.replace(definition, previous, $cause$p_cause not in ('initial', 'proposal', 'item_added', 'item_removed')$cause$);
end
$$;

-- 2. The journal of removals: one per poste, never changed.
create table public.takeoff_list_item_removals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  item_id uuid not null,
  revision_id uuid not null,
  revision integer not null check (revision >= 2),
  label text not null check (pg_catalog.char_length(label) between 1 and 4000),
  traces_removed integer not null check (traces_removed >= 0),
  marks_removed integer not null check (marks_removed >= 0),
  intent_key uuid not null,
  gesture_sha256 text not null check (gesture_sha256 ~ '^[0-9a-f]{64}$'),
  removed_by uuid not null,
  removed_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint takeoff_list_item_removals_item_key unique (item_id),
  constraint takeoff_list_item_removals_revision_key unique (revision_id),
  constraint takeoff_list_item_removals_intent_key unique (tenant_id, project_id, intent_key),
  constraint takeoff_list_item_removals_item_fkey foreign key (item_id, tenant_id, project_id)
    references public.takeoff_list_items (id, tenant_id, project_id) on delete cascade,
  constraint takeoff_list_item_removals_revision_fkey foreign key (revision_id, tenant_id, project_id)
    references public.takeoff_list_revisions (id, tenant_id, project_id) on delete cascade
);
alter table public.takeoff_list_item_removals enable row level security;
revoke all on public.takeoff_list_item_removals from public, anon, authenticated, service_role;
grant select on public.takeoff_list_item_removals to authenticated;
-- The service role keeps its table rights, as on the list's tables; only the command below writes (as the owner).
grant select, insert, update, delete on public.takeoff_list_item_removals to service_role;
create trigger takeoff_list_item_removals_writer before insert or delete on public.takeoff_list_item_removals
  for each row execute function private.refuse_takeoff_item_list_direct_write();
create trigger takeoff_list_item_removals_immutable before update on public.takeoff_list_item_removals
  for each row execute function private.refuse_takeoff_item_list_update();
create policy takeoff_list_item_removals_reader_select on public.takeoff_list_item_removals for select to authenticated
  using ((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)));

-- 3. A poste's own contribution to a send, in every mode: a part, a target or a page of a send by item naming it (any
--    state: a part replaced by a revision was sent once), or a row of its own reading in a plan sent whole (today's
--    send, takeoff_send_receipts: it sends the plan's rows, the contributions' among them).
create function private.takeoff_item_contributed_to_send(p_tenant_id uuid, p_project_id uuid, p_item_id uuid)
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
      where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id)
$$;
revoke all on function private.takeoff_item_contributed_to_send(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- A poste removed from its affaire's list (its removal journaled): it takes no gesture any more.
create function private.takeoff_list_item_removed(p_tenant_id uuid, p_project_id uuid, p_item_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.takeoff_list_item_removals r
    where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.item_id = p_item_id)
$$;
revoke all on function private.takeoff_list_item_removed(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 3b. The rule and the counts: null refusal when the poste may be removed. The current readings are those the marks'
--    writer edits (private.takeoff_count_answer_is_current) on a plan not sent; a mark counts once per reading it is
--    attributed to. A tracé counts on a plan not sent for the poste (private.takeoff_plan_trace_item_sent, the tracés'
--    writer's own rule).
create function private.takeoff_manual_poste_removal_facts(p_tenant_id uuid, p_project_id uuid, p_item_id uuid)
returns table (refusal text, label text, list_revision integer, traces integer, marks integer)
language sql stable security definer set search_path = '' as $$
  with latest as (
    select r.id, r.revision from public.takeoff_list_revisions r
    where r.tenant_id = p_tenant_id and r.project_id = p_project_id order by r.revision desc limit 1
  ), entry as (
    select e.label, e.origin_kind from public.takeoff_list_revision_entries e join latest l on e.revision_id = l.id
    where e.item_id = p_item_id
  ), item as (
    select i.origin_kind from public.takeoff_list_items i
    where i.id = p_item_id and i.tenant_id = p_tenant_id and i.project_id = p_project_id
  ), answers as (
    select a.id, j.status::text = 'applied' as plan_sent from public.takeoff_item_answers a
    join public.takeoff_jobs j on j.id = a.job_id and j.tenant_id = a.tenant_id
    where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id
      and private.takeoff_count_answer_is_current(a)
  )
  select case
      when not exists (select 1 from item) or not exists (select 1 from entry) then 'TAKEOFF_POSTE_REMOVAL_NOT_FOUND'
      when (select origin_kind from item) <> 'manual' or (select origin_kind from entry) <> 'manual'
        or exists (select 1 from public.takeoff_list_item_sources s
          where s.tenant_id = p_tenant_id and s.project_id = p_project_id and s.item_id = p_item_id and s.kind <> 'origin')
        or exists (select 1 from public.takeoff_find_decisions f
          where f.tenant_id = p_tenant_id and f.project_id = p_project_id and f.item_id = p_item_id)
        then 'TAKEOFF_POSTE_REMOVAL_NOT_MANUAL'
      when private.takeoff_item_contributed_to_send(p_tenant_id, p_project_id, p_item_id)
        then 'TAKEOFF_POSTE_REMOVAL_SENT'
      when exists (select 1 from public.takeoff_item_answer_decisions d join answers a on a.id = d.answer_id
          where d.kind = 'accepted')
        or exists (select 1 from public.takeoff_item_entries e
          where e.tenant_id = p_tenant_id and e.project_id = p_project_id and e.item_id = p_item_id)
        or exists (select 1 from public.takeoff_item_vertical_parts v
          where v.tenant_id = p_tenant_id and v.project_id = p_project_id and v.item_id = p_item_id and v.active)
        then 'TAKEOFF_POSTE_REMOVAL_RETAINED'
    end,
    (select e.label from entry e), (select l.revision from latest l),
    (select count(*)::integer from public.takeoff_plan_traces t join public.takeoff_count_pages g on g.id = t.page_id
      where t.tenant_id = p_tenant_id and t.project_id = p_project_id and t.item_id = p_item_id and t.removed_at is null
        and not private.takeoff_plan_trace_item_sent(p_tenant_id, p_project_id, p_item_id, g.plan_logical_id)),
    (select count(*)::integer from public.takeoff_count_mark_attributions m join answers a on a.id = m.answer_id
      where not a.plan_sent and m.state in ('proposed', 'to_attribute', 'retained'))
$$;
revoke all on function private.takeoff_manual_poste_removal_facts(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 4. The preview, for the member of the session: null for anyone who does not read the affaire in the tenant they work
--    in now; else the poste's label, the list's revision, the counts the removal takes with it and its refusal (the
--    list's writer rule first: TAKEOFF_ITEM_LIST_FORBIDDEN). Nothing is written; the command decides again.
create function public.read_takeoff_manual_poste_removal(p_tenant_id uuid, p_project_id uuid, p_item_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when (select auth.uid()) is null or p_tenant_id is distinct from (select public.current_tenant_id())
      or private.can_access_takeoff_scope(p_tenant_id, p_project_id, null, false) is not true then null
    else (select pg_catalog.jsonb_build_object('item_id', p_item_id, 'label', f.label, 'list_revision', f.list_revision,
        'traces', f.traces, 'marks', f.marks,
        'refusal', case when private.takeoff_item_list_writer(p_tenant_id, p_project_id, (select auth.uid())) is not true
          then 'TAKEOFF_ITEM_LIST_FORBIDDEN' else f.refusal end)
      from private.takeoff_manual_poste_removal_facts(p_tenant_id, p_project_id, p_item_id) f) end
$$;
revoke all on function public.read_takeoff_manual_poste_removal(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function public.read_takeoff_manual_poste_removal(uuid, uuid, uuid) to authenticated;

-- A key derived from the command's intention, for one of the commands it writes in another journal.
create function private.takeoff_poste_removal_key(p_intent_key uuid, p_purpose text)
returns uuid language sql immutable set search_path = '' as $$
  select pg_catalog.md5('takeoff-poste-removal:' || p_intent_key::text || ':' || p_purpose)::uuid
$$;
revoke all on function private.takeoff_poste_removal_key(uuid, text) from public, anon, authenticated, service_role;

-- 5. The command, with the member's session. p_expected_revision: the list's revision the member read; p_traces and
--    p_marks: the counts the confirmation showed. Answers {item_id, list_revision, traces, marks, replayed}.
--    Refuses, nothing written: TAKEOFF_POSTE_REMOVAL_INVALID, TAKEOFF_ITEM_LIST_FORBIDDEN (not a writer of the list, or
--    of its marks), TAKEOFF_POSTE_REMOVAL_NOT_FOUND, _NOT_MANUAL, _SENT, _RETAINED, TAKEOFF_ITEM_LIST_STALE (the list
--    moved since it was read), TAKEOFF_POSTE_REMOVAL_CHANGED (its tracés or marks changed since the confirmation),
--    TAKEOFF_ITEM_LIST_INTENT_CONFLICT (another gesture under the key). The same intention answers its removal again.
create function public.remove_takeoff_manual_poste(p_tenant_id uuid, p_project_id uuid, p_item_id uuid,
  p_expected_revision integer, p_intent_key uuid, p_traces integer, p_marks integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  actor uuid := (select auth.uid());
  gesture text;
  existing public.takeoff_list_item_removals%rowtype;
  previous public.takeoff_list_revisions%rowtype;
  facts record;
  receipt record;
  entries jsonb;
  gestures jsonb;
  batch_answers uuid[];
  batch integer := 0;
  this_page record;
  this_trace public.takeoff_plan_traces%rowtype;
  chunk integer;
  this_command uuid;
  seen integer;
  ordinal integer;
  removed_now timestamptz;
  marks_removed integer := 0;
  traces_removed integer := 0;
begin
  if actor is null or p_tenant_id is null or p_project_id is null or p_item_id is null or p_intent_key is null
    or p_expected_revision is null or p_expected_revision < 1 or p_traces is null or p_traces < 0
    or p_marks is null or p_marks < 0 then
    raise exception 'TAKEOFF_POSTE_REMOVAL_INVALID' using errcode = '22023';
  end if;
  if p_tenant_id is distinct from public.current_tenant_id() then
    raise exception 'TAKEOFF_ITEM_LIST_FORBIDDEN' using errcode = '42501';
  end if;
  -- The gesture as the member confirmed it: this poste, on this revision, with these counts.
  gesture := private.takeoff_sha256(pg_catalog.jsonb_build_array('remove_manual_poste', actor, p_item_id,
    p_expected_revision, p_traces, p_marks));

  -- Locks, in the takeoff order (above).
  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = p_tenant_id for no key update;
  if not found then
    raise exception 'TAKEOFF_ITEM_LIST_FORBIDDEN' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-item-review:' || p_project_id::text, 0));
  perform 1 from (select j.id from public.takeoff_jobs j
    where j.tenant_id = p_tenant_id and j.id in (select a.job_id from public.takeoff_item_answers a
      where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id)
    order by j.id for share) held;
  perform private.lock_takeoff_item_list(p_project_id);
  perform 1 from (select a.id from public.takeoff_item_answers a
    where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id
      and private.takeoff_count_answer_is_current(a) order by a.id for key share) held;
  insert into public.takeoff_count_answer_states (answer_id, tenant_id, project_id, revision, member_edited)
  select a.id, a.tenant_id, a.project_id, 0, false from public.takeoff_item_answers a
  where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id
    and private.takeoff_count_answer_is_current(a)
  order by a.id
  on conflict (answer_id) do nothing;
  perform 1 from (select s.answer_id from public.takeoff_count_answer_states s
    join public.takeoff_item_answers a on a.id = s.answer_id
    where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id
      and private.takeoff_count_answer_is_current(a) order by s.answer_id for update of s) held;
  -- The right, after every wait and before anything is answered or written.
  if private.lock_takeoff_measure_reviewer(p_tenant_id, p_project_id, actor) is not true then
    raise exception 'TAKEOFF_ITEM_LIST_FORBIDDEN' using errcode = '42501';
  end if;

  -- The same intention again: the removal it recorded, whatever happened since.
  select r.* into existing from public.takeoff_list_item_removals r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.intent_key = p_intent_key;
  if found then
    if existing.gesture_sha256 is distinct from gesture then
      raise exception 'TAKEOFF_ITEM_LIST_INTENT_CONFLICT' using errcode = '23505';
    end if;
    return pg_catalog.jsonb_build_object('item_id', existing.item_id, 'list_revision', existing.revision,
      'traces', existing.traces_removed, 'marks', existing.marks_removed, 'replayed', true);
  end if;

  select f.* into facts from private.takeoff_manual_poste_removal_facts(p_tenant_id, p_project_id, p_item_id) f;
  case facts.refusal
    when 'TAKEOFF_POSTE_REMOVAL_NOT_FOUND' then
      raise exception 'TAKEOFF_POSTE_REMOVAL_NOT_FOUND' using errcode = 'P0002';
    when 'TAKEOFF_POSTE_REMOVAL_NOT_MANUAL' then
      raise exception 'TAKEOFF_POSTE_REMOVAL_NOT_MANUAL' using errcode = '55000';
    when 'TAKEOFF_POSTE_REMOVAL_SENT' then
      raise exception 'TAKEOFF_POSTE_REMOVAL_SENT' using errcode = '55000';
    when 'TAKEOFF_POSTE_REMOVAL_RETAINED' then
      raise exception 'TAKEOFF_POSTE_REMOVAL_RETAINED' using errcode = '55000';
    else null;
  end case;
  if facts.list_revision is distinct from p_expected_revision then
    raise exception 'TAKEOFF_ITEM_LIST_STALE' using errcode = '40001';
  end if;
  if facts.traces <> p_traces or facts.marks <> p_marks then
    raise exception 'TAKEOFF_POSTE_REMOVAL_CHANGED' using errcode = '40001';
  end if;

  -- Its marks, through their own writer: removed as « not this poste », in commands within the writer's bounds (at most
  -- 500 gestures over at most 50 answers, takeoff_count_mark_edit_well_formed), each answer named at the revision it
  -- holds (0 before its first edit, as the writer starts it). A mark removed leaves the states read, so the loop ends;
  -- what lies on a plan already sent stays (the writer refuses it).
  loop
    select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('op', 'remove', 'answer_id', x.answer_id, 'mark_id', x.mark_id,
        'reason', 'not_this_item', 'note', 'Poste supprimé de la liste.') order by x.answer_id, x.mark_id),
      pg_catalog.array_agg(distinct x.answer_id)
    into gestures, batch_answers
    from (select r.answer_id, r.mark_id from (select m.answer_id, m.mark_id,
          pg_catalog.dense_rank() over (order by m.answer_id) as answer_rank
        from public.takeoff_count_mark_attributions m
        join public.takeoff_item_answers a on a.id = m.answer_id
        join public.takeoff_jobs j on j.id = a.job_id and j.tenant_id = a.tenant_id
        where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id
          and private.takeoff_count_answer_is_current(a) and j.status::text <> 'applied'
          and m.state in ('proposed', 'to_attribute', 'retained')) r
      where r.answer_rank <= 50
      order by r.answer_id, r.mark_id limit 500) x;
    exit when gestures is null;
    batch := batch + 1;
    perform private.edit_takeoff_marks_in_scope(p_tenant_id, p_project_id,
      private.takeoff_poste_removal_key(p_intent_key, 'marks:' || batch),
      (select pg_catalog.jsonb_object_agg(b.answer_id::text, coalesce(s.revision, 0))
        from pg_catalog.unnest(batch_answers) b(answer_id)
        left join public.takeoff_count_answer_states s on s.answer_id = b.answer_id),
      gestures, null, null);
    marks_removed := marks_removed + pg_catalog.jsonb_array_length(gestures);
  end loop;

  -- Its live tracés, page by page, as the tracés' writer removes them: a command per page and per 50 tracés; those of a
  -- plan sent for the poste stay, as that plan's history.
  for this_page in select g.id, pg_catalog.array_agg(t.id order by t.created_at, t.id) as traces
    from public.takeoff_plan_traces t join public.takeoff_count_pages g on g.id = t.page_id
    where t.tenant_id = p_tenant_id and t.project_id = p_project_id and t.item_id = p_item_id and t.removed_at is null
      and not private.takeoff_plan_trace_item_sent(p_tenant_id, p_project_id, p_item_id, g.plan_logical_id)
    group by g.id, g.plan_logical_id, g.plan_content_sha256, g.page
    order by g.plan_logical_id, g.plan_content_sha256, g.page
  loop
    for chunk in 0 .. (pg_catalog.cardinality(this_page.traces) - 1) / 50 loop
      seen := coalesce((select s.revision from public.takeoff_plan_trace_page_states s where s.page_id = this_page.id), 0);
      this_command := pg_catalog.gen_random_uuid();
      insert into public.takeoff_plan_trace_commands (id, tenant_id, project_id, page_id, intent_key, actor_id, content_sha256,
        seen_revision, revision, gesture_count, result)
      values (this_command, p_tenant_id, p_project_id, this_page.id,
        private.takeoff_poste_removal_key(p_intent_key, 'traces:' || this_page.id::text || ':' || chunk), actor,
        private.takeoff_sha256(pg_catalog.jsonb_build_object('project_id', p_project_id, 'removal', p_intent_key,
          'traces', pg_catalog.to_jsonb(this_page.traces[chunk * 50 + 1 : chunk * 50 + 50]))),
        seen, seen + 1, pg_catalog.cardinality(this_page.traces[chunk * 50 + 1 : chunk * 50 + 50]),
        pg_catalog.jsonb_build_object('outcome', 'applied', 'revision', seen + 1));
      ordinal := 0;
      for this_trace in select t.* from public.takeoff_plan_traces t
        where t.id = any (this_page.traces[chunk * 50 + 1 : chunk * 50 + 50]) order by t.created_at, t.id
      loop
        removed_now := pg_catalog.clock_timestamp();
        update public.takeoff_plan_traces t set removed_by = actor, removed_at = removed_now, removed_command_id = this_command
        where t.id = this_trace.id;
        ordinal := ordinal + 1;
        insert into public.takeoff_plan_trace_events (tenant_id, project_id, page_id, command_id, revision, ordinal, event,
          trace_id, item_id, before, after, actor_id)
        values (p_tenant_id, p_project_id, this_page.id, this_command, seen + 1, ordinal, 'removed', this_trace.id,
          this_trace.item_id, private.takeoff_plan_trace_document(this_trace),
          pg_catalog.jsonb_build_object('removed_at', removed_now, 'removed_by', actor), actor);
        traces_removed := traces_removed + 1;
      end loop;
      insert into public.takeoff_plan_trace_page_states (page_id, tenant_id, project_id, revision, last_command_id)
      values (this_page.id, p_tenant_id, p_project_id, seen + 1, this_command)
      on conflict (page_id) do update set revision = excluded.revision, last_command_id = excluded.last_command_id,
        updated_at = pg_catalog.clock_timestamp();
    end loop;
  end loop;
  if traces_removed <> p_traces or marks_removed <> p_marks then
    raise exception 'TAKEOFF_POSTE_REMOVAL_CHANGED' using errcode = '40001';
  end if;

  -- The list without the poste: every other entry of the revision read, whole and in its order.
  select r.* into previous from public.takeoff_list_revisions r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.revision = p_expected_revision;
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('item_id', e.item_id, 'source_key', e.source_key,
      'label', e.label, 'expected_unit', e.expected_unit, 'measurement_basis', e.measurement_basis,
      'qualifiers', e.qualifiers, 'sections', e.sections, 'synonyms', e.synonyms, 'origin', e.origin,
      'reference_quantity', e.reference_quantity) order by e.position), '[]'::jsonb)
  into entries from public.takeoff_list_revision_entries e where e.revision_id = previous.id and e.item_id <> p_item_id;
  if pg_catalog.jsonb_array_length(entries) <> previous.item_count - 1 then
    raise exception 'TAKEOFF_POSTE_REMOVAL_INVALID' using errcode = '22023';
  end if;
  select * into receipt from public.record_takeoff_list_revision(p_tenant_id, p_project_id, actor, p_expected_revision,
    p_intent_key, gesture, 'item_removed', previous.sources, entries);
  if receipt.replayed then
    -- Another gesture of the list recorded under this key with the same digest cannot be this removal.
    raise exception 'TAKEOFF_ITEM_LIST_INTENT_CONFLICT' using errcode = '23505';
  end if;
  insert into public.takeoff_list_item_removals (tenant_id, project_id, item_id, revision_id, revision, label,
    traces_removed, marks_removed, intent_key, gesture_sha256, removed_by)
  values (p_tenant_id, p_project_id, p_item_id, receipt.revision_id, receipt.revision, facts.label, traces_removed,
    marks_removed, p_intent_key, gesture, actor);
  return pg_catalog.jsonb_build_object('item_id', p_item_id, 'list_revision', receipt.revision, 'traces', traces_removed,
    'marks', marks_removed, 'replayed', false);
end;
$$;
revoke all on function public.remove_takeoff_manual_poste(uuid, uuid, uuid, integer, uuid, integer, integer)
  from public, anon, service_role;
grant execute on function public.remove_takeoff_manual_poste(uuid, uuid, uuid, integer, uuid, integer, integer)
  to authenticated;

-- 6. A poste removed takes no gesture: each writer checks it after its own locks (the answers' marks states for update,
--    or the affaire for share), the rows the removal holds until its commit, so that a gesture either commits first
--    (and the removal, its counts changed, is refused) or reads the removal and is refused. Each body is patched in
--    place, its anchor found once.
do $$
declare
  patches constant text[][] := array[
    array['private.edit_takeoff_marks_in_scope(uuid,uuid,uuid,jsonb,jsonb,uuid,uuid)',
      $anchor$    if not private.takeoff_count_answer_is_current(this_answer) then
      raise exception 'TAKEOFF_MARKS_ANSWER_REPLACED' using errcode = '22023';
    end if;
$anchor$,
      $guard$    -- A poste removed from the list (« Supprimer ce poste ») takes no gesture: its readings stay as history.
    if private.takeoff_list_item_removed(this_answer.tenant_id, this_answer.project_id, this_answer.item_id) then
      raise exception 'TAKEOFF_MARKS_ITEM_REMOVED' using errcode = '55000';
    end if;
$guard$],
    array['public.save_takeoff_symbol_search(uuid,uuid,uuid,uuid,uuid,integer,jsonb,jsonb)',
      $anchor$  if cardinality(answer_ids) <> 0 then
    raise exception 'TAKEOFF_SYMBOL_SCOPE_CHANGED' using errcode = '40001';
  end if;
$anchor$,
      $guard$  -- A poste removed from the list meanwhile (read after the marks states' locks): nothing is proposed for it.
  if private.takeoff_list_item_removed(p_tenant_id, p_project_id, p_item_id) then
    raise exception 'TAKEOFF_SYMBOL_SCOPE_CHANGED' using errcode = '40001';
  end if;
$guard$],
    array['public.edit_takeoff_plan_traces(uuid,jsonb)',
      $anchor$        raise exception 'TAKEOFF_TRACES_ITEM_NOT_FOUND' using errcode = 'P0002';
      end if;
$anchor$,
      $guard$      if private.takeoff_list_item_removed(tenant, p_project_id, (this_gesture ->> 'item_id')::uuid) then
        raise exception 'TAKEOFF_TRACES_ITEM_REMOVED' using errcode = '55000';
      end if;
$guard$]];
  definition text;
  anchor text;
begin
  for i in 1 .. pg_catalog.array_length(patches, 1) loop
    definition := pg_catalog.pg_get_functiondef(patches[i][1]::regprocedure);
    anchor := patches[i][2];
    if (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, anchor, '')))
        / pg_catalog.length(anchor) <> 1 then
      raise exception 'Unexpected body of %', patches[i][1];
    end if;
    execute pg_catalog.replace(definition, anchor, anchor || patches[i][3]);
  end loop;
end
$$;

commit;
