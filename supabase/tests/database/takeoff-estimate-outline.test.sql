begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();
select ok(not has_function_privilege('authenticated','public.takeoff_outline_draft(uuid,uuid,uuid,text,uuid,integer,jsonb)','execute'), 'No browser writes');
select ok(not has_function_privilege('anon','public.takeoff_outline_preview(uuid,uuid,uuid,uuid,jsonb)','execute'), 'No public previews');
create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('cb400000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users (id,email,raw_user_meta_data,email_confirmed_at) values (pg_temp.f(1),'outline@example.test','{}',now());
create function pg_temp.t() returns uuid language sql stable as $$
  select tenant_id from public.tenant_memberships where user_id=pg_temp.f(1) and is_default
$$;
insert into public.estimate_projects (id,tenant_id,user_id,name) values (pg_temp.f(2),pg_temp.t(),pg_temp.f(1),'Dossier fictif');
insert into public.estimate_versions (id,tenant_id,project_id,version_number,status,calc_engine_version,margin_multiplier,tax_rate_bp)
values (pg_temp.f(3),pg_temp.t(),pg_temp.f(2),1,'draft',1,1,0);
insert into public.takeoff_jobs(id,tenant_id,estimate_version_id,level,created_by,execution_provider,execution_host_id)
values(pg_temp.f(4),pg_temp.t(),pg_temp.f(3),'C',pg_temp.f(1),'chatgpt_local','urn:uuid:cb400000-0000-4000-8000-000000000099');
select count(*) from public.claim_observed_local_takeoff_job(pg_temp.f(4),pg_temp.t(),
  'urn:uuid:cb400000-0000-4000-8000-000000000099',now(),pg_temp.f(5),now()+interval '1 hour','fixture','fixture','pending',0);
select throws_ok($$select public.takeoff_outline_draft(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),'job',pg_temp.f(8),0,'{}')$$,
  '42501','Outline editor required','An unrelated actor cannot edit');
select is(public.takeoff_outline_draft(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),'job',pg_temp.f(1),0,'{"a":1}'),'1'::jsonb,'Create');
select is(public.takeoff_outline_draft(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),'job',pg_temp.f(1),0,'{"a":2}'),null::jsonb,'Reject stale edit');
select is(public.takeoff_outline_draft(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),'job',pg_temp.f(1),1,'{"a":3}'),'2'::jsonb,'Second edit');
select is(public.takeoff_outline_draft(pg_temp.t(),pg_temp.f(9),pg_temp.f(4),'job'),null::jsonb,'Different project');
select is(public.takeoff_outline_preview(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),pg_temp.f(8),'{}'),null::jsonb,'Reject stale worker');
select is(public.takeoff_outline_preview(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),pg_temp.f(5),'{"x":1}'),'true'::jsonb,'Current worker');
select is(public.takeoff_outline_preview(pg_temp.t(),pg_temp.f(2),pg_temp.f(4)),'{"x":1}'::jsonb,'Visible before completion');
select is(public.takeoff_outline_preview(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),pg_temp.f(5),
  '{"dialogue":{"questions":[{"key":"abcdef0123456789abcdef01","question":"Fictif ?"}]}}'),'true'::jsonb,'Question recorded');
select is(public.takeoff_outline_alerts(pg_temp.t(),pg_temp.f(1))#>>'{0,key}','abcdef0123456789abcdef01','A pending alert');
select is(public.takeoff_outline_alerts(pg_temp.t(),pg_temp.f(8)),null::jsonb,'No other member access');
select ok(not (public.takeoff_outline_alerts(pg_temp.t(),pg_temp.f(1))::text like '%Fictif%'),'Only a pointer in the indicator');
select is(public.takeoff_outline_draft(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),'job',pg_temp.f(1),2,
  '{"answers":[{"key":"abcdef0123456789abcdef01"}]}'),'3'::jsonb,'Reply recorded');
select is(public.takeoff_outline_alerts(pg_temp.t(),pg_temp.f(1)),null::jsonb,'Answer clears the pointer');
select is(public.takeoff_outline_draft(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),'job',pg_temp.f(1),3,
  '{"a":3}'),'4'::jsonb,'Update before handoff');
-- The reading fails for a while and the Mac reads the job again, under another lease.
select public.record_local_takeoff_failure(pg_temp.f(4),pg_temp.t(),pg_temp.f(5),jsonb_build_object('completed_at',now(),'duration_ms',5,
  'error_code','AI_TIMEOUT','error_message','Fixture failure','analysis_outcome',null,'last_error_at',now(),'next_retry_at',now()));
select count(*) from public.claim_observed_local_takeoff_job(pg_temp.f(4),pg_temp.t(),
  'urn:uuid:cb400000-0000-4000-8000-000000000099',now(),pg_temp.f(7),now()+interval '1 hour','fixture','fixture','failed',0);
select is(public.takeoff_outline_preview(pg_temp.t(),pg_temp.f(2),pg_temp.f(4)),null::jsonb,'No stale preview after restart');
select is(public.takeoff_outline_draft(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),'job'),'{"revision":4,"outline":{"a":3}}'::jsonb,'Manual decisions preserved');
select is((select count(*) from public.estimate_items where version_id=pg_temp.f(3)),0::bigint,'No quote changes');
select is(public.takeoff_outline_alerts(pg_temp.t(),pg_temp.f(1)),null::jsonb,'Old lease questions retired');
select ok(not has_function_privilege('authenticated','public.takeoff_outline_alerts(uuid,uuid)','execute'),'Member cannot supply an actor');
select ok(not has_function_privilege('anon','public.takeoff_outline_marker(public.tenants)','execute'),'No anonymous marker');
create function pg_temp.reserve(n integer,revision integer) returns jsonb language sql as $$
  select public.takeoff_outline_draft(pg_temp.t(),pg_temp.f(2),pg_temp.f(4),'job',pg_temp.f(1),revision,
    jsonb_build_object('plans',jsonb_build_array(jsonb_build_object('file',pg_temp.f(10),'intent',pg_temp.f(n),'actor',pg_temp.f(1)))))
$$;
select is(pg_temp.reserve(11,4),'5'::jsonb,'First intent');
select is(pg_temp.reserve(12,5),'6'::jsonb,'Second operator intent');
select is((select count(*) from private.takeoff_outline_reservations where target_id=pg_temp.f(4)),2::bigint,'Both addresses retained');
select throws_ok($$insert into private.takeoff_launch_commands(tenant_id,project_id,intent_key,command_digest,answer,created_by)
  values(pg_temp.t(),pg_temp.f(2),pg_temp.f(11),repeat('a',64),'admitted',pg_temp.f(1))$$,
  '23514','TAKEOFF_LAUNCH_SEAL_INVALID','Older intent cannot launch a detached reading');
select * from finish();
rollback;
