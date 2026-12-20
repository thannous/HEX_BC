begin;
create extension if not exists pgtap with schema extensions;
set local search_path=extensions,public,pg_catalog;
select no_plan();
create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('be590000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,email_confirmed_at) values(pg_temp.f(1),'brief-sync@example.test',now());
select set_config('request.jwt.claim.sub',pg_temp.f(1)::text,true);
insert into public.estimate_projects(id,tenant_id,user_id,name)
  select pg_temp.f(n),tenant_id,pg_temp.f(1),'Atelier fictif' from public.tenant_memberships,generate_series(20,21) n
    where user_id=pg_temp.f(1) and is_default;
insert into public.affaire_intake_uploads(id,project_id,created_by,status)
  values(pg_temp.f(100),pg_temp.f(20),pg_temp.f(1),'ready');
insert into public.affaire_intake_documents(id,upload_id,file_name,upload_status,classification_status,classification_source,document_kind)
  select pg_temp.f(n),pg_temp.f(100),'Dessin '||n||'.pdf','uploaded','classified','manual','plans' from generate_series(31,32) n;
insert into public.affaire_briefs(id,project_id,upload_id,status,summary,project_object,assumptions)
  values(pg_temp.f(2),pg_temp.f(20),pg_temp.f(100),'a_confirmer','Résumé','Atelier',
   '["Ancienne zone","Réouverture","Choix accepté","Question client","Critique","Local chauffage ECS"]');
set constraints sync_brief_register_on_change immediate;
select is(count(*),6::bigint,'draft suggestions are created once') from public.affaire_register_entries where project_id=pg_temp.f(20);
create temp view points as select * from public.affaire_register_entries where project_id=pg_temp.f(20);
update points set status='validated' where text='Choix accepté';
update points set status='clarify_with_client' where text='Question client';
update points set severity='critical' where text='Critique';
insert into public.affaire_register_events(entry_id,event_type,actor_user_id) select id,'status_changed',pg_temp.f(1) from points where text='Réouverture';
insert into public.affaire_register_entries(project_id,kind,text,scope_label)
  values(pg_temp.f(20),'assumption','Ajout manuel','Atelier'),(pg_temp.f(21),'assumption','Ancienne zone','Atelier');
set constraints sync_brief_register_on_change deferred;
update public.affaire_briefs set assumptions='["Local chauffage ECS","Client à confirmer","À contrôler","Ajout manuel"]',
  scope='["Lot énergie — Local technique ECS : détail"]',
  generation_metadata='{"scope_instruction":{"text":"Local chauffage uniquement (atelier)","mode":"areas"}}',
  vigilance_points='["À contrôler","Vérifier le chevauchement"]',
  missing_elements='["DPGF manquante."]' where id=pg_temp.f(2);
insert into public.affaire_brief_source_links(tenant_id,project_id,brief_id,source_document_id,block_key,entry_index,source_file_name)
  select b.tenant_id,b.project_id,b.id,pg_temp.f(n),k,i,'Dessin '||n||'.pdf' from public.affaire_briefs b,
  (values (31,'scope',0),(31,'vigilance_points',1),(32,'vigilance_points',1)) v(n,k,i) where b.id=pg_temp.f(2);
set constraints sync_brief_register_on_change immediate;
select ok(is_active,'edits cannot retire previous suggestions') from points where text='Ancienne zone';
update public.affaire_briefs set status='confirme',confirmed_by=pg_temp.f(1),confirmed_at=now() where id=pg_temp.f(2);
select set_eq($$select text from points where not is_active$$,
  $$values ('Ancienne zone'),('Local chauffage ECS')$$,'only superseded or corroborated scope labels leave the queue');
select is(count(*),2::bigint,'technical checks win over duplicate assumptions') from points where code='brief_vigilance' and is_active;
select is(jsonb_array_length(metadata#>'{briefLink,sources}'),2,'all evidence is retained') from points where text='Vérifier le chevauchement';
select is(count(*),1::bigint,'manual point not duplicated') from points where text='Ajout manuel';
select ok(not exists(select 1 from points where kind='missing_piece'),'no competing gap for an inventory item');
select ok(exists(select 1 from points where text='Client à confirmer' and is_active and status='open'),'a confirmed brief is not an answer');
select is(status,'validated','decision preserved') from points where text='Choix accepté';
select is(status,'clarify_with_client','client still pending') from points where text='Question client';
select ok(is_active,'no cross-project effect') from public.affaire_register_entries where project_id=pg_temp.f(21);
select is(count(*),2::bigint,'both retirements are traceable') from public.affaire_register_events where project_id=pg_temp.f(20) and event_type='deactivated';
create temp table tally as select count(*) n from public.affaire_register_events where project_id=pg_temp.f(20);
select private.sync_brief_register(pg_temp.f(2),true);
select is(count(*),(select n from tally),'replay emits no duplicates') from public.affaire_register_events where project_id=pg_temp.f(20);
update points set status='rejected' where text='À contrôler';
insert into public.affaire_brief_source_links(tenant_id,project_id,brief_id,source_document_id,block_key,entry_index,source_file_name)
  select tenant_id,project_id,id,pg_temp.f(31),'vigilance_points',0,'Dessin 31.pdf' from public.affaire_briefs where id=pg_temp.f(2);
select private.sync_brief_register(pg_temp.f(2),true);
select private.sync_brief_register(pg_temp.f(2),true);
select set_eq($$select status from points where text='À contrôler'$$,$$values ('rejected'),('open')$$,'new evidence keeps decision and raises a separate review');
select is(count(*),2::bigint,'one review only') from points where text='À contrôler';
insert into public.affaire_brief_source_links(tenant_id,project_id,brief_id,source_document_id,block_key,entry_index,source_file_name)
  select tenant_id,project_id,id,pg_temp.f(32),'vigilance_points',0,'Dessin 32.pdf' from public.affaire_briefs where id=pg_temp.f(2);
select private.sync_brief_register(pg_temp.f(2),true);
select is(jsonb_array_length(metadata#>'{briefLink,sources}'),2,'a further source updates the open check in place')
  from points where text='À contrôler' and status='open';
select is(count(*),2::bigint,'no second open check for the same statement') from points where text='À contrôler';
update public.affaire_briefs set generation_metadata='{"scope_instruction":{"text":"Hors local chauffage","mode":"filters"}}',
  vigilance_points='[]' where id=pg_temp.f(2);
select ok(not is_active,'a metadata-only change is not a new confirmation') from points where text='Local chauffage ECS';
select private.sync_brief_register(pg_temp.f(2),true);
select ok(is_active,'the scope no longer covers the label') from points where text='Local chauffage ECS';
select ok(is_active,'an outstanding check survives regeneration') from points where text='Vérifier le chevauchement';
select ok(not has_function_privilege('authenticated','private.sync_brief_register(uuid,boolean)','execute')
  and not has_function_privilege('anon','private.sync_brief_register(uuid,boolean)','execute'),'no new client grant');
select throws_ok($$update points set status='validated',metadata='{}' where text='Client à confirmer'$$,
  'P0001','AFFAIRE_BRIEF_REGISTER_CHANGED','a stale decision cannot erase new evidence');
update public.affaire_briefs set generation_metadata='{"scope_instruction":{"text":"Local chauffage uniquement, sauf l’ECS","mode":"areas"}}' where id=pg_temp.f(2);
select private.sync_brief_register(pg_temp.f(2),true);
select ok(is_active,'an exception is not confirmation') from points where text='Local chauffage ECS';
insert into public.affaire_register_entries(project_id,kind,scope_label,text,sync_key,status,code,origin_kind,metadata)
  values(pg_temp.f(20),'missing_piece','Atelier','CCTP absent','missing_piece:missing_cctp','rejected',
   'missing_cctp','system','{"documentDecision":{"choices":[{"reason":"not_supplied"}]}}');
insert into public.affaire_intake_documents(id,upload_id,file_name,upload_status,classification_status,classification_source,document_kind)
  values(pg_temp.f(33),pg_temp.f(100),'Notice.pdf','uploaded','classified','manual','cctp');
set constraints review_register_document_arrival immediate;
select is(status,'rejected','a new file never overwrites an explicit answer') from points where code='missing_cctp';
select is(count(*),1::bigint,'new evidence creates a separate pending check') from points
  where code='brief_vigilance' and status='open' and source_document_id=pg_temp.f(33);
select set_config('request.jwt.claims','{"role":"service_role"}',true);
select public.reconcile_affaire_plan_gap(pg_temp.f(20),null);
update points set status='rejected',metadata='{"documentDecision":{"choices":[{"reason":"absent"}]}}' where code='missing_plans';
insert into public.affaire_intake_documents(id,upload_id,file_name,upload_status,classification_status,classification_source,document_kind,storage_path,size_bytes)
  values(pg_temp.f(34),pg_temp.f(100),'Dessin.pdf','uploaded','classified','manual','plans','demo/dessin.pdf',8);
insert into storage.objects(bucket_id,name,metadata) values('affaire-intake','demo/dessin.pdf','{"size":8}');
select public.reconcile_affaire_plan_gap(pg_temp.f(20),null);
select ok(is_active and status='rejected','a received plan retains the previous decision') from points where code='missing_plans';
select is(count(*),1::bigint,'the new plan has a separate review') from points where code='brief_vigilance' and source_document_id=pg_temp.f(34);
update points set status='validated',metadata=jsonb_build_object('documentDecision',jsonb_build_object('choices',
  jsonb_build_array(jsonb_build_object('reason','found','documentId',pg_temp.f(31))))) where code='missing_plans';
select public.reconcile_affaire_plan_gap(pg_temp.f(20),null);
select is(status,'validated','a member can identify an uploaded document without waiting for its plan copy')
  from points where code='missing_plans';
update public.affaire_intake_documents set deleted_at=now(),upload_status='rejected' where id=pg_temp.f(31);
select public.reconcile_affaire_plan_gap(pg_temp.f(20),null);
select public.reconcile_affaire_plan_gap(pg_temp.f(20),null);
select ok(is_active and status='open','a different plan cannot replace the removed evidence') from points where code='missing_plans';
select is(count(*),1::bigint,'the initial answer is in the event trail') from public.affaire_register_events
  where project_id=pg_temp.f(20) and before_payload#>>'{documentDecision,choices,0,documentId}'=pg_temp.f(31)::text;
select * from finish();
rollback;
