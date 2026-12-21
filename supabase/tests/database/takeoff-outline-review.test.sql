begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(6);
select ok(not has_function_privilege('authenticated', 'private.place_takeoff_outline(uuid,uuid,jsonb,uuid,boolean,jsonb,uuid[])','execute'), 'No direct placement by a member');
select ok(not has_function_privilege('service_role', 'private.place_takeoff_outline(uuid,uuid,jsonb,uuid,boolean,jsonb,uuid[])','execute'), 'Placement only inside the writer');
select ok(not has_function_privilege('anon', 'public.review_takeoff_outline_answer(uuid,uuid,uuid,uuid,uuid,integer,text,text,text,text,numeric,text)','execute'), 'No anonymous review');
select ok(not has_function_privilege('authenticated', 'public.review_takeoff_outline_answer(uuid,uuid,uuid,uuid,uuid,integer,text,text,text,text,numeric,text)','execute'), 'A member cannot submit their own title or actor');
select ok(has_function_privilege('service_role', 'public.review_takeoff_outline_answer(uuid,uuid,uuid,uuid,uuid,integer,text,text,text,text,numeric,text)','execute'), 'The server can record a decision');
select throws_ok($$ select public.review_takeoff_outline_answer(null,null,null,null,null,1,'key','title','source','section',1,'u') $$,
  '42501', null, 'A server request without a reviewer is refused');
select * from finish();
rollback;
