-- « Compter les objets » (20261223064000_takeoff_object_marks.sql): the finds of a reading become marks to check on the
-- postes, through the marks that already exist. Nothing is counted before a person's click, a poste decided or verified is
-- left alone unless the person asks, and what moved since the finds were compared is refused. Two real sessions at once:
-- takeoff-object-marks-race.test.sql. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('0b7eca00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

select ok(not has_function_privilege(member_role, p.oid, 'EXECUTE'), member_role || ' cannot call ' || p.proname)
from pg_proc p cross join unnest(array['anon', 'authenticated']) as member_role
where p.proname in ('takeoff_object_poste', 'takeoff_object_marks_elsewhere', 'takeoff_object_places', 'takeoff_object_compared', 'takeoff_object_generation',
  'read_takeoff_object_postes', 'publish_takeoff_object_marks');

-- 1: the engineer whose affaire it is, 3: a director, 5: another company's administrator.
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.fx(n), 'objets-reperes-' || n || '@example.test', '{}', now() from unnest(array[1, 3, 5]) as n;
update public.tenant_memberships set is_default = false where user_id in (select pg_temp.fx(n) from generate_series(1, 5) as n);
insert into public.tenants (id, name, slug) select pg_temp.fx(n), 'Repères ' || n || ' (fictif)', 'test-objets-reperes-' || n from generate_series(10, 11) as n;
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
select pg_temp.fx(tenant), pg_temp.fx(member), role::public.tenant_role, true from (values (10, 1, 'engineer'), (10, 3, 'director'), (11, 5, 'admin')) as m(tenant, member, role);
insert into public.feature_flags (tenant_id, flag_key, enabled) select pg_temp.fx(n), 'TAKEOFF_MODULE_ENABLED', true from generate_series(10, 11) as n
on conflict (tenant_id, flag_key) do update set enabled = true;
insert into private.takeoff_object_reading_activation (tenant_id) select pg_temp.fx(n) from generate_series(10, 11) as n;
insert into public.estimate_projects (id, tenant_id, user_id, name) select pg_temp.fx(n), pg_temp.fx(10), pg_temp.fx(1), 'Fictive ' || n from generate_series(20, 21) as n;
insert into public.plan_sets (id, tenant_id, project_id, name) select pg_temp.fx(n + 20), pg_temp.fx(10), pg_temp.fx(n), 'Plans' from generate_series(20, 21) as n;
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.fx(n + 80), pg_temp.fx(10), pg_temp.fx(n + 20), 'plan.pdf', concat_ws('/', pg_temp.fx(10), pg_temp.fx(n + 20), pg_temp.fx(n + 80), 'plan.pdf'),
  'application/pdf', 8, 9 from generate_series(20, 21) as n;

-- The postes of affaire 20: 301 and 302 are counted, 303 is a length, 304 was added after the plan was read; 311 is one of
-- affaire 21. Its plan 100 was read on its pages 1 and 2.
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
select pg_temp.fx(n), pg_temp.fx(10), pg_temp.fx(case when n = 311 then 21 else 20 end), 'manual', 1, pg_temp.fx(1) from unnest(array[301, 302, 303, 304, 311]) as n;
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256, gesture_sha256, intent_key, created_by)
select pg_temp.fx(n + 400), pg_temp.fx(10), pg_temp.fx(n), 1, 'item_added', '{}', 1, repeat('1', 64), repeat('a', 64), pg_temp.fx(1), pg_temp.fx(1) from generate_series(20, 21) as n;
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label, expected_unit, origin_kind, origin)
select pg_temp.fx(revision), pg_temp.fx(10), pg_temp.fx(revision - 400), pg_temp.fx(item), item, 'manual:' || item, label, unit, 'manual', '{"kind":"manual"}'
from (values (420, 301, 'Vannes (fictif)', 'u'), (420, 302, 'Lavabos (fictif)', 'u'), (420, 303, 'Tube (fictif)', 'ml'), (420, 304, 'Vannes neuves (fictif)', 'u'),
  (421, 311, 'Ailleurs (fictif)', 'u')) as e(revision, item, label, unit);
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, level, status, created_by)
select pg_temp.fx(job), pg_temp.fx(10), pg_temp.fx(n), pg_temp.fx(n + 20), 'C', 'completed', pg_temp.fx(1) from (values (500, 20), (501, 21), (510, 20)) as j(job, n);
create function pg_temp.answer(answer integer, item integer, reading_revision integer default 1, project integer default 20) returns void language sql as $$
  insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id, plan_logical_id, plan_generation,
    plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code, observation_count, contribution_count, reading_revision, content_sha256)
  values (pg_temp.fx(answer), pg_temp.fx(10), pg_temp.fx(project), pg_temp.fx(project + 470 + 10 * reading_revision), pg_temp.fx(project + 400), pg_temp.fx(item), pg_temp.fx(project + 80),
    pg_temp.fx(project + 80), '1', repeat('a', 64), 'not_found', '{1,2}', '{}', '[{"code":"NOT_FOUND","by":"model","text":"Fictif","chunk_id":null}]',
    'NOT_FOUND', 0, 0, reading_revision, repeat('c', 64))
$$;
select pg_temp.answer(n + 1000, n) from generate_series(301, 303) as n;
select pg_temp.answer(1311, 311, project => 21);

-- The book, two readings of page 1 and one of page 2 that ended with it.
create function pg_temp.kinds(vanne integer, lavabo integer default 302) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('key', key, 'label', label, 'itemId', pg_temp.fx(item), 'enabled', enabled)) from (values
    ('vanne', 'Vanne', vanne, true), ('lavabo', 'Lavabo', lavabo, true), ('tube', 'Tube', 303, true), ('wc', 'WC', null, true), ('siphon', 'Siphon', 301, false)) as k(key, label, item, enabled)
$$;
create function pg_temp.link(vanne integer, lavabo integer default 302) returns void language sql as $$
  update public.takeoff_object_books set kinds = pg_temp.kinds(vanne, lavabo), revision = revision + 1 where project_id = pg_temp.fx(20)
$$;
insert into public.takeoff_object_books (project_id, tenant_id, revision, kinds, masks, updated_by) values (pg_temp.fx(20), pg_temp.fx(10), 1, pg_temp.kinds(301), '[]', pg_temp.fx(1));
insert into public.takeoff_object_readings (id, tenant_id, project_id, plan_file_id, plan_logical_id, plan_content_sha256, page, page_width, page_height, book, book_revision,
  reader, mandate_id, launch_ceiling_nano_usd, ceiling_nano_usd, estimate_nano_usd, scope_stamp, state, intent_key, created_by, finished_at)
select pg_temp.fx(reading), pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(100), pg_temp.fx(100), repeat('a', 64), page, 1000, 500,
  jsonb_build_object('kinds', pg_temp.kinds(301), 'masks', '[]'::jsonb), 1, '{}', pg_temp.fx(600), 1, 1, 1, 'fictif', 'done', pg_temp.fx(reading), pg_temp.fx(1), now()
from (values (501, 1), (502, 2), (503, 1)) as r(reading, page);
set local session_replication_role = origin;

create function pg_temp.find(rank integer, x numeric, kind text default 'vanne', question boolean default false) returns jsonb language sql as $$
  select jsonb_build_object('kind', kind, 'tile', 0, 'rank', rank, 'x', x, 'y', 0.5, 'question', question, 'confidence', case when question then 0.4 else 0.9 end)
$$;
create function pg_temp.entry(answer integer, revision integer, marks jsonb[] default '{}', again boolean default false, moved uuid[] default '{}', seal text default null) returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('answer_id', pg_temp.fx(answer), 'revision', revision, 'seal', seal, 'again', again, 'moved', to_jsonb(moved), 'marks', to_jsonb(marks)))
$$;
-- An answer without a seal was compared just now.
create function pg_temp.publish(answers jsonb, reading integer default 501, actor integer default 1, geometry boolean default true) returns void language sql as $$
  select public.publish_takeoff_object_marks(pg_temp.fx(reading), pg_temp.fx(actor),
    (select coalesce(jsonb_agg(e.value || jsonb_build_object('seal', coalesce(e.value ->> 'seal', p.seal))), '[]') from jsonb_array_elements(answers) e
      left join public.read_takeoff_object_postes(pg_temp.fx(reading)) p on p.answer_id = (e.value ->> 'answer_id')::uuid),
    case when geometry then '{"version":1,"view_box":[0,0,1000,500],"rotation":0,"user_unit":1,"width":1000,"height":500}'::jsonb end)
$$;
-- The marks that would leave another poste for this one.
create function pg_temp.elsewhere(item integer) returns uuid[] language sql as $$
  select array(select (jsonb_array_elements(p.elsewhere) ->> 'mark')::uuid from public.read_takeoff_object_postes(pg_temp.fx(503)) p where p.item_id = pg_temp.fx(item))
$$;
create function pg_temp.seal(item integer) returns text language sql as $$
  select p.seal from public.read_takeoff_object_postes(pg_temp.fx(503)) p where p.item_id = pg_temp.fx(item)
$$;
-- The marks of an answer by state, and what the screens count from them.
create function pg_temp.marks(answer integer) returns text language sql security definer as $$
  select string_agg(state || ' ' || n, ', ' order by state) from (select state, count(*) as n from public.takeoff_count_mark_attributions where answer_id = pg_temp.fx(answer) group by state) s
$$;
create function pg_temp.summary(answer integer, field text) returns text language sql security definer as $$
  select private.takeoff_count_mark_summary(pg_temp.fx(answer)) ->> field
$$;
create function pg_temp.revision(answer integer) returns integer language sql security definer as $$ select private.takeoff_count_marks_revision(pg_temp.fx(answer)) $$;
create function pg_temp.poste(item integer, reading integer default 501) returns text language sql as $$
  select concat_ws(' ', coalesce(right(p.answer_id::text, 4), '-'), 'r' || p.marks_revision, p.held, jsonb_array_length(p.marks) || ' connus', nullif(jsonb_array_length(p.elsewhere), 0) || ' ailleurs', nullif(p.to_check, 0) || ' à voir')
  from public.read_takeoff_object_postes(pg_temp.fx(reading)) p where p.item_id = pg_temp.fx(item)
$$;
-- A person's gestures, through the command every screen uses.
create function pg_temp.edit(answer integer, gestures jsonb, also integer default null) returns void language plpgsql security definer as $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.fx(1))::text, true);
  perform public.edit_takeoff_count_marks(pg_temp.fx(10), pg_temp.fx(20), gen_random_uuid(), (select jsonb_object_agg(pg_temp.fx(a), pg_temp.revision(a))
    from unnest(array[answer, also]) a where a is not null), gestures);
end $$;
create function pg_temp.gesture(answer integer, op text, at numeric, more jsonb default '{}') returns jsonb language sql security definer as $$
  select jsonb_build_object('op', op, 'answer_id', pg_temp.fx(answer), 'mark_id', (select m.id from public.takeoff_count_marks m join public.takeoff_count_mark_attributions t on t.mark_id = m.id
    where t.answer_id = pg_temp.fx(answer) and m.x = at and t.state <> 'removed')) || more
$$;
grant execute on all functions in schema pg_temp to service_role;

-- 1. What the postes can take.
set local role service_role;
select results_eq($$ select kinds, label, held from public.read_takeoff_object_postes(pg_temp.fx(501)) order by label $$,
  $$ values ('{lavabo}'::text[], 'Lavabos (fictif)', null::text), ('{tube}', 'Tube (fictif)', 'not_counted'), ('{vanne}', 'Vannes (fictif)', null), ('{wc}', null, null) $$,
  'each kind that was read and is still counted, with the poste of the book and why it takes nothing');
select is(pg_temp.poste(301), '1301 r0 0 connus', 'nothing is on it yet');

-- 2. The finds become proposals, the doubtful ones questions, and nothing is counted.
select throws_ok($$ select pg_temp.publish(pg_temp.entry(1301, 0, array[pg_temp.find(0, 0.1)]), geometry => false) $$, '22023', 'TAKEOFF_MARKS_PAGE_GEOMETRY_REQUIRED',
  'the first mark of a page brings its frame');
select lives_ok($$ select pg_temp.publish(pg_temp.entry(1301, 0, array[pg_temp.find(0, 0.1), pg_temp.find(1, 0.2), pg_temp.find(2, 0.3, question => true)])) $$, 'three finds are published');
reset role;
select is(pg_temp.marks(1301), 'proposed 2, to_attribute 1', 'two proposals and a question');
select is(array[pg_temp.summary(1301, 'quantity'), pg_temp.summary(1301, 'state')], array[null, 'to_check'], 'nothing is counted');
select results_eq($$ select distinct method, method_version, source_ref, subtype, generation, job_id from public.takeoff_count_mark_proposals where answer_id = pg_temp.fx(1301) $$,
  $$ select 'sheet_object', 'objets-v1', 'reading:' || pg_temp.fx(501) || ':vanne', 'Vanne', 1, pg_temp.fx(500) $$, 'each mark says which reading and which kind it comes from');
select results_eq($$ select gesture, page, after, actor_id from public.takeoff_count_mark_events where answer_id = pg_temp.fx(1301) $$,
  $$ select 'proposed', 1, jsonb_build_object('proposed', 3, 'object_reading', pg_temp.fx(501)), pg_temp.fx(1) $$, 'and the journal says who had them read');
set local role service_role;
select is(pg_temp.poste(301), '1301 r1 3 connus 3 à voir', 'the poste knows them, and they wait for a person');
select throws_ok($$ select pg_temp.publish(pg_temp.entry(1301, 0, array[pg_temp.find(0, 0.1)])) $$, '40001', 'TAKEOFF_OBJECTS_MARKS_CHANGED', 'a repeated click publishes once');
select lives_ok($$ select pg_temp.publish('[]') $$, 'nothing to publish changes nothing');
reset role;
select is(array[pg_temp.marks(1301), pg_temp.revision(1301)::text], array['proposed 2, to_attribute 1', '1'], 'still three marks');

-- 3. What a person does with a mark works on them, and the poste remembers it.
select lives_ok($$ select pg_temp.edit(1301, jsonb_build_array(pg_temp.gesture(1301, 'retain', 0.1), pg_temp.gesture(1301, 'remove', 0.2, '{"reason":"legend_or_detail"}'),
  pg_temp.gesture(1301, 'reattribute', 0.3, jsonb_build_object('to_answer_id', pg_temp.fx(1302)))), 1302) $$, 'one kept, one removed, one given to another poste');
select is(array[pg_temp.poste(301), pg_temp.poste(302)], array['1301 r2 3 connus', '1302 r1 1 connus'], 'none of them would be proposed again');
select lives_ok($$ select pg_temp.edit(1301, jsonb_build_array(pg_temp.gesture(1301, 'move', 0.1, '{"x":0.15,"y":0.5}') - 'answer_id')) $$, 'a mark is moved');
select is((select marks #> '{0,places}' from public.read_takeoff_object_postes(pg_temp.fx(501)) where item_id = pg_temp.fx(302)), '[{"x": 0.3, "y": 0.5}]', 'one place for a mark that did not move');
select ok(exists (select 1 from public.read_takeoff_object_postes(pg_temp.fx(501)) p, jsonb_array_elements(p.marks) m
  where p.item_id = pg_temp.fx(301) and m.value -> 'places' = '[{"x": 0.1, "y": 0.5}, {"x": 0.15, "y": 0.5}]'), 'one moved is known where it was read too');

-- 4. A poste verified, then decided, is left alone, unless the person asks.
select lives_ok($$ select pg_temp.edit(1301, jsonb_build_array(jsonb_build_object('op', 'verify', 'answer_id', pg_temp.fx(1301), 'pages', '[1]'::jsonb))) $$, 'the page is verified');
set local role service_role;
select is(array[pg_temp.poste(301), pg_temp.poste(301, 502)], array['1301 r4 verified 3 connus', '1301 r4 0 connus'], 'verified on this page only');
select throws_ok($$ select pg_temp.publish(pg_temp.entry(1301, 4, array[pg_temp.find(3, 0.4)])) $$, '40001', 'TAKEOFF_OBJECTS_MARKS_CHANGED', 'a verified page is left alone');
select lives_ok($$ select pg_temp.publish(pg_temp.entry(1301, 4, array[pg_temp.find(3, 0.4)], true)) $$, 'unless the person asks');
reset role;
select is(array[pg_temp.marks(1301), pg_temp.summary(1301, 'state')], array['proposed 1, removed 2, retained 1', 'to_verify_again'], 'the page is then to verify again');
create function pg_temp.decide(kind text, marks_revision integer default null) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  delete from public.takeoff_item_answer_decisions where answer_id = pg_temp.fx(1301);
  insert into public.takeoff_item_answer_decisions (answer_id, tenant_id, project_id, item_id, plan_logical_id, kind, reason, revision, actor_id, decided_at, command_id, marks_revision)
  values (pg_temp.fx(1301), pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(301), pg_temp.fx(100), kind, case when kind = 'set_aside' then 'out_of_scope' end, 1, pg_temp.fx(1), now(), pg_temp.fx(700), marks_revision);
  set local session_replication_role = origin;
end $$;
create function pg_temp.enter(quantity numeric, plan integer) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  delete from public.takeoff_item_entries where item_id = pg_temp.fx(301);
  insert into public.takeoff_item_entries (tenant_id, project_id, item_id, plan_logical_id, quantity, unit, category, included, revision, actor_id, entered_at, command_id)
  select pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(301), pg_temp.fx(plan), quantity, 'u', 'site_survey', true, 1, pg_temp.fx(1), now(), pg_temp.fx(700) where quantity > 0;
  set local session_replication_role = origin;
end $$;
create function pg_temp.held(item integer default 301) returns text language sql as $$ select held from public.read_takeoff_object_postes(pg_temp.fx(501)) where item_id = pg_temp.fx(item) $$;
create temp table held_when (n integer, was text, held text);
do $$ begin
  perform pg_temp.decide('set_aside'); insert into held_when values (1, 'set aside', pg_temp.held());
  perform pg_temp.decide('accepted', 5); insert into held_when values (2, 'accepted on these marks', pg_temp.held());
  perform pg_temp.decide('accepted', 4); insert into held_when values (3, 'accepted on marks that changed since', pg_temp.held());
  perform pg_temp.decide('none'); insert into held_when values (4, 'given back', pg_temp.held());
  perform pg_temp.enter(12, 100); insert into held_when values (5, 'a quantity entered on this plan', pg_temp.held());
  perform pg_temp.enter(12, null); insert into held_when values (6, 'on the whole poste', pg_temp.held());
  perform pg_temp.enter(12, 199); insert into held_when values (7, 'on another plan', pg_temp.held());
  perform pg_temp.enter(0, 100);
end $$;
select results_eq('select held from held_when order by n', $$ values ('decided'), ('decided'), (null), (null), ('decided'), ('decided'), (null) $$, 'what counts as decided');

-- 5. What the database refuses once its locks are held, with nothing written.
create temp table untouched as select pg_temp.marks(1301) as marks, pg_temp.revision(1301) as revision, (select count(*) from public.takeoff_count_marks where project_id = pg_temp.fx(20)) as total;
grant select on untouched to service_role;
create function pg_temp.with_change(change text, undo text, answers jsonb default pg_temp.entry(1301, 5, array[pg_temp.find(9, 0.9)]), actor integer default 1) returns text language plpgsql as $$
declare said text := 'published';
begin
  set local session_replication_role = replica;
  execute change;
  set local session_replication_role = origin;
  begin
    perform pg_temp.publish(answers, actor => actor);
  exception when others then said := sqlerrm;
  end;
  set local session_replication_role = replica;
  execute undo;
  set local session_replication_role = origin;
  return said;
end $$;
select is(pg_temp.with_change(change, undo), 'TAKEOFF_OBJECTS_' || refusal, why) from (values
  ($$ delete from private.takeoff_object_reading_activation where tenant_id = pg_temp.fx(10) $$, $$ insert into private.takeoff_object_reading_activation (tenant_id) values (pg_temp.fx(10)) $$, 'DISABLED', 'the switch turned off'),
  ($$ update public.tenant_memberships set role = 'viewer' where user_id = pg_temp.fx(1) and tenant_id = pg_temp.fx(10) $$, $$ update public.tenant_memberships set role = 'engineer' where user_id = pg_temp.fx(1) and tenant_id = pg_temp.fx(10) $$, 'FORBIDDEN', 'a member who may no longer write'),
  ($$ update public.estimate_projects set is_archived = true where id = pg_temp.fx(20) $$, $$ update public.estimate_projects set is_archived = false where id = pg_temp.fx(20) $$, 'FORBIDDEN', 'an archived affaire'),
  ($$ update public.takeoff_object_readings set state = 'reading', finished_at = null where id = pg_temp.fx(501) $$, $$ update public.takeoff_object_readings set state = 'done', finished_at = now() where id = pg_temp.fx(501) $$, 'RUNNING', 'a sheet still being read'),
  ($$ select pg_temp.link(302) $$, $$ select pg_temp.link(301) $$, 'BOOK_CHANGED', 'a kind that goes to another poste since'),
  ($$ select pg_temp.link(null) $$, $$ select pg_temp.link(301) $$, 'BOOK_CHANGED', 'a kind without a poste any more'),
  ($$ select pg_temp.answer(1399, 301, 2) $$, $$ delete from public.takeoff_item_answers where id = pg_temp.fx(1399) $$, 'MARKS_CHANGED', 'a plan read again since'),
  ($$ update public.takeoff_jobs set status = 'applied' where id = pg_temp.fx(500) $$, $$ update public.takeoff_jobs set status = 'completed' where id = pg_temp.fx(500) $$, 'MARKS_CHANGED', 'a plan sent to the estimate')) as t(change, undo, refusal, why);
select is(pg_temp.with_change('select 1', 'select 1', answers, actor), 'TAKEOFF_OBJECTS_' || refusal, why) from (values
  (pg_temp.entry(1301, 5, array[pg_temp.find(9, 0.9)]), 3, 'FORBIDDEN', 'a director'),
  (pg_temp.entry(1301, 5, array[pg_temp.find(9, 0.9)]), 5, 'FORBIDDEN', 'another company'),
  (pg_temp.entry(1301, 5, array[pg_temp.find(9, 0.9, 'lavabo')]), 1, 'BOOK_CHANGED', 'a kind of another poste'),
  (pg_temp.entry(1301, 5, array[pg_temp.find(9, 0.9, 'siphon')]), 1, 'BOOK_CHANGED', 'a kind that is not counted'),
  (pg_temp.entry(1303, 0, array[pg_temp.find(9, 0.9, 'tube')]), 1, 'MARKS_CHANGED', 'a poste that is not counted in pieces'),
  (pg_temp.entry(1311, 0, array[pg_temp.find(9, 0.9)]), 1, 'MARKS_CHANGED', 'a poste of another affaire'),
  (pg_temp.entry(1301, 5, array[pg_temp.find(8, 0.8)]) || pg_temp.entry(1302, 0, array[pg_temp.find(9, 0.9, 'lavabo')]), 1, 'MARKS_CHANGED', 'one poste of two that moved')) as t(answers, actor, refusal, why);
select results_eq('select * from untouched', $$ select pg_temp.marks(1301), pg_temp.revision(1301), (select count(*) from public.takeoff_count_marks where project_id = pg_temp.fx(20)) $$, 'nothing was written');
create temp table why_not (n integer, held text);
do $$ begin
  set local session_replication_role = replica;
  update public.takeoff_jobs set status = 'applied' where id = pg_temp.fx(500); insert into why_not values (1, pg_temp.held());
  update public.takeoff_jobs set status = 'processing' where id = pg_temp.fx(500); insert into why_not values (2, pg_temp.held());
  update public.takeoff_jobs set status = 'completed' where id = pg_temp.fx(500);
  update public.plan_files set metadata = '{"intake_cleanup_pending":"true"}' where id = pg_temp.fx(100); insert into why_not values (3, pg_temp.held());
  update public.plan_files set metadata = '{}' where id = pg_temp.fx(100);
  update public.takeoff_item_answers set searched_pages = '{2}' where id = pg_temp.fx(1301); insert into why_not values (4, pg_temp.held());
  update public.takeoff_item_answers set searched_pages = '{1,2}' where id = pg_temp.fx(1301);
  insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256, gesture_sha256, intent_key, created_by)
  values (pg_temp.fx(430), pg_temp.fx(10), pg_temp.fx(20), 2, 'proposal', '{}', 1, repeat('2', 64), repeat('b', 64), pg_temp.fx(2), pg_temp.fx(1)); insert into why_not values (5, pg_temp.held());
  delete from public.takeoff_list_revisions where id = pg_temp.fx(430);
  insert into why_not values (6, pg_temp.held());
end $$;
select results_eq('select held from why_not order by n', $$ values ('sent'), ('not_ready'), ('plan_replaced'), ('not_on_sheet'), ('poste_removed'), (null) $$, 'and each time the screen is told why, for a poste that an updated DPGF took out of the list too');

-- 6. The kind goes to another poste: what nobody decided follows it, what a person decided stays, and it may come back.
select pg_temp.link(304);
select is(pg_temp.poste(304), '- r0 not_on_sheet 3 connus 1 ailleurs', 'a poste added since has no answer on this plan');
set local session_replication_role = replica;
select pg_temp.answer(1304, 304);
set local session_replication_role = origin;
select is(pg_temp.poste(304), '1304 r0 3 connus 1 ailleurs', 'kept, refused and given away before: decided');
create temp table sealed as select pg_temp.seal(304) as seal, (pg_temp.elsewhere(304))[1] as mark;
grant select on sealed to service_role;
select pg_temp.decide('accepted', 5);
select is(pg_temp.poste(304), '1304 r0 3 connus', 'a poste accepted since keeps its marks');
select is(pg_temp.with_change('select 1', 'select 1', pg_temp.entry(1304, 0, moved => array(select mark from sealed), seal => (select seal from sealed))), 'TAKEOFF_OBJECTS_MARKS_CHANGED', 'and nothing takes them');
select is((select array[p.marks_revision::text, p.held] from public.takeoff_object_readings r, private.takeoff_object_poste(r, pg_temp.fx(301)) p where r.id = pg_temp.fx(503)), array['5', 'decided'],
  'so the acceptance still stands');
select pg_temp.decide('none');
-- What is tried here is undone, whatever it said.
create function pg_temp.tried(steps text[]) returns text language plpgsql as $$
declare
  step text;
  said text;
begin
  foreach step in array steps loop execute step into said; end loop;
  raise exception '%', said;
exception when others then return sqlerrm;
end $$;
create function pg_temp.gone(op text, more jsonb default '{}') returns void language sql as $$
  select pg_temp.edit(1301, jsonb_build_array(jsonb_build_object('op', op, 'answer_id', pg_temp.fx(1301),
    'mark_id', (select id from public.takeoff_count_marks where project_id = pg_temp.fx(20) and x = 0.15)) || more))
$$;
select is(pg_temp.tried(before || array[$$ select set_config('test.seal', pg_temp.seal(304), true) $$] || since
  || array[$$ select pg_temp.publish(pg_temp.entry(1304, 0, array[pg_temp.find(7, 0.8)], moved => array(select mark from sealed), seal => current_setting('test.seal')), 503, geometry => false) $$,
  $$ select concat_ws(' ', pg_temp.marks(1304), 'at', string_agg(m.x::text, ' ' order by m.x)) from public.takeoff_count_marks m join public.takeoff_count_mark_attributions t on t.mark_id = m.id where t.answer_id = pg_temp.fx(1304) $$]), said, why)
from (values ('{}'::text[], '{}'::text[], 'proposed 2 at 0.4 0.8', 'the mark arrives beside a new find'),
  (array[$$ select pg_temp.edit(1301, jsonb_build_array(pg_temp.gesture(1301, 'move', 0.4, '{"x":0.45,"y":0.5}') - 'answer_id')) $$], '{}', 'proposed 2 at 0.45 0.8', 'where the person moved it'),
  ('{}', array[$$ select pg_temp.edit(1301, jsonb_build_array(pg_temp.gesture(1301, 'move', 0.4, '{"x":0.45,"y":0.5}') - 'answer_id')) $$], 'TAKEOFF_OBJECTS_MARKS_CHANGED',
    'not when it moved since the finds were compared'),
  (array[$$ select pg_temp.gone('remove', '{"reason":"not_this_item"}') $$], array[$$ select pg_temp.gone('restore') $$], 'TAKEOFF_OBJECTS_MARKS_CHANGED',
    'nor when another object was put back on the former poste')) as t(before, since, said, why);
set local role service_role;
select lives_ok($$ select pg_temp.publish(pg_temp.entry(1304, 0, moved => pg_temp.elsewhere(304)), 503, geometry => false) $$, 'a later reading, which did not see it, publishes it on the new poste');
reset role;
select is(array[pg_temp.marks(1301), pg_temp.marks(1304), pg_temp.revision(1301)::text], array['removed 2, retained 1', 'proposed 1', '6'], 'one object, one poste');
select is(pg_temp.tried(array[$$ select pg_temp.edit(1304, jsonb_build_array(pg_temp.gesture(1304, 'move', 0.4, '{"x":0.42,"y":0.5}') - 'answer_id')) $$,
  $$ select concat_ws(' ', pg_temp.revision(1301), pg_temp.revision(1304)) $$]), '6 2', 'moved there, it is the matter of its new poste alone');
select is((select reason_code from public.takeoff_count_mark_events where answer_id = pg_temp.fx(1301) and revision = 6), 'reattributed', 'and the journal of the first one says where it went');
select is((select source_ref from public.takeoff_count_mark_proposals where answer_id = pg_temp.fx(1304)), 'reading:' || pg_temp.fx(501) || ':vanne', 'the find is still of the reading that saw it');
select pg_temp.link(301);
select is(pg_temp.poste(301), '1301 r6 3 connus 1 ailleurs', 'back: what the person decided is known, not what followed the kind');
set local role service_role;
select lives_ok($$ select pg_temp.publish(pg_temp.entry(1301, 6, moved => pg_temp.elsewhere(301))) $$, 'the mark comes back');
reset role;
select is(array[pg_temp.marks(1301), pg_temp.marks(1304)], array['proposed 1, removed 2, retained 1', null], 'on one poste at a time');
select is(pg_temp.tried(array[$$ select pg_temp.publish(pg_temp.entry(1302, pg_temp.revision(1302), array[pg_temp.find(5, 0.4, 'lavabo')])) $$, 'select pg_temp.link(302, 301)',
  $$ select pg_temp.publish(pg_temp.entry(1301, pg_temp.revision(1301), moved => pg_temp.elsewhere(301))
    || pg_temp.entry(1302, pg_temp.revision(1302), moved => pg_temp.elsewhere(302))) $$,
  $$ select concat_ws(' / ', pg_temp.marks(1301), pg_temp.marks(1302), (select string_agg(distinct split_part(q.source_ref, ':', 3), ' ') from public.takeoff_count_mark_proposals q
    join public.takeoff_count_mark_attributions t on t.mark_id = q.mark_id and t.answer_id = q.answer_id where q.answer_id = pg_temp.fx(1301) and t.state = 'proposed'), (select string_agg(coalesce(m.value ->> 'kinds', 'toutes'), ' ' order by m.value ->> 'kinds')
    from public.read_takeoff_object_postes(pg_temp.fx(501)) p, jsonb_array_elements(p.marks) m where p.item_id = pg_temp.fx(301))) $$]),
  'proposed 1, removed 2, retained 1 / proposed 1, retained 1 / lavabo / ["vanne"] ["vanne"] ["vanne"] toutes',
  'two kinds swap their postes in one publication, and what was decided of the one that left hides nothing of the other');

-- 7. The plan is read again: the new answer starts without marks, and what a person refused does not come back.
set local session_replication_role = replica;
select pg_temp.answer(1398, 301, 2);
set local session_replication_role = origin;
select is(pg_temp.poste(301), '1398 r0 2 connus', 'the legend and the object of another poste are still known, not the one that was kept');
select pg_temp.link(304);
select is(pg_temp.poste(304), '1304 r2 2 connus', 'and on the poste the kind goes to after that');
select pg_temp.link(301);
-- A later reading of the plan waits on it, to be examined.
insert into public.takeoff_count_marks (id, tenant_id, project_id, page_id, origin, x, y, position_revision, created_job_id)
select pg_temp.fx(801), pg_temp.fx(10), pg_temp.fx(20), id, 'machine', 0.7, 0.5, 1, pg_temp.fx(500) from public.takeoff_count_pages where project_id = pg_temp.fx(20) and page = 1;
insert into public.takeoff_count_mark_proposals (tenant_id, project_id, mark_id, page_id, answer_id, job_id, generation, source_key, method, method_version, proposed_state, x, y)
select tenant_id, project_id, id, page_id, pg_temp.fx(1398), pg_temp.fx(510), 2, 'attente', 'vector', '1', 'proposed', x, y from public.takeoff_count_marks where id = pg_temp.fx(801);
select is(pg_temp.poste(301), '1398 r0 3 connus', 'a mark still to be examined is known too');

select * from finish();
rollback;
