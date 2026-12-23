-- Fictional two-level buildings on the disposable stack. The committed fixtures allow two genuine database sessions.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path=extensions,public,pg_catalog;
select no_plan();
create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('cb030000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
create temp table rep_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
 trim(split_part(current_setting('unix_socket_directories'),',',1)),current_setting('port'),current_database()) as conn;
select dblink_connect('rep_fixture',(select conn from rep_connection));
select dblink_connect('rep_a',(select conn from rep_connection));
select dblink_connect('rep_b',(select conn from rep_connection));
select dblink_exec('rep_fixture',$q$
create function pg_temp.f(n integer) returns uuid language sql immutable as $f$
  select ('cb030000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$f$;
insert into auth.users(id,email,raw_user_meta_data)
select pg_temp.f(i),'repere-'||i||'@example.test','{}' from generate_series(1,2) i;
update public.tenant_memberships set is_default=false where user_id in (pg_temp.f(1),pg_temp.f(2));
insert into public.tenants(id,name,slug) values(pg_temp.f(10),'Repérage A','reperage-test-a'),(pg_temp.f(11),'Repérage B','reperage-test-b');
insert into public.tenant_memberships(tenant_id,user_id,role,is_default,created_at) values
 (pg_temp.f(10),pg_temp.f(1),'admin',true,'2020-01-01'),(pg_temp.f(11),pg_temp.f(1),'admin',false,'2020-01-01'),
 (pg_temp.f(11),pg_temp.f(2),'engineer',true,'2020-01-01');
do $seed$ declare n integer; t uuid; p uuid; actor uuid; i integer;
begin
  for n in 20..26 loop
    t:=pg_temp.f(case when n=22 then 11 else 10 end); actor:=pg_temp.f(case when n=22 then 2 else 1 end);p:=pg_temp.f(n);
    insert into public.estimate_projects(id,tenant_id,user_id,name) values(p,t,actor,'Bâtiment fictif '||n);
    insert into public.takeoff_level_stacks(tenant_id,project_id,revision,created_by,updated_by) values(t,p,1,actor,actor);
    insert into public.takeoff_vertical_registers(tenant_id,project_id,revision,created_by,updated_by) values(t,p,1,actor,actor);
    for i in 1..(case when n in (20,21) then 4 else 2 end) loop
      insert into public.takeoff_building_levels(id,tenant_id,project_id,building,level,rank,altitude_nature,altitude_source,set_by,set_at)
        values(pg_temp.f(n*100+i),t,p,'','R+'||i,i-1,'unknown','unknown',actor,now());
      insert into public.takeoff_level_plans(tenant_id,project_id,level_id,source_kind,source_id,content_hash,page,document_name,basis,set_by,set_at)
        values(t,p,pg_temp.f(n*100+i),'plan_file',pg_temp.f(n*100+10+i),repeat('a',64),1,'Fictif.pdf','printed',actor,now());
    end loop;
    insert into public.takeoff_verticals(id,tenant_id,project_id,nature,number,rank,set_by,set_at)
      values(pg_temp.f(n*100+20),t,p,'EU','1',0,actor,now());
    insert into public.takeoff_vertical_runs(tenant_id,project_id,vertical_id,position,bottom_level_id,bottom_level_label,top_level_id,top_level_label)
      values(t,p,pg_temp.f(n*100+20),0,pg_temp.f(n*100+1),'R+1',pg_temp.f(n*100+2),'R+2');
  end loop;
end $seed$;
$q$);
create function pg_temp.page(n integer,i integer) returns jsonb language sql as $$
 select jsonb_build_object('source_kind','plan_file','source_id',pg_temp.f(n*100+10+i),'content_hash',repeat('a',64),'page',1)
$$;
create function pg_temp.cal(n integer,i integer) returns jsonb language sql as $$
 select jsonb_build_object('id',id,'revision',revision) from public.takeoff_page_calages where project_id=pg_temp.f(n) and source_id=pg_temp.f(n*100+10+i)
$$;
create function pg_temp.op(n integer,i integer,cmd text) returns jsonb language sql as $$
 select jsonb_build_object('op',cmd,'page',pg_temp.page(n,i),'expect',pg_temp.cal(n,i),'width',200,'height',100)
$$;
create function pg_temp.cal_sql(n integer,op jsonb) returns text language sql as $$
 select format('select public.apply_takeoff_page_calages(%L,%L,%L,1,1)',pg_temp.f(n),'',jsonb_build_array(op))
$$;
create function pg_temp.mark(n integer,i integer) returns jsonb language sql as $$
 select jsonb_build_object('op','place','page',pg_temp.page(n,i),'calage',pg_temp.cal(n,i),'level_id',pg_temp.f(n*100+i),
 'vertical_id',pg_temp.f(n*100+20),'expect',null,'point',jsonb_build_object('x',0.3,'y',0.4))
$$;
create function pg_temp.mark_sql(n integer,ops jsonb) returns text language sql as $$
 select format('select public.apply_takeoff_vertical_marks(%L,%L,1,1)',pg_temp.f(n),ops)
$$;
create function pg_temp.snapshot(n integer) returns jsonb language sql as $$select public.read_takeoff_reperage(pg_temp.f(n))$$;

select ok(has_table_privilege('authenticated',c.oid,'select') and not has_table_privilege('authenticated',c.oid,'insert,update,delete')
 and not has_table_privilege('anon',c.oid,'select,insert,update,delete') and c.relrowsecurity and
 has_table_privilege('service_role',c.oid,'insert') and has_table_privilege('service_role',c.oid,'update') and has_table_privilege('service_role',c.oid,'delete'),
 c.relname||' ACL et RLS') from pg_class c where c.oid in ('public.takeoff_vertical_marks'::regclass,'public.takeoff_page_calages'::regclass);
select is((select count(*) from (select conrelid,confrelid from pg_constraint where contype='f'
  and conrelid in ('public.takeoff_vertical_marks'::regclass,'public.takeoff_page_calages'::regclass)
  group by conrelid,confrelid having count(*)>1) duplicates),0::bigint,'une seule relation PostgREST par paire de tables');
select ok(not has_function_privilege('anon',p.oid,'execute') and has_function_privilege('authenticated',p.oid,'execute')=(proname not in ('record_takeoff_presumed_calage','record_takeoff_measured_calage'))
 and has_function_privilege('service_role',p.oid,'execute')=(proname in ('record_takeoff_presumed_calage','record_takeoff_measured_calage')),proname||' ACL')
 from pg_proc p where pronamespace='public'::regnamespace and proname in ('read_takeoff_reperage_sheets','record_takeoff_measured_calage','read_takeoff_reperage','apply_takeoff_page_calages','apply_takeoff_vertical_marks','record_takeoff_presumed_calage');
set local role service_role;
select throws_ok('insert into public.takeoff_page_calages default values','42501','TAKEOFF_VERTICAL_REGISTER_WRITER_REQUIRED','écriture directe du calage refusée');
select throws_ok('insert into public.takeoff_vertical_marks default values','42501','TAKEOFF_VERTICAL_REGISTER_WRITER_REQUIRED','écriture directe du repère refusée');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.f(1)::text,true);
select set_config('request.jwt.claim.sub',pg_temp.f(2)::text,true);
select lives_ok(pg_temp.cal_sql(22,pg_temp.op(22,1,'choose_reference')),'B choisit sa référence');
select lives_ok(pg_temp.mark_sql(22,jsonb_build_array(pg_temp.mark(22,1))),'B pose un repère');
select set_config('request.jwt.claim.sub',pg_temp.f(1)::text,true);
select is((select count(*) from public.takeoff_page_calages where project_id=pg_temp.f(22)),0::bigint,'RLS masque le calage existant de B');
select is((select count(*) from public.takeoff_vertical_marks where project_id=pg_temp.f(22)),0::bigint,'RLS masque le repère existant de B');
select is(pg_temp.snapshot(22),null::jsonb,'le membre A+B actif en A ne lit pas B');
select is(public.read_takeoff_reperage_sheets(pg_temp.f(22),'',jsonb_build_array(pg_temp.page(22,1))),null::jsonb,
 'la lecture ciblée refuse aussi le membre actif dans une autre société');
select is(public.read_takeoff_reperage_sheets(pg_temp.f(20),'Annexe',jsonb_build_array(pg_temp.page(20,1)))->'sheets','[]'::jsonb,
 'aucune feuille déliée du bâtiment dans la lecture ciblée');
select is(jsonb_array_length(public.read_takeoff_reperage_sheets(pg_temp.f(20),'',jsonb_build_array(pg_temp.page(20,1)))->'sheets'),1,
 'seule la feuille demandée est renvoyée');
select throws_ok(pg_temp.cal_sql(22,pg_temp.op(22,1,'choose_reference')),'42501','REPERAGE_FORBIDDEN','affaire B refusée');
select throws_ok(pg_temp.cal_sql(20,pg_temp.op(22,1,'choose_reference')),'22023','REPERAGE_PAGE','source B refusée');
select throws_ok(pg_temp.cal_sql(20,pg_temp.op(21,1,'choose_reference')),'22023','REPERAGE_PAGE','source de la seconde affaire A refusée');
select throws_ok(pg_temp.cal_sql(20,pg_temp.op(20,2,'validate_two_marks')),'22023','REPERAGE_REFERENCE','référence en premier');
select lives_ok(pg_temp.cal_sql(20,pg_temp.op(20,1,'choose_reference')),'choix de la référence');
select throws_ok(pg_temp.cal_sql(20,pg_temp.op(20,2,'registration')||jsonb_build_object('support',pg_temp.cal(20,1))),
 '22023','REPERAGE_OPERATION','un membre ne peut attester une translation');
create function pg_temp.manual(n integer) returns jsonb language sql as $$
 select pg_temp.op(n,2,'validate_two_marks')||jsonb_build_object('support',pg_temp.cal(n,1),'points',
 '{"page":[{"x":0.1,"y":0.2},{"x":0.6,"y":0.2},{"x":0.2,"y":0.7}],
 "support":[{"x":0.2,"y":0.1},{"x":0.7,"y":0.1},{"x":0.3,"y":0.62}]}'::jsonb)
$$;
select lives_ok(pg_temp.cal_sql(20,pg_temp.manual(20)),'le serveur calcule le calage manuel');
select is((select array[a,b,tx,ty,round((evidence->>'residual_pt')::numeric,5)::float8] from public.takeoff_page_calages where role='aligned'),
 array[1,0,20,-10,2]::float8[],'même exemple que frame.test.ts, translation et écart en points');
select throws_ok(pg_temp.cal_sql(20,jsonb_set(pg_temp.manual(20),'{points,page,2}','{"x":0.4,"y":0.2}')),'22023','REPERAGE_POINTS','C doit être hors de AB');
select throws_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,1)||jsonb_build_object('vertical_id',pg_temp.f(2220)))),
 '22023','REPERAGE_SCOPE','verticale B refusée');
select throws_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,1)||jsonb_build_object('level_id',pg_temp.f(2201)))),
 '22023','REPERAGE_SCOPE','niveau B refusé');
select throws_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,1)||jsonb_build_object('vertical_id',pg_temp.f(2120)))),
 '22023','REPERAGE_SCOPE','verticale de la seconde affaire A refusée');
select throws_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,1),pg_temp.mark(20,2)||'{"calage":null}')),
 '40001','REPERAGE_CONFLICT','le dernier conflit annule le lot entier');
select is(pg_temp.snapshot(20)->'marks','[]'::jsonb,'aucune confirmation implicite');
select lives_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,1))),'pose sur R+1');
create function pg_temp.confirm_op(n integer) returns jsonb language sql as $$
 select pg_temp.mark(n,2)||jsonb_build_object('op','confirm','source',jsonb_build_object('id',id,'revision',revision))
 from public.takeoff_vertical_marks where project_id=pg_temp.f(n) and level_id=pg_temp.f(n*100+1)
$$;
select is(jsonb_array_length(pg_temp.snapshot(20)->'marks'),1,'relire ne pose rien sur R+2');
savepoint mark_refusals;
select lives_ok(pg_temp.cal_sql(20,pg_temp.manual(20)||jsonb_build_object('page',pg_temp.page(20,3),'expect',null)),'troisième feuille calée');
select throws_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,3)||jsonb_build_object('op','confirm','source',pg_temp.confirm_op(20)->'source'))),
  '22023','REPERAGE_ROUTE','le rang cible est hors du tronçon');
select lives_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,3)||'{"point":{"x":0.8,"y":0.5}}')),'pose manuelle hors tronçon');
select throws_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.confirm_op(20)||'{"batch":true}')),
  '40001','REPERAGE_CONFLICT','confirmation groupée refusée pour deux positions divergentes');
select lives_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.confirm_op(20))),'choix individuel de la position de R+1');
rollback to mark_refusals;
select lives_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,1)||jsonb_build_object('expect',pg_temp.confirm_op(20)->'source','point','{"x":0,"y":1}'::jsonb))),'déplacement de la source au bord');
select throws_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.confirm_op(20))),'22023','REPERAGE_POINT','source hors feuille après projection');
rollback to mark_refusals;
select throws_ok(pg_temp.cal_sql(20,pg_temp.op(20,1,'remove')),'22023','REPERAGE_REFERENCE','la référence se retire seulement par réinitialisation');
select throws_ok(pg_temp.cal_sql(20,jsonb_set(pg_temp.manual(20),'{points,support,2}','{"x":0.3,"y":0}')),'22023','REPERAGE_MIRROR','triangle réfléchi refusé');
select lives_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.confirm_op(20))),'confirmation explicite du repère source');
select is((select count(distinct (x,y)) from public.takeoff_vertical_marks where project_id=pg_temp.f(20)),1::bigint,'coordonnées du cadre copiées');
select throws_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,1))),'40001','REPERAGE_CONFLICT','une création exige une ligne absente');
select throws_ok(pg_temp.mark_sql(20,jsonb_build_array(pg_temp.mark(20,1),pg_temp.mark(20,1))),'22023','REPERAGE_BATCH','doublon refusé');
select throws_ok(pg_temp.cal_sql(20,'{"op":"reset","fingerprint":"faux"}'),'40001','REPERAGE_CONFLICT','empreinte du reset exigée');
reset role;
delete from public.takeoff_level_plans where project_id=pg_temp.f(20);
set local role authenticated;
select is((select count(*) from public.takeoff_page_calages where project_id=pg_temp.f(20)),1::bigint,'seule la référence historique reste lisible par SELECT');
select is((pg_temp.snapshot(20)->'resets'->''->>'calages')::int,2,'le reset compte aussi le calage orphelin et caché');
select throws_ok(pg_temp.cal_sql(20,jsonb_build_object('op','reset','fingerprint',
  encode(sha256(convert_to((select string_agg(row_key,',' order by row_key) from (
    select 'c'||id||':'||revision as row_key from public.takeoff_page_calages where project_id=pg_temp.f(20)
    union all select 'm'||id||':'||revision from public.takeoff_vertical_marks where project_id=pg_temp.f(20)) visible),'UTF8')),'hex'))),
  '40001','REPERAGE_CONFLICT','l’empreinte des seules lignes visibles ne supprime pas l’orphelin');
select is(pg_temp.snapshot(20)->'calages'->0->'linked','false'::jsonb,'référence historique dans le lecteur');
reset role;
insert into public.takeoff_level_plans(tenant_id,project_id,level_id,source_kind,source_id,content_hash,page,document_name,basis,set_by,set_at)
values(pg_temp.f(10),pg_temp.f(20),pg_temp.f(2001),'plan_file',pg_temp.f(2011),repeat('a',64),1,'Indice.pdf','printed',pg_temp.f(1),now());
set local role authenticated;
-- A successful manual command on a third linked page cleans the unrelated orphan.
reset role;
insert into public.takeoff_level_plans(tenant_id,project_id,level_id,source_kind,source_id,content_hash,page,document_name,basis,set_by,set_at)
values(pg_temp.f(10),pg_temp.f(20),pg_temp.f(2002),'plan_file',pg_temp.f(2013),repeat('a',64),1,'Suivant.pdf','printed',pg_temp.f(1),now());
set local role authenticated;
select lives_ok(pg_temp.cal_sql(20,pg_temp.manual(20)||jsonb_build_object('page',pg_temp.page(20,3),'expect',null)),'un nouvel indice prend appui dans le même cadre');
reset role;
select is((select count(*) from public.takeoff_page_calages where source_id=pg_temp.f(2012)),0::bigint,'calage orphelin nettoyé');
set local role authenticated;
select lives_ok(pg_temp.cal_sql(20,jsonb_build_object('op','reset','fingerprint',pg_temp.snapshot(20)->'resets'->''->>'fingerprint')),'reset explicite du cadre');
select is(pg_temp.snapshot(20)->'marks','[]'::jsonb,'les repères du cadre sont supprimés');

-- Only the recorder can persist an automatic translation, as the member whose access it attests.
select lives_ok(pg_temp.cal_sql(21,pg_temp.op(21,1,'choose_reference')||'{"denominator":1,"scale_source":"verified"}'),'référence pour la proposition');
select is((select frame_denominator from public.takeoff_page_calages where source_id=pg_temp.f(2111)),null::float8,'une valeur du navigateur ne fixe jamais l’échelle');
create function pg_temp.registration() returns jsonb language sql as $$
 select pg_temp.op(21,2,'registration')||jsonb_build_object('support',pg_temp.cal(21,1),'evidence',
 '{"dx":1.5,"dy":-1.0,"page_denominator":100,"support_denominator":50,"lines":24,"texts":3,"residual_m":0.001,"scale_source":"format"}'::jsonb)
$$;
create function pg_temp.record_sql(actor integer,tenant integer,n integer,op jsonb) returns text language sql as $$
 select format('select public.record_takeoff_presumed_calage(%L,%L,%L,%L,%L,1)',pg_temp.f(actor),pg_temp.f(tenant),pg_temp.f(n),'',op)
$$;
savepoint attested_rights;
reset role;
update public.estimate_projects set user_id=pg_temp.f(1) where id=pg_temp.f(22);
update public.estimate_projects set is_archived=true where id=pg_temp.f(21);
set local role service_role;
select throws_ok(pg_temp.record_sql(2,11,22,pg_temp.registration()),'42501','REPERAGE_FORBIDDEN','ingénieur de B non propriétaire');
select throws_ok(pg_temp.record_sql(1,11,22,pg_temp.registration()),'42501','REPERAGE_FORBIDDEN','membre de A et B actif en A');
select throws_ok(pg_temp.record_sql(1,10,21,pg_temp.registration()),'42501','REPERAGE_FORBIDDEN','affaire archivée');
select lives_ok(format('select public.record_takeoff_measured_calage(%L,%L,%L,%L,%L,1)',pg_temp.f(1),pg_temp.f(10),pg_temp.f(24),'',
  pg_temp.op(24,1,'choose_reference')||'{"denominator":80,"scale_source":"hand"}'),'le serveur enregistre une échelle lue');
select is((select frame_denominator from public.takeoff_page_calages where source_id=pg_temp.f(2411)),80::float8,'échelle attestée conservée');
rollback to attested_rights;
set local role service_role;
select lives_ok(format('select public.record_takeoff_presumed_calage(%L,%L,%L,%L,%L,1)',
 pg_temp.f(1),pg_temp.f(10),pg_temp.f(21),'',pg_temp.registration()),'le serveur atteste la translation');
select lives_ok(pg_temp.record_sql(1,10,21,pg_temp.registration()||jsonb_build_object('page',pg_temp.page(21,3),'expect',null,
  'evidence',(pg_temp.registration()->'evidence')||'{"dx":-1.5,"dy":1}')),'seconde proposition sur la même référence');
select is((select array[round(tx::numeric,5),round(ty::numeric,5)] from public.takeoff_page_calages where source_id=pg_temp.f(2112)),array[85.03937,-56.69291],'translation stockée en points, y négatif');
select is((select array[round(tx::numeric,5),round(ty::numeric,5)] from public.takeoff_page_calages where source_id=pg_temp.f(2113)),array[-85.03937,56.69291],'translation inverse et y positif');
set local role authenticated;
select is((select status from public.takeoff_page_calages where source_id=pg_temp.f(2112)),'presumed','une proposition est toujours présumée');
select throws_ok(pg_temp.mark_sql(21,jsonb_build_array(pg_temp.mark(21,2))),'40001','REPERAGE_CONFLICT','la pose exige un calage validé');
select lives_ok(pg_temp.cal_sql(21,pg_temp.op(21,2,'validate')||jsonb_build_object('support',pg_temp.cal(21,1))),'validation explicite de la translation');
select is((select a from public.takeoff_page_calages where source_id=pg_temp.f(2112)),2::float8,'deux échelles différentes');
select is((select frame_denominator from public.takeoff_page_calages where source_id=pg_temp.f(2111)),50::float8,'le premier calage métrique validé renseigne le cadre');
select is((select c->'review' from jsonb_array_elements(pg_temp.snapshot(21)->'calages') c where c->>'source_id'=pg_temp.f(2112)::text),
 'false'::jsonb,'la découverte de l’échelle ne déplace pas la géométrie de référence');
select is((select c->'review' from jsonb_array_elements(pg_temp.snapshot(21)->'calages') c where c->>'source_id'=pg_temp.f(2113)::text),
  'false'::jsonb,'la découverte de l’échelle ne périme pas une autre proposition');
select lives_ok(pg_temp.cal_sql(21,pg_temp.op(21,3,'validate')||jsonb_build_object('support',pg_temp.cal(21,1))),'la seconde proposition reste validable');
set local role service_role;
select lives_ok(pg_temp.record_sql(1,10,21,pg_temp.registration()||jsonb_build_object('page',pg_temp.page(21,4),'expect',null,'support',pg_temp.cal(21,2),
  'evidence',(pg_temp.registration()->'evidence')||'{"support_denominator":100,"page_denominator":50,"dx":-0.75,"dy":2}')),'proposition sur un appui non identité');
select is((select array[round(a::numeric,5),round(tx::numeric,5),round(ty::numeric,5)] from public.takeoff_page_calages where source_id=pg_temp.f(2114)),
  array[1,42.51969,56.69291],'composition du rapport et de la translation avec l’appui');
set local role authenticated;
select lives_ok(pg_temp.mark_sql(21,jsonb_build_array(pg_temp.mark(21,2))),'pose sur le calage validé');
select lives_ok(pg_temp.cal_sql(21,pg_temp.manual(21)),'corriger le calage conserve le repère dans le cadre');
select throws_ok(pg_temp.cal_sql(21,pg_temp.op(21,4,'validate')||jsonb_build_object('support',pg_temp.cal(21,2))),
  '40001','REPERAGE_CONFLICT','une correction géométrique de l’appui périme la proposition');
select is(pg_temp.snapshot(21)->'marks'->0->'review','true'::jsonb,'témoin de pose périmé signalé');
reset role;
update public.takeoff_building_levels set building='Annexe' where id=pg_temp.f(2102);
set local role authenticated;
select is(pg_temp.snapshot(21)->'marks'->0->'replace','true'::jsonb,'un changement de bâtiment rend le repère à replacer');
select throws_ok(pg_temp.mark_sql(21,jsonb_build_array(pg_temp.mark(21,1))),'22023','REPERAGE_BUILDING',
 'un parcours entre deux bâtiments ne permet pas de poser un repère');

-- A and B behave as two independently authenticated tabs. Each wait is observed before releasing A.
reset role;
select dblink_exec(s,$q$set role authenticated; set request.jwt.claim.sub='cb030000-0000-4000-8000-000000000001'$q$) from (values ('rep_a'),('rep_b')) sessions(s);
create temp table rep_pid as select pid from dblink('rep_b','select pg_backend_pid()') as proc(pid integer);
create function pg_temp.race(first_sql text,second_sql text,expected_message text,label text) returns setof text language plpgsql as $$
declare waited boolean:=false; i integer;
begin
  perform extensions.dblink_exec('rep_a','begin');
  perform * from extensions.dblink('rep_a',first_sql) as result(value text);
  perform extensions.dblink_send_query('rep_b',second_sql);
  for i in 1..500 loop
    select exists(select from pg_locks where pid=(select pid from rep_pid) and not granted) into waited;
    exit when waited; perform pg_sleep(0.01);
  end loop;
  return next ok(waited,label||' : attente sous verrou');
  perform extensions.dblink_exec('rep_a','commit');
  return next throws_ok($q$select * from extensions.dblink_get_result('rep_b') as r(value text)$q$,'40001',expected_message,label||' : génération refusée');
  perform * from extensions.dblink_get_result('rep_b',false) as r(value text);
end $$;
select * from pg_temp.race(pg_temp.cal_sql(23,pg_temp.op(23,1,'choose_reference')),
 pg_temp.cal_sql(23,pg_temp.op(23,2,'choose_reference')),'REPERAGE_CONFLICT','deux premières références');
select * from dblink('rep_a',pg_temp.cal_sql(23,pg_temp.manual(23))) as r(value text);
select * from dblink('rep_a',pg_temp.mark_sql(23,jsonb_build_array(pg_temp.mark(23,1)))) as r(value text);
select * from pg_temp.race(pg_temp.cal_sql(23,jsonb_build_object('op','reset','fingerprint',pg_temp.snapshot(23)->'resets'->''->>'fingerprint')),
 pg_temp.mark_sql(23,jsonb_build_array(pg_temp.confirm_op(23))),'REPERAGE_CONFLICT','reset face à confirmation');
select * from dblink('rep_a',pg_temp.cal_sql(23,pg_temp.op(23,1,'choose_reference'))) as r(value text);
select * from dblink('rep_a',pg_temp.mark_sql(23,jsonb_build_array(pg_temp.mark(23,1)))) as r(value text);
select * from pg_temp.race(format('select public.save_takeoff_level_stack(%L,1,''[]'',null)',pg_temp.f(23)),
 pg_temp.mark_sql(23,jsonb_build_array(pg_temp.mark(23,1))),'REPERAGE_CONFLICT','retrait des niveaux face à une pose');
select is((select count(*) from public.takeoff_vertical_marks where project_id=pg_temp.f(23)),0::bigint,'cascade de l’ancien écrivain de niveaux');
select * from dblink('rep_a',pg_temp.cal_sql(24,pg_temp.op(24,1,'choose_reference'))) as r(value text);
select * from dblink('rep_a',pg_temp.mark_sql(24,jsonb_build_array(pg_temp.mark(24,1)))) as r(value text);
select * from pg_temp.race(format('select public.save_takeoff_vertical_register(%L,1,1,''[]'',''[]'')',pg_temp.f(24)),
 pg_temp.mark_sql(24,jsonb_build_array(pg_temp.mark(24,2))),'REPERAGE_CONFLICT','retrait de la verticale face à une pose');
select is((select count(*) from public.takeoff_vertical_marks where project_id=pg_temp.f(24)),0::bigint,'cascade de l’ancien écrivain de rubrique');
set local role authenticated;
select set_config('request.jwt.claim.sub',pg_temp.f(1)::text,true);
-- Lot 4: same actor in A+B, one disposable building, two validated sheets.
select ok(has_function_privilege('authenticated','public.confirm_takeoff_detected_verticals(uuid,jsonb)','execute')
  and not has_function_privilege('anon','public.confirm_takeoff_detected_verticals(uuid,jsonb)','execute')
  and not has_function_privilege('service_role','public.confirm_takeoff_detected_verticals(uuid,jsonb)','execute'),'ACL confirmation détectée');
set local role service_role;
select lives_ok(format('select public.record_takeoff_measured_calage(%L,%L,%L,%L,%L,1)',pg_temp.f(1),pg_temp.f(10),pg_temp.f(25),'',
  pg_temp.op(25,1,'choose_reference')||'{"denominator":100,"scale_source":"hand"}'),'référence métrique attestée du bâtiment fictif');
set local role authenticated;
select lives_ok(pg_temp.cal_sql(25,pg_temp.manual(25)),'seconde feuille validée pour la détection');
create function pg_temp.detect_ops() returns jsonb language sql as $$
 select jsonb_build_object('building','','frame',pg_temp.cal(25,1),'register_revision',1,'stack_revision',1,
   'verticals',jsonb_build_array(jsonb_build_object('vertical',null,'nature','EP','number','2','diameter','DN 80','offset_count',1,'extra_m',sqrt(500::float8)*25.4/72000*100,
     'marks',jsonb_build_array(pg_temp.mark(25,1),pg_temp.mark(25,2)))))
$$;
create function pg_temp.detect_sql(n integer,ops jsonb) returns text language sql as $$
 select format('select public.confirm_takeoff_detected_verticals(%L,%L)',pg_temp.f(n),ops)
$$;
select throws_ok(pg_temp.detect_sql(25,jsonb_set(pg_temp.detect_ops(),'{verticals,0,marks,0,level_id}',to_jsonb(pg_temp.f(2001)))),
 '22023','REPERAGE_LEVELS','un niveau de l’autre affaire de la même entreprise est refusé');
select throws_ok(pg_temp.detect_sql(25,jsonb_set(pg_temp.detect_ops(),'{verticals,0,marks,0,calage}',pg_temp.cal(24,1))),
 '40001','REPERAGE_CONFLICT','le calage d’une autre affaire de la même entreprise est refusé');

reset role;
-- The manual tab commits a nearby point without changing the generation of the register.
select * from dblink('rep_fixture',format('select public.record_takeoff_measured_calage(%L,%L,%L,%L,%L,1)',
 pg_temp.f(1),pg_temp.f(10),pg_temp.f(26),'',pg_temp.op(26,1,'choose_reference')||'{"denominator":100,"scale_source":"hand"}')) as r(value text);
create function pg_temp.single26(x numeric) returns jsonb language sql as $$
 select jsonb_build_object('building','','frame',pg_temp.cal(26,1),'register_revision',1,'stack_revision',1,
   'verticals',jsonb_build_array(jsonb_build_object('vertical',null,'nature','EP','number','2','offset_count',0,'extra_m',0,
     'marks',jsonb_build_array(jsonb_set(pg_temp.mark(26,1),'{point,x}',to_jsonb(x))))))
$$;
select * from pg_temp.race(pg_temp.mark_sql(26,jsonb_build_array(jsonb_set(pg_temp.mark(26,1),'{point,x}','0.305'))),
 pg_temp.detect_sql(26,pg_temp.single26(0.30)),'REPERAGE_CONFLICT','pose à 3,5 cm face à une détection');
select * from pg_temp.race(pg_temp.detect_sql(26,pg_temp.single26(0.33)),pg_temp.detect_sql(26,pg_temp.single26(0.33)),
 'REPERAGE_CONFLICT','deux confirmations concurrentes du passage voisin dans la gaine');
select is((select count(*) from public.takeoff_vertical_marks where project_id=pg_temp.f(26)),2::bigint,
 'deux conduites distinctes à 18 cm sont possibles après un clic explicite');
select * from pg_temp.race(format('select public.apply_takeoff_page_calages(%L,%L,%L,1,2)',pg_temp.f(26),'',
 jsonb_build_array(jsonb_build_object('op','reset','fingerprint',pg_temp.snapshot(26)->'resets'->''->>'fingerprint'))),
 pg_temp.detect_sql(26,jsonb_set(pg_temp.single26(0.8),'{register_revision}','2')),'REPERAGE_CONFLICT','détection face au retrait du cadre');
set local role authenticated;
select throws_ok(pg_temp.detect_sql(22,pg_temp.detect_ops()),'42501','REPERAGE_FORBIDDEN','le membre des deux entreprises ne confirme pas dans B');
select throws_ok(pg_temp.detect_sql(25,jsonb_set(pg_temp.detect_ops(),'{verticals,0,marks,1,calage,revision}','999')),
 '40001','REPERAGE_CONFLICT','la seconde feuille périmée annule aussi le premier repère');
select is((select count(*) from public.takeoff_verticals where project_id=pg_temp.f(25)),1::bigint,'aucune liaison créée après conflit');
select throws_ok(pg_temp.detect_sql(25,pg_temp.detect_ops() ||
 jsonb_build_object('verticals',jsonb_build_array((pg_temp.detect_ops()->'verticals'->0)||'{"nature":"EU","number":"1","vertical":null}'))),
 '40001','REPERAGE_CONFLICT','id et génération de la verticale existante exigés');
select lives_ok(pg_temp.mark_sql(25,jsonb_build_array(pg_temp.mark(25,1))),'un autre clic place un repère après la détection');
select throws_ok(pg_temp.detect_sql(25,pg_temp.detect_ops()),'40001','REPERAGE_CONFLICT','la place déjà repérée interdit un doublon malgré la même génération de rubrique');
select lives_ok(pg_temp.mark_sql(25,jsonb_build_array(pg_temp.mark(25,1)||jsonb_build_object('op','remove','expect',
  (select jsonb_build_object('id',id,'revision',revision) from public.takeoff_vertical_marks where project_id=pg_temp.f(25))))),'le chiffreur libère le passage');
select throws_ok(pg_temp.detect_sql(25,jsonb_set(pg_temp.detect_ops(),'{verticals,0,extra_m}','0.7')),
 '40001','REPERAGE_CONFLICT','le complément du clic doit correspondre aux deux points du cadre');
select lives_ok(pg_temp.detect_sql(25,pg_temp.detect_ops()),'un clic crée le tronçon et ses deux repères');
select is((select revision from public.takeoff_vertical_registers where project_id=pg_temp.f(25)),2,'une génération de rubrique');
select is((select count(*) from public.takeoff_vertical_marks where project_id=pg_temp.f(25) and origin='detected'),2::bigint,'les deux repères détectés');
select is((select extra_length_m from public.takeoff_vertical_runs where project_id=pg_temp.f(25) and diameter='DN 80'),0.79::numeric,'complément horizontal mesuré dans le cadre');
select matches((select extra_note from public.takeoff_vertical_runs where project_id=pg_temp.f(25) and diameter='DN 80'),'2 coudes','deux coudes sur le tronçon');
select throws_ok(pg_temp.detect_sql(25,pg_temp.detect_ops()),'40001','REPERAGE_CONFLICT','rejouer une confirmation est refusé');
select throws_ok(pg_temp.detect_sql(25,jsonb_set(jsonb_set(pg_temp.detect_ops(),'{register_revision}','2'),
  '{verticals,0,vertical}',(select jsonb_build_object('id',id,'revision',2) from public.takeoff_verticals
   where project_id=pg_temp.f(25) and nature='EP'))),
 '40001','REPERAGE_CONFLICT','même avec la génération actuelle, le témoin absent ne remplace pas un repère confirmé');
reset role;
delete from public.takeoff_verticals where project_id=pg_temp.f(25) and nature='EP';
set local role authenticated;
select is((select count(*) from public.takeoff_vertical_marks where project_id=pg_temp.f(25)),0::bigint,'la cascade retire les repères détectés');
reset role;
insert into public.takeoff_building_levels(id,tenant_id,project_id,building,level,rank,altitude_nature,altitude_source,set_by,set_at)
  values(pg_temp.f(2503),pg_temp.f(10),pg_temp.f(25),'','R+3',2,'unknown','unknown',pg_temp.f(1),now());
update public.takeoff_vertical_runs set top_level_id=pg_temp.f(2503),top_level_label='R+3',material='Cuivre'
  where project_id=pg_temp.f(25) and vertical_id=pg_temp.f(2520);
set local role authenticated;
select lives_ok(pg_temp.detect_sql(25,jsonb_set(pg_temp.detect_ops(),'{register_revision}','2')||
  jsonb_build_object('verticals',jsonb_build_array(pg_temp.detect_ops()->'verticals'->0||jsonb_build_object(
    'nature','EU','number','1','material','PVC','vertical',jsonb_build_object('id',pg_temp.f(2520),'revision',2))))),
  'rattacher les deux passages à un tronçon plus long déjà en rubrique');
select is((select count(*) from public.takeoff_vertical_runs where project_id=pg_temp.f(25)
  and material='Cuivre' and top_level_id=pg_temp.f(2503) and extra_length_m=0.79),1::bigint,
  'le tronçon conserve sa borne supérieure et son matériau saisi, avec un seul complément');
reset role;
-- A new reading spans an existing change of diameter at R+2. The reference/upper pair is straight;
-- only the upper pair can receive a new horizontal allowance.
delete from public.takeoff_vertical_marks where project_id=pg_temp.f(25);
update public.takeoff_vertical_runs set top_level_id=pg_temp.f(2502),top_level_label='R+2',extra_length_m=0,extra_note=null
 where project_id=pg_temp.f(25);
insert into public.takeoff_vertical_runs(tenant_id,project_id,vertical_id,position,bottom_level_id,bottom_level_label,top_level_id,top_level_label,diameter)
 values(pg_temp.f(10),pg_temp.f(25),pg_temp.f(2520),1,pg_temp.f(2502),'R+2',pg_temp.f(2503),'R+3','DN 70');
insert into public.takeoff_level_plans(tenant_id,project_id,level_id,source_kind,source_id,content_hash,page,document_name,basis,set_by,set_at)
 values(pg_temp.f(10),pg_temp.f(25),pg_temp.f(2503),'plan_file',pg_temp.f(2512),repeat('a',64),1,'Fictif.pdf','printed',pg_temp.f(1),now());
set local role authenticated;
select lives_ok(format('select public.apply_takeoff_vertical_marks(%L,%L,1,3)',pg_temp.f(25),jsonb_build_array(
  pg_temp.mark(25,1)||'{"point":{"x":0.43,"y":0.3}}')),'repère manuel de la même verticale à 6 points');
create function pg_temp.split_ops(upper_x numeric) returns jsonb language sql as $$
 select jsonb_set(pg_temp.detect_ops(),'{register_revision}','3')||jsonb_build_object('verticals',jsonb_build_array(jsonb_build_object(
   'nature','EU','number','1','vertical',jsonb_build_object('id',pg_temp.f(2520),'revision',3),
   'offset_count',case when upper_x=0.3 then 0 else 1 end,'extra_m',(upper_x-0.3)*200*25.4/72000*100,
   'marks',jsonb_build_array(pg_temp.mark(25,1)||jsonb_build_object('point','{"x":0.4,"y":0.3}'::jsonb,
     'expect',(select jsonb_build_object('id',id,'revision',revision) from public.takeoff_vertical_marks where project_id=pg_temp.f(25) and level_id=pg_temp.f(2501))),
     pg_temp.mark(25,2),jsonb_set(pg_temp.mark(25,2),'{point,x}',to_jsonb(upper_x))||jsonb_build_object('level_id',pg_temp.f(2503))))))
$$;
select lives_ok(pg_temp.detect_sql(25,pg_temp.split_ops(0.3)),'une chaîne droite réutilise le repère manuel et traverse deux tronçons');
select is((select count(*) from public.takeoff_vertical_marks where project_id=pg_temp.f(25) and origin='hand' and x=86),1::bigint,
 'le repère manuel à 21 cm conserve sa position et sa provenance');
select is((select sum(extra_length_m) from public.takeoff_vertical_runs where project_id=pg_temp.f(25)),0::numeric,'aucun complément sur les deux tronçons droits');
reset role;
delete from public.takeoff_vertical_marks where project_id=pg_temp.f(25) and origin='detected';
update public.takeoff_vertical_registers set revision=3 where project_id=pg_temp.f(25);
set local role authenticated;
select lives_ok(pg_temp.detect_sql(25,pg_temp.split_ops(0.5)),'la seconde paire porte seule le dévoiement');
select is((select array_agg(extra_length_m order by position) from public.takeoff_vertical_runs where project_id=pg_temp.f(25)),
 array[0,1.41]::numeric[],'chaque tronçon conserve sa longueur propre');
select is((select extra_note from public.takeoff_vertical_runs where project_id=pg_temp.f(25) and position=1),
 '1 dévoiement · 2 coudes','la note appartient au seul tronçon dévoyé');

-- A riser confirmed on its first level, then on every level: its tronçons and its marks together, or neither.
reset role;
delete from public.takeoff_verticals where project_id=pg_temp.f(25);
update public.takeoff_vertical_registers set revision=5 where project_id=pg_temp.f(25);
set local role authenticated;
create function pg_temp.riser_mark(i integer) returns jsonb language sql as $$
 select pg_temp.mark(25,least(i,2))||jsonb_build_object('level_id',pg_temp.f(2500+i),'point',case when i=1 then '{"x":0.4,"y":0.3}' else '{"x":0.3,"y":0.4}' end::jsonb,'expect',null)
$$;
-- The tronçon from a level to the next one, with its stored id when it has one.
create function pg_temp.riser_run(i integer,typed numeric) returns jsonb language sql as $$
 select jsonb_build_object('id',(select id from public.takeoff_vertical_runs where project_id=pg_temp.f(25) and bottom_level_id=pg_temp.f(2500+i)),
   'bottom_level_id',pg_temp.f(2500+i),'top_level_id',pg_temp.f(2501+i),'crosses_top_slab',true,'typed_height_m',typed,'extra_length_m',0,
   'extra_note',case when typed is not null then '3,50 m par niveau, par défaut' end,'material','FONTE','diameter','DN 100')
$$;
-- The sheets and the marks as the screen reads them now.
create function pg_temp.riser_plan() returns text language sql as $$
 select public.read_takeoff_reperage(pg_temp.f(25))->'resets'->''->>'fingerprint'
$$;
create function pg_temp.riser_sql(rev integer,stack integer,runs jsonb,variadic marks integer[]) returns text language sql as $$
 select format('select public.confirm_takeoff_risers(%L,%L,''[]'',%L)',pg_temp.f(25),pg_temp.detect_ops()||jsonb_build_object('register_revision',rev,'stack_revision',stack,'fingerprint',pg_temp.riser_plan(),
   'verticals',case when marks='{0}' then '[]' else jsonb_build_array(jsonb_build_object('nature','EU','number','7','material','FONTE','diameter','DN 100','offset_count',0,'extra_m',0,
     'vertical',null,'marks',(select jsonb_agg(pg_temp.riser_mark(i)) from unnest(marks) i))) end),
   jsonb_build_array(jsonb_build_object('id',(select id from public.takeoff_verticals where project_id=pg_temp.f(25)),'nature','EU','number','7','shaft',null,'note',null,'runs',runs)))
$$;
create function pg_temp.riser_state() returns jsonb language sql as $$
 select jsonb_build_object('revision',(select revision from public.takeoff_vertical_registers where project_id=pg_temp.f(25)),
   'runs',(select jsonb_agg(jsonb_build_array(bottom_level_label,top_level_label,typed_height_m,extra_note) order by position) from public.takeoff_vertical_runs where project_id=pg_temp.f(25)),
   'marks',(select count(*) from public.takeoff_vertical_marks where project_id=pg_temp.f(25) and origin='detected'))
$$;
select lives_ok(pg_temp.riser_sql(5,1,jsonb_build_array(pg_temp.riser_run(1,3.5)),1),'une colonne confirmée sur un seul niveau, sa hauteur avec son repère');
select is(pg_temp.riser_state(),'{"revision":7,"runs":[["R+1","R+2",3.5,"3,50 m par niveau, par défaut"]],"marks":1}'::jsonb,'le repère n’ajoute aucun tronçon au sien');
select throws_ok(pg_temp.riser_sql(7,2,jsonb_build_array(pg_temp.riser_run(1,3.5),pg_temp.riser_run(2,null)),0),
 '40001','TAKEOFF_VERTICAL_REGISTER_CONFLICT','les niveaux ont changé : refusé, même sans repère à poser');
select throws_ok(pg_temp.riser_sql(6,1,jsonb_build_array(pg_temp.riser_run(1,3.5),pg_temp.riser_run(2,null)),2,3),
 '40001','TAKEOFF_VERTICAL_REGISTER_CONFLICT','un autre membre a enregistré la rubrique : refusé');
select throws_ok(pg_temp.riser_sql(7,1,jsonb_build_array(pg_temp.riser_run(1,3.5),pg_temp.riser_run(2,null)),1,2),
 '40001','REPERAGE_CONFLICT','un repère posé entre-temps refuse aussi les tronçons');
select is(pg_temp.riser_state(),'{"revision":7,"runs":[["R+1","R+2",3.5,"3,50 m par niveau, par défaut"]],"marks":1}'::jsonb,'un refus ne laisse rien derrière lui');
select throws_ok(replace(pg_temp.riser_sql(7,1,jsonb_build_array(pg_temp.riser_run(1,3.5),pg_temp.riser_run(2,null)),0),pg_temp.riser_plan(),'lu avant le recalage'),
 '40001','REPERAGE_CONFLICT','une feuille recalée ou un repère déplacé entre-temps refuse des hauteurs seules');
select is(pg_temp.riser_state(),'{"revision":7,"runs":[["R+1","R+2",3.5,"3,50 m par niveau, par défaut"]],"marks":1}'::jsonb,'et la rubrique reste comme elle était');
select lives_ok(pg_temp.riser_sql(7,1,jsonb_build_array(pg_temp.riser_run(1,3.5),pg_temp.riser_run(2,null)),2,3),'les seuls niveaux qui manquent s’ajoutent');
select is(pg_temp.riser_state(),'{"revision":9,"runs":[["R+1","R+2",3.5,"3,50 m par niveau, par défaut"],["R+2","R+3",null,null]],"marks":3}'::jsonb,
 'chaque niveau est compté une fois, la hauteur du premier reste');
select is((select array_agg(has_function_privilege(role,'public.confirm_takeoff_risers(uuid,jsonb,jsonb,jsonb)','execute') order by role)
 from unnest(array['anon','authenticated','service_role']) role),array[false,true,false],'réservé aux membres connectés');
reset role;
select dblink_disconnect('rep_a');
select dblink_disconnect('rep_b');
select dblink_disconnect('rep_fixture');
select * from finish();
rollback;

-- Remove only the committed fictional scope and its signup tenants, after the test transaction released its row locks.
begin;
delete from public.estimate_projects where id::text like 'cb030000-%';
do $cleanup$ declare entry record; ids uuid[]:=array(select id from public.tenants where slug in ('reperage-test-a','reperage-test-b')
 or (created_by::text like 'cb030000-%' and slug='signup-'||created_by::text));
begin
  for entry in select c.table_schema,c.table_name from information_schema.columns c join information_schema.tables t using(table_schema,table_name)
    where c.table_schema in ('public','private') and c.column_name='tenant_id' and t.table_type='BASE TABLE' and c.table_name not in ('tenants','audit_logs')
  loop execute format('delete from %I.%I where tenant_id=any($1)',entry.table_schema,entry.table_name) using ids; end loop;
  delete from public.audit_logs where tenant_id=any(ids);
  delete from public.tenants where id=any(ids);
end $cleanup$;
delete from public.profiles where id::text like 'cb030000-%';
delete from auth.users where id::text like 'cb030000-%';
commit;
