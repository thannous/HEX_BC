-- « Cette couleur est l’EF »: a takeoff operator keeps which network one pen draws on one page of a plan file, said on
-- a reading of it and read by every later reading of that plan page. Ways it could leak or drift, written before the
-- fixtures:
-- - a client writes a correspondence directly, or anonymous reads one;
-- - an engineer of another affaire, a member of another company, or a member whose active company is another, keeps
--   or reads one;
-- - a page whose scale is not verified, a job not completed, or a page of another job takes one;
-- - a retry writes a second row, or a pen takes two networks at once;
-- - withdrawing deletes the row (its author and time are lost), or another company's row can be withdrawn;
-- - a page takes more than 1,000 pens;
-- - a page whose plan file was deleted takes one (a foreign key error instead of a refusal);
-- - a later reading of the plan page does not see it, or another page of the file does; a save from the later reading
--   ignores it; clearing the reading it was said on loses it.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'takeoff_internal.vector_correspondences'::regclass),
  'correspondences force RLS');
select is(has_table_privilege('anon', 'public.takeoff_vector_correspondences', 'SELECT'), false, 'anonymous cannot read correspondences');
select is(has_table_privilege('authenticated', 'public.takeoff_vector_correspondences', 'SELECT'), true, 'members read correspondences through RLS');
select is(has_table_privilege('authenticated', 'takeoff_internal.vector_correspondences', privilege), false,
  format('authenticated has no %s on the correspondences', privilege))
from (values ('INSERT'), ('UPDATE'), ('DELETE')) as privileges(privilege);
select is(has_table_privilege('service_role', 'takeoff_internal.vector_correspondences', 'DELETE'), false,
  'not even the server deletes a correspondence');
select is(has_function_privilege('authenticated', 'public.save_takeoff_vector_correspondence(uuid,uuid,uuid,uuid,text,text,uuid[])', 'EXECUTE'),
  false, 'a client cannot call the save command');
select is(has_function_privilege('authenticated', 'public.remove_takeoff_vector_correspondence(uuid,uuid,uuid,uuid,uuid)', 'EXECUTE'),
  false, 'a client cannot call the withdraw command');

create function pg_temp.id(n integer) returns uuid language sql immutable as $$
  select ('7f000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- Company A: engineer 1 owns the affaire, engineer 2 owns another. Company B: engineer 3.
insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.id(n), 'correspondences-' || n || '@example.test', '{}'::jsonb from generate_series(1, 4) n;
update public.tenant_memberships set is_default = false where user_id::text like '7f000000-%';
insert into public.tenants(id, name, slug) values
(pg_temp.id(101), 'Correspondence fixture', 'correspondence-fixture'),
(pg_temp.id(102), 'Foreign correspondence fixture', 'correspondence-foreign');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default, created_at) values
(pg_temp.id(101), pg_temp.id(1), 'engineer', true, '2020-01-01'),
(pg_temp.id(101), pg_temp.id(2), 'engineer', true, '2020-01-01'),
(pg_temp.id(102), pg_temp.id(3), 'engineer', true, '2020-01-01');
insert into public.estimate_projects(id, tenant_id, user_id, name) values
(pg_temp.id(201), pg_temp.id(101), pg_temp.id(1), 'Affaire fictive'),
(pg_temp.id(202), pg_temp.id(101), pg_temp.id(2), 'Autre affaire');
insert into public.plan_sets(id, tenant_id, project_id, name) values (pg_temp.id(801), pg_temp.id(101), pg_temp.id(201), 'Plans fictifs');
insert into public.plan_files(id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
values (pg_temp.id(802), pg_temp.id(101), pg_temp.id(801), 'cvc.pdf',
  concat_ws('/', pg_temp.id(101), pg_temp.id(801), pg_temp.id(802), 'cvc.pdf'), 'application/pdf', 8, 2);
set local session_replication_role = replica;
insert into public.takeoff_jobs(id, tenant_id, project_id, plan_set_id, level, status, created_by, source_file_path)
select pg_temp.id(job), pg_temp.id(101), pg_temp.id(201), pg_temp.id(801), 'C', status::public.takeoff_job_status, pg_temp.id(1),
  concat_ws('/', pg_temp.id(101), pg_temp.id(801), pg_temp.id(802), 'cvc.pdf')
from (values (803, 'completed'), (813, 'processing'), (823, 'completed')) as jobs(job, status);
set local session_replication_role = origin;
insert into public.takeoff_results(id, tenant_id, job_id) values
(pg_temp.id(804), pg_temp.id(101), pg_temp.id(803)), (pg_temp.id(814), pg_temp.id(101), pg_temp.id(813)),
(pg_temp.id(824), pg_temp.id(101), pg_temp.id(823));
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_page, reading, schema_version) values
(pg_temp.id(805), pg_temp.id(101), pg_temp.id(803), pg_temp.id(804), pg_temp.id(802), 1, '{"scale":{"status":"calibrated"}}', 1),
(pg_temp.id(806), pg_temp.id(101), pg_temp.id(803), pg_temp.id(804), pg_temp.id(802), 2, '{"scale":{"status":"unverified"}}', 1),
(pg_temp.id(815), pg_temp.id(101), pg_temp.id(813), pg_temp.id(814), pg_temp.id(802), 1, '{"scale":{"status":"verified"}}', 1),
(pg_temp.id(807), pg_temp.id(101), pg_temp.id(803), pg_temp.id(804), pg_temp.id(802), 3, '{"scale":{"status":"zoned"}}', 1),
-- A later reading of the same plan file (job 823): page 1 again, and page 2 now calibrated.
(pg_temp.id(825), pg_temp.id(101), pg_temp.id(823), pg_temp.id(824), pg_temp.id(802), 1, '{"scale":{"status":"verified"}}', 1),
(pg_temp.id(826), pg_temp.id(101), pg_temp.id(823), pg_temp.id(824), pg_temp.id(802), 2, '{"scale":{"status":"calibrated"}}', 1);

-- The plan page's kept rows as the server reads them before a save (the length it shows is read with exactly these).
create function pg_temp.kept(page integer default 805) returns uuid[] language sql as $$
  select coalesce(array_agg(c.id), '{}') from takeoff_internal.vector_correspondences c
  join public.takeoff_vector_pages p on p.id = pg_temp.id(page)
  where c.plan_file_id = p.plan_file_id and c.source_page = p.source_page and c.removed_at is null
$$;
-- Every row of the plan file's first page, withdrawn or not.
create function pg_temp.rows() returns bigint language sql as $$
  select count(*) from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.id(802) and source_page = 1
$$;

create function pg_temp.say(actor integer, pen text, network text, page integer default 805, job integer default 803,
  tenant integer default 101) returns jsonb language sql as $$
  select public.save_takeoff_vector_correspondence(pg_temp.id(tenant), pg_temp.id(job), pg_temp.id(page), pg_temp.id(actor), pen, network,
    pg_temp.kept(page))
$$;

select is(pg_temp.say(2, 'c:#0000ff|w:0.7|d:', 'EF'), null::jsonb, 'an engineer of another affaire cannot say a pen');
select is(pg_temp.say(3, 'c:#0000ff|w:0.7|d:', 'EF', tenant => 102), null::jsonb, 'a member of another company cannot say a pen');
select is(pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'EF', page => 806), null::jsonb, 'a page whose scale is not verified takes no pen');
select is(pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'EF', page => 815, job => 813), null::jsonb, 'a job still being read takes no pen');
select is(pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'EF', page => 815), null::jsonb, 'a page of another job takes no pen');
select is(pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'EF', page => 807), null::jsonb, 'a page of several printed views takes no pen');
select throws_ok($$ select pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'EAU') $$, '23514', null, 'a network outside the vocabulary is refused');
select throws_ok($$ select pg_temp.say(1, 'bleu', 'EF') $$, '23514', null, 'a pen is a reading group id');

create temporary table said as select pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'EF') as row;
select is((select row ->> 'network' from said), 'EF', 'the affaire''s engineer says the blue pen is EF');
select is((select row ->> 'created_by' from said), pg_temp.id(1)::text, 'the row names its author');
select is(pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'EF') ->> 'id', (select row ->> 'id' from said), 'a retry answers the same row');
select throws_ok($$ select pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'ECS') $$, '23505', 'TAKEOFF_VECTOR_CORRESPONDENCE_TAKEN',
  'a pen takes one network at a time');
select is(pg_temp.rows(), 1::bigint, 'one row survives the retry');
select is((select tenant_id from takeoff_internal.vector_correspondences where vector_page_id = pg_temp.id(805)), pg_temp.id(101),
  'the row belongs to the active company');
select is((select vector_page_id from takeoff_internal.vector_correspondences where id = (select (row ->> 'id')::uuid from said)),
  pg_temp.id(805), 'the row names the reading it was said on');
select throws_ok($$ select public.save_takeoff_vector_correspondence('7f000000-0000-4000-8000-000000000101',
  '7f000000-0000-4000-8000-000000000803', '7f000000-0000-4000-8000-000000000805', '7f000000-0000-4000-8000-000000000001',
  'c:#00ff00|w:1|d:', 'EU', '{}') $$, '40001', 'TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED',
  'a length read before another pen was kept on the page is not saved');

-- A later reading of the same plan page reads the pen; another page of the file does not.
select is(pg_temp.kept(825), pg_temp.kept(805), 'a later reading of the plan page reads its kept pen');
select is(pg_temp.kept(826), '{}'::uuid[], 'another page of the plan file reads none');
select throws_ok($$ select public.save_takeoff_vector_correspondence('7f000000-0000-4000-8000-000000000101',
  '7f000000-0000-4000-8000-000000000823', '7f000000-0000-4000-8000-000000000825', '7f000000-0000-4000-8000-000000000001',
  'c:#00ff00|w:1|d:', 'EU', '{}') $$, '40001', 'TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED',
  'a later reading''s length read without the plan page''s pen is not saved');
select throws_ok($$ select pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'ECS', page => 825, job => 823) $$, '23505',
  'TAKEOFF_VECTOR_CORRESPONDENCE_TAKEN', 'a later reading cannot give the pen another network while it is kept');

-- Reading: the author, as their company's member; never another company, nor this one while another is active.
select set_config('request.jwt.claim.sub', pg_temp.id(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(1))::text, true);
set local role authenticated;
select is((select count(*) from public.takeoff_vector_correspondences), 1::bigint, 'the affaire''s engineer reads the page''s correspondence');
select throws_ok($$ insert into takeoff_internal.vector_correspondences(tenant_id, plan_file_id, source_page, group_id, network,
    created_by)
  values ('7f000000-0000-4000-8000-000000000101', '7f000000-0000-4000-8000-000000000802', 1, 'c:#ff0000|w:1|d:', 'EU',
    '7f000000-0000-4000-8000-000000000001') $$, '42501', null, 'a client cannot write a correspondence');
reset role;
select set_config('request.jwt.claim.sub', pg_temp.id(3)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(3))::text, true);
set local role authenticated;
select is((select count(*) from public.takeoff_vector_correspondences), 0::bigint, 'another company reads nothing');
reset role;

-- Withdrawing stamps the row and keeps it; another company cannot withdraw it; the pen can then be said again.
select throws_ok(format('select public.remove_takeoff_vector_correspondence(%L, %L, %L, %L, %L)', pg_temp.id(102), pg_temp.id(803),
  pg_temp.id(805), pg_temp.id(3), (select row ->> 'id' from said)), '42501', 'TAKEOFF_VECTOR_CORRESPONDENCE_REFUSED',
  'another company cannot withdraw it');
select throws_ok(format('select public.remove_takeoff_vector_correspondence(%L, %L, %L, %L, %L)', pg_temp.id(101), pg_temp.id(803),
  pg_temp.id(805), pg_temp.id(2), (select row ->> 'id' from said)), '42501', 'TAKEOFF_VECTOR_CORRESPONDENCE_REFUSED',
  'an engineer of another affaire cannot withdraw it');
select is(public.remove_takeoff_vector_correspondence(pg_temp.id(101), pg_temp.id(803), pg_temp.id(805), pg_temp.id(1),
  pg_temp.id(999)), null::jsonb, 'a row not of the page answers nothing');
select is(public.remove_takeoff_vector_correspondence(pg_temp.id(101), pg_temp.id(823), pg_temp.id(826), pg_temp.id(1),
  (select (row ->> 'id')::uuid from said)), null::jsonb, 'another page of the plan file cannot withdraw it');
select ok(public.remove_takeoff_vector_correspondence(pg_temp.id(101), pg_temp.id(823), pg_temp.id(825), pg_temp.id(1),
  (select (row ->> 'id')::uuid from said)) ->> 'removed_at' is not null, 'the affaire''s engineer withdraws it from a later reading');
select is(pg_temp.kept(805), '{}'::uuid[], 'the reading it was said on no longer reads it');
select is((select removed_by from takeoff_internal.vector_correspondences where id = (select (row ->> 'id')::uuid from said)),
  pg_temp.id(1), 'the withdrawn row keeps who withdrew it');
select ok(public.remove_takeoff_vector_correspondence(pg_temp.id(101), pg_temp.id(803), pg_temp.id(805), pg_temp.id(1),
  (select (row ->> 'id')::uuid from said)) ->> 'removed_at' is not null, 'a second withdrawal answers the row as it is');
select is(pg_temp.say(1, 'c:#0000ff|w:0.7|d:', 'ECS') ->> 'network', 'ECS', 'the pen can be said again once withdrawn');
select is(pg_temp.rows(), 2::bigint, 'the history keeps both rows');
select is(pg_temp.say(1, 'c:#ff8080|w:0.7|d:', 'EUH') ->> 'network', 'EUH', 'a pen can be said EUH');
select is(pg_temp.say(1, 'c:#80ff80|w:0.7|d:', 'EUR') ->> 'network', 'EUR', 'a pen can be said EUR');

-- A page takes at most 1,000 pens at a time (20261224041620), beyond the forty of before.
insert into takeoff_internal.vector_correspondences(tenant_id, plan_file_id, source_page, vector_page_id, group_id, network, created_by)
select tenant_id, plan_file_id, source_page, vector_page_id, 'c:#00' || lpad(to_hex(n), 4, '0') || '|w:1|d:', 'EU', created_by
from generate_series(1, 996) n, (select * from takeoff_internal.vector_correspondences where vector_page_id = pg_temp.id(805) and removed_at is null limit 1) said;
select ok(pg_temp.say(1, 'c:#0003e5|w:1|d:', 'EU') is not null, 'a page takes 1,000 pens');
select throws_ok($$ select pg_temp.say(1, 'c:#abcdef|w:1|d:', 'EU') $$, '54000', 'TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT',
  'one more pen on the page is refused');

-- An administrator of the company says a pen on any affaire's page.
insert into public.tenant_memberships(tenant_id, user_id, role, is_default, created_at) values
(pg_temp.id(101), pg_temp.id(4), 'admin', true, '2020-01-01');
select throws_ok($$ select pg_temp.say(4, 'c:#abcdef|w:1|d:', 'EU') $$, '54000', 'TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT',
  'an administrator reaches the page (and its limit)');
select ok(public.remove_takeoff_vector_correspondence(pg_temp.id(101), pg_temp.id(803), pg_temp.id(805), pg_temp.id(4),
  (select id from takeoff_internal.vector_correspondences where vector_page_id = pg_temp.id(805) and removed_at is null limit 1))
  ->> 'removed_at' is not null, 'an administrator withdraws a pen');
select is(pg_temp.say(4, 'c:#abcdef|w:1|d:', 'EU') ->> 'created_by', pg_temp.id(4)::text, 'an administrator says a pen');

-- The same engineer can belong to another company, but reads this one's rows only while it is active.
update public.tenant_memberships set is_default = false where user_id = pg_temp.id(1);
insert into public.tenant_memberships(tenant_id, user_id, role, is_default) values (pg_temp.id(102), pg_temp.id(1), 'admin', true);
select is(pg_temp.say(1, 'c:#fedcba|w:1|d:', 'EU'), null::jsonb, 'a member whose active company is another cannot say a pen here');
select throws_ok(format('select public.remove_takeoff_vector_correspondence(%L, %L, %L, %L, %L)', pg_temp.id(101), pg_temp.id(803),
  pg_temp.id(805), pg_temp.id(1), (select id from takeoff_internal.vector_correspondences where vector_page_id = pg_temp.id(805)
    and removed_at is null limit 1)), '42501', 'TAKEOFF_VECTOR_CORRESPONDENCE_REFUSED',
  'nor withdraw one here');
select set_config('request.jwt.claim.sub', pg_temp.id(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.id(1))::text, true);
set local role authenticated;
select is((select count(*) from public.takeoff_vector_correspondences), 0::bigint,
  'a member of two companies reads none of the inactive one''s rows');
reset role;

-- A page whose plan file is gone takes no pen (the page keeps the id; no foreign key holds it).
insert into public.plan_files(id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
values (pg_temp.id(832), pg_temp.id(101), pg_temp.id(801), 'retire.pdf',
  concat_ws('/', pg_temp.id(101), pg_temp.id(801), pg_temp.id(832), 'retire.pdf'), 'application/pdf', 8, 1);
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_page, reading, schema_version) values
(pg_temp.id(835), pg_temp.id(101), pg_temp.id(823), pg_temp.id(824), pg_temp.id(832), 1, '{"scale":{"status":"verified"}}', 1);
delete from public.plan_files where id = pg_temp.id(832);
select is(pg_temp.say(4, 'c:#0000ff|w:0.7|d:', 'EF', page => 835, job => 823), null::jsonb,
  'a page whose plan file was deleted takes no pen');

-- Clearing the reading they were said on keeps the plan page's correspondences for its other readings.
select is(pg_temp.kept(825), pg_temp.kept(805), 'both readings of the plan page read the same pens');
create temporary table before_clear as select pg_temp.rows() as total, pg_temp.kept(825) as kept;
delete from public.takeoff_vector_pages where job_id = pg_temp.id(803);
select is(pg_temp.rows(), (select total from before_clear), 'no row goes with the reading it was said on');
select is(pg_temp.kept(825), (select kept from before_clear), 'the later reading still reads them');
select is((select count(*) from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.id(802)
  and vector_page_id is not null), 0::bigint, 'the rows no longer name the cleared reading');

select * from finish();
rollback;
