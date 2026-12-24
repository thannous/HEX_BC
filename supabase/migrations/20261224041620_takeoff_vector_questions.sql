begin;
set local lock_timeout = '5s';

-- « Qu'est-ce que ces traits ? » (review-questions.ts): what each sheet of a reading asks its members, and « Ce n'est
-- pas du tuyau » beside the networks they say.

-- What the sheet asks, sorted once by the worker (question-sheet.ts): the questions, what is set aside with its reason, and
-- the strokes to draw back. A reading of before has none. Written after the publication, never by a member.
alter table public.takeoff_vector_pages
  add column questions jsonb,
  add constraint takeoff_vector_pages_questions_check
    check (jsonb_typeof(questions) = 'object' and octet_length(questions::text) <= 524288);

-- « autre » is no pipe: one word per pen at a time, a network or this, in the same append-only rows.
alter table takeoff_internal.vector_correspondences
  drop constraint vector_correspondences_network_check,
  add constraint vector_correspondences_network_check check (network in (
    'EF','EFA','ECS','RECS','EU','EV','EUV','EUG','EUH','EUR','EP','CS','COND','VP','GAZ','RIA','SPK',
    'CHW','CHW-S','CHW-R','HW','HW-S','HW-R','GLY','GLY-S','GLY-R','HRC','HRC-S','HRC-R','CW','CW-S','CW-R','autre'));

-- The networks' view keeps its columns and its rows: a reader that knows networks only never meets « autre ».
create or replace view public.takeoff_vector_correspondences with (security_invoker = true) as
  select id, tenant_id, plan_file_id, source_page, vector_page_id, group_id, network, created_by, created_at, removed_by, removed_at
  from takeoff_internal.vector_correspondences where network <> 'autre';
create view public.takeoff_vector_dismissals with (security_invoker = true) as
  select id, tenant_id, plan_file_id, source_page, vector_page_id, group_id, created_by, created_at, removed_by, removed_at
  from takeoff_internal.vector_correspondences where network = 'autre';
revoke all on public.takeoff_vector_dismissals from public, anon, authenticated, service_role;
grant select on public.takeoff_vector_dismissals to authenticated, service_role;

-- As before (20261210025135), with the pens said to be no pipe: p_kept may leave them out (a server that does not read them
-- yet), but naming one replaces a member's word, so the caller must have seen it. A page takes a thousand networks, no longer
-- forty: one convention may be drawn with more pens than that.
create or replace function public.save_takeoff_vector_correspondence(p_tenant uuid, p_job uuid, p_page uuid, p_actor uuid,
  p_group text, p_network text, p_kept uuid[])
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  page public.takeoff_vector_pages;
  kept takeoff_internal.vector_correspondences;
begin
  if p_network = 'autre' then
    raise exception using errcode = '23514', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_NETWORK';
  end if;
  page := takeoff_internal.vector_correspondence_page(p_tenant, p_job, p_page, p_actor);
  if page.id is null then return null; end if;
  if exists (select 1 from takeoff_internal.vector_correspondences c
      where c.plan_file_id = page.plan_file_id and c.source_page = page.source_page and c.removed_at is null
        and c.network <> 'autre' and c.id <> all (coalesce(p_kept, '{}'::uuid[])))
    or exists (select 1 from unnest(p_kept) k where not exists (select 1 from takeoff_internal.vector_correspondences c
      where c.id = k and c.plan_file_id = page.plan_file_id and c.source_page = page.source_page and c.removed_at is null)) then
    raise exception using errcode = '40001', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED';
  end if;
  select * into kept from takeoff_internal.vector_correspondences
    where plan_file_id = page.plan_file_id and source_page = page.source_page and group_id = p_group and removed_at is null;
  if found and kept.network = 'autre' and kept.id <> all (coalesce(p_kept, '{}'::uuid[])) then
    raise exception using errcode = '40001', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED';
  end if;
  if found and kept.network <> 'autre' then
    if kept.network is distinct from p_network then
      raise exception using errcode = '23505', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_TAKEN';
    end if;
  else
    if (select count(*) from takeoff_internal.vector_correspondences
        where plan_file_id = page.plan_file_id and source_page = page.source_page and removed_at is null and network <> 'autre') >= 1000 then
      raise exception using errcode = '54000', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT';
    end if;
    update takeoff_internal.vector_correspondences set removed_by = p_actor, removed_at = clock_timestamp() where id = kept.id;
    insert into takeoff_internal.vector_correspondences(tenant_id, plan_file_id, source_page, vector_page_id, group_id,
        network, created_by)
      values (p_tenant, page.plan_file_id, page.source_page, p_page, p_group, p_network, p_actor) returning * into kept;
  end if;
  return jsonb_build_object('id', kept.id, 'plan_file_id', kept.plan_file_id, 'source_page', kept.source_page,
    'vector_page_id', kept.vector_page_id, 'group_id', kept.group_id,
    'network', kept.network, 'created_by', kept.created_by, 'created_at', kept.created_at);
end;
$$;

-- One answer for one convention of the office, on every sheet of the reading that draws it: all of it, or nothing.
-- p_answer is a network, « autre » (no pipe), or null (the question is open again); p_seen, what the member saw there, null
-- for no answer. p_targets names the sheets by the reading's pages and their pens: [{"page": uuid, "groups": [text]}]. A pen
-- that already says p_answer is left as it is (a retry); one that says neither is another member's word since: refused.
-- The caller is the server, which checks that each pen is one the sheet asks, sets aside or already answers.
-- Null when the job or role does not allow it: the operator's active company, a finished level C job of a plan set on a live
-- affaire, by an administrator or the affaire's engineer. No scale is needed: an answer gives no length by itself.
create function public.answer_takeoff_vector_question(p_tenant uuid, p_job uuid, p_actor uuid, p_answer text, p_seen text, p_targets jsonb)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  sheet record;
  said record;
  changed integer := 0;
begin
  if p_tenant is distinct from (select m.tenant_id from public.tenant_memberships m
      join public.tenants t on t.id = m.tenant_id and t.is_active where m.user_id = p_actor
      order by m.is_default desc, m.created_at asc limit 1 for share of m, t) then return null; end if;
  perform 1 from public.takeoff_jobs j
    join public.estimate_projects p on p.tenant_id = j.tenant_id and p.id = j.project_id and not p.is_archived
    join public.tenant_memberships m on m.tenant_id = j.tenant_id and m.user_id = p_actor
    join public.tenants t on t.id = j.tenant_id and t.is_active
    where j.tenant_id = p_tenant and j.id = p_job and j.status in ('completed', 'applied') and j.level = 'C' and j.plan_set_id is not null
      and (m.role = 'admin' or (m.role = 'engineer' and p.user_id = p_actor))
    for share of j, p, m, t;
  if not found then return null; end if;
  if jsonb_typeof(p_targets) is distinct from 'array' or jsonb_array_length(p_targets) not between 1 and 200
    or (select coalesce(sum(jsonb_array_length(target -> 'groups')), 0) from jsonb_array_elements(p_targets) target) not between 1 and 2000 then
    raise exception using errcode = '22023', message = 'TAKEOFF_VECTOR_QUESTION_TARGETS';
  end if;
  -- The sheets, always in one order, so that two answers over the same sheets wait for each other and never cross.
  for sheet in
    select wanted.page as named, page.id, page.plan_file_id, page.source_page, wanted.groups
    from (select (target ->> 'page')::uuid as page, array_agg(distinct pen) as groups
      from jsonb_array_elements(p_targets) target, jsonb_array_elements_text(target -> 'groups') pen group by 1) wanted
    left join public.takeoff_vector_pages page on page.id = wanted.page and page.tenant_id = p_tenant and page.job_id = p_job
      and exists (select 1 from public.plan_files f where f.id = page.plan_file_id and f.tenant_id = p_tenant)
    order by page.plan_file_id, page.source_page
  loop
    -- The sheet, and its plan file, are held to the end: neither goes while an answer is written on them.
    perform 1 from public.takeoff_vector_pages page join public.plan_files f on f.id = page.plan_file_id and f.tenant_id = p_tenant
      where page.id = sheet.id for share of page, f;
    if not found then
      raise exception using errcode = '40001', message = 'TAKEOFF_VECTOR_QUESTION_RELOAD';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('takeoff_vector_correspondences:' || sheet.plan_file_id || ':' || sheet.source_page, 0));
    for said in
      select pen, kept.id, kept.network from unnest(sheet.groups) pen
      left join takeoff_internal.vector_correspondences kept on kept.plan_file_id = sheet.plan_file_id
        and kept.source_page = sheet.source_page and kept.group_id = pen and kept.removed_at is null
      where kept.network is distinct from p_answer
    loop
      if said.network is distinct from p_seen then
        raise exception using errcode = '40001', message = 'TAKEOFF_VECTOR_QUESTION_CHANGED', detail = sheet.id::text;
      end if;
      if said.id is not null then
        update takeoff_internal.vector_correspondences set removed_by = p_actor, removed_at = clock_timestamp() where id = said.id;
      end if;
      if p_answer is not null then
        insert into takeoff_internal.vector_correspondences(tenant_id, plan_file_id, source_page, vector_page_id, group_id, network, created_by)
          values (p_tenant, sheet.plan_file_id, sheet.source_page, sheet.id, said.pen, p_answer, p_actor);
      end if;
      changed := changed + 1;
    end loop;
    if p_answer is not null and (select count(*) from takeoff_internal.vector_correspondences c
        where c.plan_file_id = sheet.plan_file_id and c.source_page = sheet.source_page and c.removed_at is null
          and (c.network = 'autre') = (p_answer = 'autre')) > 1000 then
      raise exception using errcode = '54000', message = 'TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT', detail = sheet.id::text;
    end if;
  end loop;
  return jsonb_build_object('changed', changed);
end;
$$;
revoke all on function public.answer_takeoff_vector_question(uuid, uuid, uuid, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.answer_takeoff_vector_question(uuid, uuid, uuid, text, text, jsonb) to service_role;

commit;
