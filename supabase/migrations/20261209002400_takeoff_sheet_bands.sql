-- The common band of two sheets of one level (journal D90): a level drawn on two sheets, Z1 and Z2, two rectangular views
-- of one drawing that overlap by a band of the building; what lies in the band is drawn on both, and summing the sheets
-- counts it twice. The server finds the band from the registration of the two sheets (src/lib/takeoff/sheet-band.ts) at
-- each read: nothing of it is stored here but the member's word.
--
-- Objects:
--   - public.takeoff_sheet_band_decisions: per affaire and pair of sheets (a page of one exact copy of a plan: its logical
--     identity, the digest of its bytes, the page), the member's decision on the band the server proposed: confirmed or
--     refused, with the translation (dx, dy: metres that bring the second sheet onto the first) and the band (box in the
--     first sheet's metres) it was taken for. A later registration that finds another translation is not covered by it.
--     One current decision per pair; the member may change or clear it.
--   - public.takeoff_sheet_band_distinct_marks: two count marks on two sheets the member called « deux éléments
--     différents »: never counted once as a doublon de bande. Cleared when either mark goes (cascade).
--   - public.decide_takeoff_sheet_band and public.separate_takeoff_band_marks: the two writers (the member's session, the
--     operator rule of the marks and tracés: private.can_access_takeoff_scope with write). Tenant and actor come from the
--     session, never from the client.
--   - public.takeoff_sheet_band_anchors: the registration anchors of a vector page that the band alone reads (a page laid
--     on a background image with a text layer, whose reading keeps no rule_anchors; or one recomputed later from its
--     attested PDF, for free). The vector rules never read them: their results are unchanged. Written by
--     public.write_takeoff_sheet_band_anchors, for the service role only (the worker; or the server after it checked the
--     member, whose operator right the writer checks again).
-- Readers: the affaire's readers, by row level security (the read rule of the marks; of the vector page for its anchors).
--
-- What the previous application version sees while this is applied and after: nothing changes in its writes or answers.
-- Every new relation is written only by the writers above (as their owner); no column, constraint, policy or function of
-- an existing relation changes. The new foreign keys reference estimate_projects, takeoff_count_marks and
-- takeoff_vector_pages: their internal
-- triggers there fire when a row is deleted or rekeyed (empty for every row a released writer deletes).
--
-- Locks of the writers: the affaire's row for share, then one transaction advisory key per pair of sheets (or of marks),
-- then the rows they write; the right is checked again after the last wait.
--
-- Locks of this migration: taken first, in one statement, without waiting (nowait); held for the DDL only. Nothing is
-- copied or backfilled.
begin;

set local lock_timeout = '5s';
-- The bodies are validated when they first run (the database tests run every one), as #447 and #461 do.
set local check_function_bodies = off;

lock table public.estimate_projects, public.takeoff_count_marks, public.takeoff_vector_pages in share row exclusive mode nowait;

-- 1. Direct writes. Only the writers (as the owner) write these relations; the service role keeps its table rights, as on
--    every public table, but its direct write is refused; a cascade runs as the owner.
create function private.refuse_takeoff_sheet_band_direct_write()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if current_user = 'service_role' then
    raise exception 'TAKEOFF_SHEET_BAND_WRITER_REQUIRED' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function private.refuse_takeoff_sheet_band_direct_write() from public, anon, authenticated, service_role;

-- 2. The member's decision on the band of two sheets, the first sheet before the second (logical identity, digest in byte
--    order, page).
create table public.takeoff_sheet_band_decisions (
  tenant_id uuid not null,
  project_id uuid not null,
  first_plan_logical_id uuid not null,
  first_plan_content_sha256 text not null check (first_plan_content_sha256 ~ '^[0-9a-f]{64}$'),
  first_page integer not null check (first_page between 1 and 100000),
  second_plan_logical_id uuid not null,
  second_plan_content_sha256 text not null check (second_plan_content_sha256 ~ '^[0-9a-f]{64}$'),
  second_page integer not null check (second_page between 1 and 100000),
  decision text not null check (decision in ('confirmed', 'rejected')),
  dx numeric not null check (dx between -100000 and 100000),
  dy numeric not null check (dy between -100000 and 100000),
  band numeric[] not null,
  decided_by uuid not null,
  decided_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (tenant_id, project_id, first_plan_logical_id, first_plan_content_sha256, first_page, second_plan_logical_id,
    second_plan_content_sha256, second_page),
  constraint takeoff_sheet_band_decisions_sheets_order_check check ((first_plan_logical_id, first_plan_content_sha256 collate "C", first_page)
    < (second_plan_logical_id, second_plan_content_sha256 collate "C", second_page)),
  constraint takeoff_sheet_band_decisions_band_shape_check check (pg_catalog.cardinality(band) = 4
    and pg_catalog.array_position(band, null) is null
    and band[1] >= -100000 and band[2] >= -100000 and band[3] <= 100000 and band[4] <= 100000
    and band[3] > band[1] and band[4] > band[2]),
  constraint takeoff_sheet_band_decisions_project_fkey foreign key (project_id, tenant_id)
    references public.estimate_projects (id, tenant_id) on delete cascade
);

-- 3. Two marks of two sheets the member keeps apart, the smaller identifier first.
create table public.takeoff_sheet_band_distinct_marks (
  tenant_id uuid not null,
  project_id uuid not null,
  mark_id uuid not null references public.takeoff_count_marks (id) on delete cascade,
  other_mark_id uuid not null references public.takeoff_count_marks (id) on delete cascade,
  recorded_by uuid not null,
  recorded_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (mark_id, other_mark_id),
  constraint takeoff_sheet_band_distinct_marks_pair_order_check check (mark_id < other_mark_id),
  constraint takeoff_sheet_band_distinct_marks_project_fkey foreign key (project_id, tenant_id)
    references public.estimate_projects (id, tenant_id) on delete cascade
);
create index takeoff_sheet_band_distinct_marks_other_idx on public.takeoff_sheet_band_distinct_marks (other_mark_id);
create index takeoff_sheet_band_distinct_marks_project_idx on public.takeoff_sheet_band_distinct_marks (project_id, tenant_id);

do $$
declare
  relation text;
begin
  foreach relation in array array['takeoff_sheet_band_decisions', 'takeoff_sheet_band_distinct_marks']
  loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', relation);
    execute format('grant select, insert, update, delete on public.%I to service_role', relation);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function '
      || 'private.refuse_takeoff_sheet_band_direct_write()', relation || '_writer', relation);
    -- The readers of the affaire, in the tenant the member works in now (the read rule of the marks).
    execute format('create policy %I on public.%I for select to authenticated using '
      || '((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)))', relation || '_reader_select', relation);
    execute format('grant select on public.%I to authenticated', relation);
  end loop;
end;
$$;

-- 3b. The anchors of a vector page that only the band reads: the registration anchors (rules/registration.ts PageAnchors)
--     within the size of takeoff_vector_pages.rule_anchors.
create table public.takeoff_sheet_band_anchors (
  vector_page_id uuid primary key references public.takeoff_vector_pages (id) on delete cascade,
  tenant_id uuid not null,
  anchors jsonb not null,
  source text not null check (source in ('worker', 'recompute')),
  computed_by uuid,
  computed_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint takeoff_sheet_band_anchors_shape_check check (pg_catalog.jsonb_typeof(anchors) = 'object'
    and pg_catalog.jsonb_typeof(anchors -> 'texts') = 'array' and pg_catalog.jsonb_typeof(anchors -> 'lines') = 'array'
    and pg_catalog.octet_length(anchors::text) <= 262144),
  constraint takeoff_sheet_band_anchors_source_actor_check check ((source = 'recompute') = (computed_by is not null))
);
alter table public.takeoff_sheet_band_anchors enable row level security;
revoke all on public.takeoff_sheet_band_anchors from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.takeoff_sheet_band_anchors to service_role;
create trigger takeoff_sheet_band_anchors_writer before insert or update or delete on public.takeoff_sheet_band_anchors
  for each row execute function private.refuse_takeoff_sheet_band_direct_write();
-- Readable where the vector page is (its own read rule, as the member sees it).
create policy takeoff_sheet_band_anchors_reader_select on public.takeoff_sheet_band_anchors for select to authenticated
  using (exists (select 1 from public.takeoff_vector_pages v where v.id = takeoff_sheet_band_anchors.vector_page_id
    and v.tenant_id = takeoff_sheet_band_anchors.tenant_id));
grant select on public.takeoff_sheet_band_anchors to authenticated;

-- 4. Whether a page of a copy is one a reading of this affaire sealed (an answer names its copy, digest and pages).
create function private.takeoff_sheet_band_sheet_sealed(p_tenant_id uuid, p_project_id uuid, p_plan_logical_id uuid,
  p_plan_content_sha256 text, p_page integer)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.takeoff_item_answers a
    where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.plan_logical_id = p_plan_logical_id
      and a.plan_content_sha256 = p_plan_content_sha256
      and (p_page = any (a.searched_pages) or p_page = any (a.unreadable_pages)))
$$;

-- 5. The member's decision on a band: confirmed, refused (with the translation and the band it was taken for) or cleared.
create function public.decide_takeoff_sheet_band(p_project_id uuid, p_first jsonb, p_second jsonb, p_decision text,
  p_dx numeric, p_dy numeric, p_band numeric[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  tenant uuid := public.current_tenant_id();
  first_plan uuid;
  first_sha text;
  first_number integer;
  second_plan uuid;
  second_sha text;
  second_number integer;
  decided public.takeoff_sheet_band_decisions%rowtype;
begin
  if actor is null or p_project_id is null or p_first is null or p_second is null
    or pg_catalog.jsonb_typeof(p_first) is distinct from 'object' or pg_catalog.jsonb_typeof(p_second) is distinct from 'object'
    or p_decision is null or p_decision not in ('confirmed', 'rejected', 'cleared') then
    raise exception 'TAKEOFF_SHEET_BAND_INVALID' using errcode = '22023';
  end if;
  begin
    first_plan := (p_first ->> 'plan_logical_id')::uuid;
    first_sha := p_first ->> 'plan_content_sha256';
    first_number := (p_first ->> 'page')::integer;
    second_plan := (p_second ->> 'plan_logical_id')::uuid;
    second_sha := p_second ->> 'plan_content_sha256';
    second_number := (p_second ->> 'page')::integer;
  exception when others then
    raise exception 'TAKEOFF_SHEET_BAND_INVALID' using errcode = '22023';
  end;
  if first_plan is null or second_plan is null or first_number is null or second_number is null
    or first_sha is null or first_sha !~ '^[0-9a-f]{64}$' or second_sha is null or second_sha !~ '^[0-9a-f]{64}$'
    or first_number not between 1 and 100000 or second_number not between 1 and 100000
    or (first_plan, first_sha collate "C", first_number) >= (second_plan, second_sha collate "C", second_number) then
    raise exception 'TAKEOFF_SHEET_BAND_INVALID' using errcode = '22023';
  end if;
  if p_decision <> 'cleared' and (p_dx is null or p_dy is null or p_dx not between -100000 and 100000
    or p_dy not between -100000 and 100000 or p_band is null or pg_catalog.cardinality(p_band) <> 4
    or pg_catalog.array_position(p_band, null) is not null
    or p_band[1] < -100000 or p_band[2] < -100000 or p_band[3] > 100000 or p_band[4] > 100000
    or p_band[3] <= p_band[1] or p_band[4] <= p_band[2]) then
    raise exception 'TAKEOFF_SHEET_BAND_INVALID' using errcode = '22023';
  end if;
  -- The right proceeds only when it is true: an operator without an active tenant (suspended) gets a null predicate.
  if tenant is null or private.can_access_takeoff_scope(tenant, p_project_id, null, true) is not true then
    raise exception 'TAKEOFF_SHEET_BAND_FORBIDDEN' using errcode = '42501';
  end if;

  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = tenant for share;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.concat_ws(':', 'takeoff-sheet-band', tenant,
    p_project_id, first_plan, first_sha, first_number, second_plan, second_sha, second_number), 0));
  -- The right once more, after these waits and before anything is written.
  if private.can_access_takeoff_scope(tenant, p_project_id, null, true) is not true then
    raise exception 'TAKEOFF_SHEET_BAND_FORBIDDEN' using errcode = '42501';
  end if;

  if p_decision = 'cleared' then
    delete from public.takeoff_sheet_band_decisions d
    where d.tenant_id = tenant and d.project_id = p_project_id
      and d.first_plan_logical_id = first_plan and d.first_plan_content_sha256 = first_sha and d.first_page = first_number
      and d.second_plan_logical_id = second_plan and d.second_plan_content_sha256 = second_sha and d.second_page = second_number;
    return pg_catalog.jsonb_build_object('decision', null);
  end if;

  -- Two sheets the affaire's readings sealed, never what the client says.
  if not private.takeoff_sheet_band_sheet_sealed(tenant, p_project_id, first_plan, first_sha, first_number)
    or not private.takeoff_sheet_band_sheet_sealed(tenant, p_project_id, second_plan, second_sha, second_number) then
    raise exception 'TAKEOFF_SHEET_BAND_NOT_FOUND' using errcode = 'P0002';
  end if;

  insert into public.takeoff_sheet_band_decisions as d (tenant_id, project_id, first_plan_logical_id, first_plan_content_sha256,
    first_page, second_plan_logical_id, second_plan_content_sha256, second_page, decision, dx, dy, band, decided_by)
  values (tenant, p_project_id, first_plan, first_sha, first_number, second_plan, second_sha, second_number, p_decision, p_dx, p_dy,
    p_band, actor)
  on conflict (tenant_id, project_id, first_plan_logical_id, first_plan_content_sha256, first_page, second_plan_logical_id,
    second_plan_content_sha256, second_page)
  do update set decision = excluded.decision, dx = excluded.dx, dy = excluded.dy, band = excluded.band,
    decided_by = excluded.decided_by, decided_at = pg_catalog.clock_timestamp()
  returning d.* into decided;
  return pg_catalog.jsonb_build_object('decision', decided.decision, 'dx', decided.dx, 'dy', decided.dy,
    'decided_by', decided.decided_by, 'decided_at', decided.decided_at);
end;
$$;

-- 6. « Ce sont deux éléments différents »: two count marks of this affaire on two pages, kept apart (p_distinct) or joined
--    again (the pair is forgotten).
create function public.separate_takeoff_band_marks(p_project_id uuid, p_mark_id uuid, p_other_mark_id uuid, p_distinct boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  tenant uuid := public.current_tenant_id();
  low uuid;
  high uuid;
  pages integer;
begin
  if actor is null or p_project_id is null or p_mark_id is null or p_other_mark_id is null or p_distinct is null
    or p_mark_id = p_other_mark_id then
    raise exception 'TAKEOFF_SHEET_BAND_INVALID' using errcode = '22023';
  end if;
  if tenant is null or private.can_access_takeoff_scope(tenant, p_project_id, null, true) is not true then
    raise exception 'TAKEOFF_SHEET_BAND_FORBIDDEN' using errcode = '42501';
  end if;
  low := least(p_mark_id, p_other_mark_id);
  high := greatest(p_mark_id, p_other_mark_id);

  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = tenant for share;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.concat_ws(':', 'takeoff-band-marks', tenant,
    low, high), 0));
  if private.can_access_takeoff_scope(tenant, p_project_id, null, true) is not true then
    raise exception 'TAKEOFF_SHEET_BAND_FORBIDDEN' using errcode = '42501';
  end if;

  if not p_distinct then
    delete from public.takeoff_sheet_band_distinct_marks s
    where s.mark_id = low and s.other_mark_id = high and s.tenant_id = tenant and s.project_id = p_project_id;
    return pg_catalog.jsonb_build_object('distinct', false);
  end if;

  -- Two marks of this affaire, on two pages of evidence (one page has its own « same object » rule).
  select count(distinct k.page_id)::integer into pages from public.takeoff_count_marks k
  where k.id in (low, high) and k.tenant_id = tenant and k.project_id = p_project_id
  having count(*) = 2;
  if pages is null then
    raise exception 'TAKEOFF_SHEET_BAND_NOT_FOUND' using errcode = 'P0002';
  end if;
  if pages <> 2 then
    raise exception 'TAKEOFF_SHEET_BAND_INVALID' using errcode = '22023';
  end if;
  insert into public.takeoff_sheet_band_distinct_marks (tenant_id, project_id, mark_id, other_mark_id, recorded_by)
  values (tenant, p_project_id, low, high, actor)
  on conflict do nothing;
  return pg_catalog.jsonb_build_object('distinct', true);
end;
$$;

-- 7. The anchors only the band reads, for one vector page of the tenant: from the worker (no actor) or recomputed for a
--    member (the actor: an operator of the page's affaire, never on an archived affaire). Replaced when written again.
create function public.write_takeoff_sheet_band_anchors(p_tenant_id uuid, p_vector_page_id uuid, p_anchors jsonb, p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  this_project uuid;
begin
  if p_tenant_id is null or p_vector_page_id is null or p_anchors is null
    or pg_catalog.jsonb_typeof(p_anchors) is distinct from 'object'
    or pg_catalog.jsonb_typeof(p_anchors -> 'texts') is distinct from 'array'
    or pg_catalog.jsonb_typeof(p_anchors -> 'lines') is distinct from 'array'
    or pg_catalog.octet_length(p_anchors::text) > 262144 then
    raise exception 'TAKEOFF_SHEET_BAND_INVALID' using errcode = '22023';
  end if;
  select j.project_id into this_project from public.takeoff_vector_pages v
  join public.takeoff_jobs j on j.id = v.job_id and j.tenant_id = v.tenant_id
  where v.id = p_vector_page_id and v.tenant_id = p_tenant_id;
  if not found then
    raise exception 'TAKEOFF_SHEET_BAND_NOT_FOUND' using errcode = 'P0002';
  end if;
  if p_actor_id is not null then
    perform 1 from public.estimate_projects p where p.id = this_project and p.tenant_id = p_tenant_id for share;
    if not exists (select 1 from public.estimate_projects p
      join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = p_actor_id
      where p.id = this_project and p.tenant_id = p_tenant_id and not p.is_archived
        and (m.role = 'admin' or (m.role = 'engineer' and p.user_id = p_actor_id))) then
      raise exception 'TAKEOFF_SHEET_BAND_FORBIDDEN' using errcode = '42501';
    end if;
  end if;
  insert into public.takeoff_sheet_band_anchors as a (vector_page_id, tenant_id, anchors, source, computed_by)
  values (p_vector_page_id, p_tenant_id, p_anchors, case when p_actor_id is null then 'worker' else 'recompute' end, p_actor_id)
  on conflict (vector_page_id) do update set anchors = excluded.anchors, source = excluded.source,
    computed_by = excluded.computed_by, computed_at = pg_catalog.clock_timestamp();
  return pg_catalog.jsonb_build_object('vector_page_id', p_vector_page_id);
end;
$$;

do $$
declare
  routine text;
begin
  execute 'revoke all on function public.write_takeoff_sheet_band_anchors(uuid, uuid, jsonb, uuid) from public, anon, authenticated';
  execute 'grant execute on function public.write_takeoff_sheet_band_anchors(uuid, uuid, jsonb, uuid) to service_role';
  foreach routine in array array['private.takeoff_sheet_band_sheet_sealed(uuid, uuid, uuid, text, integer)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', routine);
  end loop;
  foreach routine in array array['public.decide_takeoff_sheet_band(uuid, jsonb, jsonb, text, numeric, numeric, numeric[])',
    'public.separate_takeoff_band_marks(uuid, uuid, uuid, boolean)']
  loop
    execute format('revoke all on function %s from public, anon, service_role', routine);
    execute format('grant execute on function %s to authenticated', routine);
  end loop;
end;
$$;

commit;
