-- What a sheet asks its members and what they answer (20261224041620_takeoff_vector_questions.sql): one answer for one
-- convention on every sheet that draws it, a network or « Ce n'est pas du tuyau ». Ways it could leak or drift, written
-- before the fixtures:
-- - a client writes an answer or the questions directly, or anonymous reads one;
-- - an engineer of another affaire, a member of another company, or one whose active company is another, answers;
-- - a job still being read, a page of another job, or a sheet gone since, takes an answer, or leaves half of one;
-- - a retry writes a second row, or an answer, or a colour said from its line, covers another member's word unseen;
-- - a convention drawn with more pens than a page takes can never be answered;
-- - a reader that knows networks only (the deployed one) meets « autre », or cannot say a colour any more on that sheet;
-- - reopening a question deletes who answered it and when.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

select is(has_table_privilege('anon', 'public.takeoff_vector_dismissals', 'SELECT'), false, 'anonymous cannot read what is no pipe');
select is(has_table_privilege('authenticated', 'public.takeoff_vector_dismissals', 'SELECT'), true, 'members read it through RLS');
select is(has_table_privilege('authenticated', 'public.takeoff_vector_dismissals', 'INSERT, UPDATE, DELETE'), false, 'and never write it');
select is(has_table_privilege('authenticated', 'public.takeoff_vector_pages', 'INSERT, UPDATE, DELETE'), false, 'nor what a sheet asks');
select is(has_function_privilege(role, 'public.answer_takeoff_vector_question(uuid,uuid,uuid,text,text,jsonb)', 'EXECUTE'), role = 'service_role',
  format('%s and the answer command', role)) from unnest(array['anon', 'authenticated', 'service_role']) as role;

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('7e000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Company 101: engineer 1 owns the affaire, engineer 2 another one, administrator 4. Company 102: engineer 3.
insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.id(n), 'questions-' || n || '@example.test', '{}'::jsonb from generate_series(1, 4) n;
update public.tenant_memberships set is_default = false where user_id::text like '7e000000-%';
insert into public.tenants(id, name, slug) values
(pg_temp.id(101), 'Questions fixture', 'questions-fixture'), (pg_temp.id(102), 'Foreign questions fixture', 'questions-foreign');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default, created_at) values
(pg_temp.id(101), pg_temp.id(1), 'engineer', true, '2020-01-01'), (pg_temp.id(101), pg_temp.id(2), 'engineer', true, '2020-01-01'),
(pg_temp.id(102), pg_temp.id(3), 'engineer', true, '2020-01-01'), (pg_temp.id(101), pg_temp.id(4), 'admin', true, '2020-01-01');
insert into public.estimate_projects(id, tenant_id, user_id, name) values
(pg_temp.id(201), pg_temp.id(101), pg_temp.id(1), 'Affaire fictive'), (pg_temp.id(202), pg_temp.id(101), pg_temp.id(2), 'Autre affaire');
insert into public.plan_sets(id, tenant_id, project_id, name) values (pg_temp.id(301), pg_temp.id(101), pg_temp.id(201), 'Plans fictifs');
insert into public.plan_files(id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.id(n), pg_temp.id(101), pg_temp.id(301), n || '.pdf', concat_ws('/', pg_temp.id(101), pg_temp.id(301), pg_temp.id(n), n || '.pdf'), 'application/pdf', 8, 3
from generate_series(302, 303) n;
set local session_replication_role = replica;
insert into public.takeoff_jobs(id, tenant_id, project_id, plan_set_id, level, status, created_by, source_file_path)
select pg_temp.id(job), pg_temp.id(101), pg_temp.id(201), pg_temp.id(301), 'C', status::public.takeoff_job_status, pg_temp.id(1), 'fictif.pdf'
from (values (401, 'completed'), (402, 'processing'), (403, 'applied')) as jobs(job, status);
set local session_replication_role = origin;
insert into public.takeoff_results(id, tenant_id, job_id) select pg_temp.id(n + 100), pg_temp.id(101), pg_temp.id(n) from generate_series(401, 403) n;
-- Three sheets of the first reading, one without a verified scale; the first again in a job still read and in a sent one.
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_page, reading, schema_version)
select pg_temp.id(page), pg_temp.id(101), pg_temp.id(job), pg_temp.id(job + 100), pg_temp.id(302), source, reading::jsonb, 1
from (values (601, 401, 1, '{"scale":{"status":"verified"}}'), (602, 401, 2, '{"scale":{"status":"unverified"}}'), (603, 401, 3, '{"scale":{"status":"zoned"}}'),
  (611, 402, 1, '{"scale":{"status":"verified"}}'), (621, 403, 1, '{"scale":{"status":"verified"}}')) as pages(page, job, source, reading);

-- The strokes and questions of a sheet: the worker's to write, within the row's limit; its members' to read.
set local role service_role;
with written as (update public.takeoff_vector_pages set questions = '{"version":1}' where job_id = pg_temp.id(401) and source_page = 1 returning id)
select is((select count(*) from written), 1::bigint, 'the worker writes what a sheet asks');
reset role;
select throws_ok($$ update public.takeoff_vector_pages set questions = '[]' where id = '7e000000-0000-4000-8000-000000000601' $$, '23514', null, 'an object only');
select throws_ok($$ update public.takeoff_vector_pages set questions = jsonb_build_object('x', repeat('x', 524288)) where id = '7e000000-0000-4000-8000-000000000601' $$,
  '23514', null, 'within its limit');

create function pg_temp.targets(pens text[], variadic pages integer[]) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('page', pg_temp.id(page), 'groups', to_jsonb(pens))) from unnest(pages) page
$$;
-- What an answer changed; or its refusal, with the sheet it names.
create function pg_temp.answer(actor integer, answer text, seen text, targets jsonb, job integer default 401, tenant integer default 101) returns text language plpgsql as $$
declare
  about text;
begin
  return coalesce(public.answer_takeoff_vector_question(pg_temp.id(tenant), pg_temp.id(job), pg_temp.id(actor), answer, seen, targets) ->> 'changed', 'refused');
exception when others then
  get stacked diagnostics about = pg_exception_detail;
  return sqlerrm || case when about = '' then '' else ' ' || right(about, 3) end;
end
$$;
create function pg_temp.said() returns text language sql as $$
  select coalesce(string_agg(source_page || ' ' || split_part(group_id, '|', 1) || ' ' || network, ', ' order by source_page, group_id), '')
  from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.id(302) and removed_at is null
$$;
create temporary table pens as select array['c:#c000c0|w:0.5|d:', 'c:#c000c0|w:1|d:'] as magenta, array['c:#00a040|w:0.5|d:'] as green;

select is(pg_temp.answer(2, 'EF', null, pg_temp.targets((select magenta from pens), 601)), 'refused', 'an engineer of another affaire does not answer');
select is(pg_temp.answer(3, 'EF', null, pg_temp.targets((select magenta from pens), 601)), 'refused', 'nor a member of another company');
select is(pg_temp.answer(3, 'EF', null, pg_temp.targets((select magenta from pens), 601), tenant => 102), 'refused', 'even from their own');
select is(pg_temp.answer(1, 'EF', null, pg_temp.targets((select magenta from pens), 611), job => 402), 'refused', 'a job still being read takes no answer');
select is(pg_temp.answer(1, 'EF', null, pg_temp.targets((select magenta from pens), 601, 621)), 'TAKEOFF_VECTOR_QUESTION_RELOAD', 'a sheet of another reading refuses them all');
select is(pg_temp.answer(1, 'EF', null, pg_temp.targets((select magenta from pens), 601, 999)), 'TAKEOFF_VECTOR_QUESTION_RELOAD', 'as does a sheet gone since');
select is(pg_temp.answer(1, 'EAU', null, pg_temp.targets((select magenta from pens), 601)) like '%network_check%', true, 'a word outside the vocabulary is refused');
select is(pg_temp.answer(1, 'EF', null, '[{"page":"7e000000-0000-4000-8000-000000000601","groups":["c:#c000c0|w:0.5|d:","magenta"]}]') like '%group_id_check%', true, 'so is a pen the reading cannot name');
select is(pg_temp.answer(1, 'EF', null, '[]'), 'TAKEOFF_VECTOR_QUESTION_TARGETS', 'and an answer about nothing');
select is(pg_temp.said(), '', 'nothing was written by any of them');

-- One convention on three sheets, whatever their scale; twice the same answer writes nothing more.
select is(pg_temp.answer(1, 'EF', null, pg_temp.targets((select magenta from pens), 603, 601, 602)), '6', 'one answer, two pens on three sheets');
select is(pg_temp.said(), '1 c:#c000c0 EF, 1 c:#c000c0 EF, 2 c:#c000c0 EF, 2 c:#c000c0 EF, 3 c:#c000c0 EF, 3 c:#c000c0 EF', 'kept sheet by sheet');
select is(pg_temp.answer(1, 'EF', null, pg_temp.targets((select magenta from pens), 601, 602, 603)), '0', 'a retry changes nothing');
select is((select count(*) from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.id(302)), 6::bigint, 'and writes no row');
select is((select array_agg(distinct created_by) from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.id(302)), array[pg_temp.id(1)], 'under its author''s name');

-- What another member said since is never covered: the whole answer waits.
select is(pg_temp.answer(4, 'EU', null, pg_temp.targets((select green from pens), 602)), '1', 'an administrator answers one sheet');
select is(pg_temp.answer(1, 'autre', null, pg_temp.targets((select green from pens), 601, 602, 603)), 'TAKEOFF_VECTOR_QUESTION_CHANGED 602', 'the refusal names the sheet');
select is(pg_temp.said() like '%00a040 autre%', false, 'and writes no part of the answer');
select is(pg_temp.answer(1, 'autre', 'EU', pg_temp.targets((select green from pens), 602)), '1', 'seen, it is replaced');
select is(pg_temp.answer(1, 'autre', null, pg_temp.targets((select green from pens), 601, 602, 603)), '2', 'the sheets that already say it are left as they are');
select is((select removed_by from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.id(302) and network = 'EU'), pg_temp.id(1), 'what was replaced stays, with who replaced it');

-- The deployed readers know networks only.
select is((select count(*) from public.takeoff_vector_correspondences where plan_file_id = pg_temp.id(302) and network = 'autre'), 0::bigint, 'the networks'' view never says « autre »');
select is((select string_agg(source_page::text, ' ' order by source_page) from public.takeoff_vector_dismissals where plan_file_id = pg_temp.id(302) and removed_at is null), '1 2 3', 'which has its own');
create function pg_temp.networks() returns uuid[] language sql as $$
  select coalesce(array_agg(id), '{}') from public.takeoff_vector_correspondences where plan_file_id = pg_temp.id(302) and source_page = 1 and removed_at is null
$$;
create function pg_temp.colour(pen text, network text, kept uuid[]) returns text language plpgsql as $$
begin
  return coalesce(public.save_takeoff_vector_correspondence(pg_temp.id(101), pg_temp.id(401), pg_temp.id(601), pg_temp.id(1), pen, network, kept) ->> 'network', 'refused');
exception when others then return sqlerrm; end
$$;
select is(pg_temp.colour('c:#0000ff|w:1|d:', 'ECS', pg_temp.networks()), 'ECS', 'a colour is still said beside a pen that is no pipe, by a server that does not know of it');
select is(pg_temp.colour('c:#0000ff|w:2|d:', 'ECS', '{}'), 'TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED', 'a length read without a network of the page is still refused');
select is(pg_temp.colour('c:#0000ff|w:2|d:', 'ECS', pg_temp.networks() || pg_temp.id(999)), 'TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED', 'as is one read with a word withdrawn since');
select is(pg_temp.colour('c:#0000ff|w:2|d:', 'autre', pg_temp.networks()), 'TAKEOFF_VECTOR_CORRESPONDENCE_NETWORK', 'no colour is said « autre » with a length');
select is(pg_temp.colour('c:#00a040|w:0.5|d:', 'EP', pg_temp.networks()), 'TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED', 'naming a pen a member said to be no pipe, unseen, is refused');
select is((select count(*) from public.takeoff_vector_dismissals where plan_file_id = pg_temp.id(302) and source_page = 1 and removed_at is null), 1::bigint, 'and leaves that word');
select is(pg_temp.colour('c:#00a040|w:0.5|d:', 'EP', pg_temp.networks() || array(select id from public.takeoff_vector_dismissals where plan_file_id = pg_temp.id(302) and source_page = 1 and removed_at is null)),
  'EP', 'seen, it is replaced');
select is(pg_temp.colour('c:#00a040|w:0.5|d:', 'EF', pg_temp.networks()), 'TAKEOFF_VECTOR_CORRESPONDENCE_TAKEN', 'a network is still withdrawn before another');

-- Reopening a question withdraws the answer and keeps its history; a sent takeoff answers too, for its next reading.
select is(pg_temp.answer(1, null, 'EF', pg_temp.targets((select magenta from pens), 601, 602, 603)), '6', 'the question is open again');
select is(pg_temp.answer(1, null, 'EF', pg_temp.targets((select magenta from pens), 601, 602, 603)), '0', 'once');
select is((select count(*) from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.id(302) and network = 'EF' and removed_by = pg_temp.id(1)), 6::bigint, 'its rows stay, stamped');
select is(pg_temp.answer(1, 'EF', null, pg_temp.targets((select magenta from pens), 621), job => 403), '2', 'a sent takeoff takes an answer');
select is((select vector_page_id from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.id(302) and network = 'EF' and removed_at is null limit 1), pg_temp.id(621), 'said on its own reading');
select is(pg_temp.answer(1, 'autre', 'EF', pg_temp.targets((select magenta from pens), 601)), '2', 'and every reading of the sheet shares it');

-- One convention of many pens is answered whole; a thousand networks a sheet, what is no pipe not counted.
create temporary table many as select array_agg('c:#10' || lpad(to_hex(n), 4, '0') || '|w:1|d:' order by n) as pens from generate_series(1, 999) n;
select is(pg_temp.answer(1, 'EU', null, pg_temp.targets((select pens[1:60] from many), 601)), '60', 'sixty pens of one convention take a network');
select is(pg_temp.answer(1, 'EU', null, pg_temp.targets((select pens[61:998] from many), 601)), '938', 'the sheet takes a thousand networks');
select is(pg_temp.answer(1, 'EU', null, pg_temp.targets((select pens[999:999] from many), 603, 601)), 'TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT 601', 'one more refuses the whole answer and names its sheet');
select is(pg_temp.said() like '%3 c:#1003e7%', false, 'the other sheet took nothing');
select is(pg_temp.answer(1, 'autre', null, pg_temp.targets((select pens[999:999] from many), 603, 601)), '2', 'what is no pipe is still said there');

-- Reading: the affaire's own company only, and while it is active.
create function pg_temp.reads(actor integer) returns bigint language plpgsql as $$
declare
  seen bigint;
begin
  perform set_config('request.jwt.claim.sub', pg_temp.id(actor)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(actor))::text, true);
  set local role authenticated;
  select count(*) into seen from public.takeoff_vector_dismissals;
  reset role;
  return seen;
end
$$;
select ok(pg_temp.reads(1) > 0, 'the affaire''s engineer reads what is no pipe');
select is(pg_temp.reads(3), 0::bigint, 'another company reads nothing');
update public.tenant_memberships set is_default = false where user_id = pg_temp.id(1);
insert into public.tenant_memberships(tenant_id, user_id, role, is_default) values (pg_temp.id(102), pg_temp.id(1), 'admin', true);
select is(pg_temp.reads(1), 0::bigint, 'a member of two companies reads none of the inactive one''s');
select is(pg_temp.answer(1, 'EF', null, pg_temp.targets((select pens[999:999] from many), 602)), 'refused', 'nor answers there');

-- An archived affaire takes no answer, and a plan file gone since refuses it.
update public.estimate_projects set is_archived = true where id = pg_temp.id(201);
select is(pg_temp.answer(4, 'EF', null, pg_temp.targets((select pens[999:999] from many), 602)), 'refused', 'an archived affaire takes no answer');
update public.estimate_projects set is_archived = false where id = pg_temp.id(201);
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_page, reading, schema_version)
values (pg_temp.id(631), pg_temp.id(101), pg_temp.id(401), pg_temp.id(501), pg_temp.id(303), 1, '{"scale":{"status":"verified"}}', 1);
delete from public.plan_files where id = pg_temp.id(303);
select is(pg_temp.answer(4, 'EF', null, pg_temp.targets((select pens[999:999] from many), 602, 631)), 'TAKEOFF_VECTOR_QUESTION_RELOAD', 'a sheet whose plan file is gone refuses them all');

select * from finish();
rollback;
