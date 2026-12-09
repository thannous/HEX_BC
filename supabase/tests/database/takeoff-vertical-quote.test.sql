begin;
create extension if not exists pgtap with schema extensions;
set local search_path=extensions,public,pg_catalog;
select no_plan();
\ir ../fixtures/vertical-quote-postes.sql
-- Send a real 2c part to a draft. Keep these checks in this transaction to reuse the two-company fixture.
insert into public.estimate_versions (id,tenant_id,project_id,version_number,calc_engine_version,max_section_depth,
  currency,status,margin_mode,margin_multiplier,margin_bp,global_coefficient,discount_bp,discount_mode,tax_rate_bp,
  rounding_mode,rounding_step_cents,sale_coefficient_fo,sale_coefficient_mo,gross_ht_cents,discount_applied_cents,
  commercial_rounding_cents,total_ht_cents,total_tax_cents,total_ttc_cents)
values(pg_temp.f(900),pg_temp.f(10),pg_temp.f(20),1,3,3,'EUR','draft','fixed',1,0,1,0,'simple',2000,'none',1,1.3,1.2,0,0,0,0,0,0);
select pg_temp.write(1,pg_temp.cmd('set',901,302,0,pg_temp.part(25.3)));
create function pg_temp.quote_choices() returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(302),'action','set'))
$$;
create function pg_temp.quote_preview() returns jsonb language sql as $$
  select public.preview_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),pg_temp.f(900),true,pg_temp.quote_choices())
$$;
create temp table vertical_preview as select pg_temp.quote_preview() as payload;
create function pg_temp.confirm_quote(ht integer default 0) returns jsonb language sql as $$
  select public.confirm_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),pg_temp.f(900),true,pg_temp.quote_choices(),
    pg_temp.f(902),payload->>'digest',jsonb_build_object('before',0,'after',ht,'lines',jsonb_build_object(pg_temp.f(302)::text,jsonb_build_array(0,ht))))
    from vertical_preview
$$;
select is((select (payload#>>'{plan,lines,0,quantity_after}')::numeric from vertical_preview),26::numeric,'25.30 m rounds once to 26 m');
select is((select count(*) from public.estimate_items where version_id=pg_temp.f(900)),0::bigint,'preview creates no sections or lines');
select throws_ok('select pg_temp.confirm_quote()','55000','VERTICAL_SEND_LEASE','first confirmation requires the editor lease');
insert into public.draft_locks(version_id,user_id,tenant_id,expires_at,session_id)
  values(pg_temp.f(900),pg_temp.f(1),pg_temp.f(10),now()+interval '5 minutes',pg_temp.f(903));
select throws_ok('select pg_temp.confirm_quote(1)','40001','VERTICAL_SEND_AMOUNT_CHANGED','one cent of difference rolls back the entire send');
select is((select count(*) from public.takeoff_item_vertical_send_parts where version_id=pg_temp.f(900)),0::bigint,'failed confirmation left no journal');
select is(pg_temp.confirm_quote()->>'replayed','false','first confirmation commits');
set constraints all immediate;
set constraints all deferred;
select is((select quantity from public.estimate_items where version_id=pg_temp.f(900) and item_type='line'),26::numeric,'canonical writer persisted 26 m');
delete from public.draft_locks where version_id=pg_temp.f(900);
select is(pg_temp.confirm_quote()->>'replayed','true','a lost response is returned after releasing the lease');
select throws_ok($q$select public.preview_takeoff_vertical_send(pg_temp.f(11),pg_temp.f(1),pg_temp.f(21),pg_temp.f(900),true,'[]')$q$,
  '42501','REDISTRIBUTION_FORBIDDEN','same member cannot choose their other company');
select throws_ok($q$select public.preview_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(3),pg_temp.f(20),pg_temp.f(900),true,'[]')$q$,
  '42501','REDISTRIBUTION_FORBIDDEN','viewer cannot prepare a write');
select is((select count(*) from pg_constraint where conrelid='public.takeoff_item_vertical_send_parts'::regclass
  and confrelid='public.takeoff_item_send_receipts'::regclass),1::bigint,'one unambiguous relationship to receipts');
select * from finish();
rollback;
