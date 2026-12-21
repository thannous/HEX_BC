begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('ae590000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into auth.users(id,email,email_confirmed_at) values(pg_temp.f(1),'notes@example.test',now());
create temp table fixture as select tenant_id from public.tenant_memberships where user_id=pg_temp.f(1) and is_default;
insert into public.estimate_projects(id,tenant_id,user_id,name)
  select pg_temp.f(n),tenant_id,pg_temp.f(1),'Atelier fictif' from fixture,generate_series(20,21) n;
create function pg_temp.snapshot() returns jsonb language sql as $$
  select public.read_affaire_intake_brief_inputs(pg_temp.f(20),true)
$$;
insert into public.affaire_intake_uploads(id,project_id,created_by,status)
  values(pg_temp.f(100),pg_temp.f(20),pg_temp.f(1),'ready');

insert into public.affaire_register_entries(project_id,kind,text,scope_label,id,status,metadata)
  values(pg_temp.f(20),'assumption','Chauffage','Atelier',pg_temp.f(30),'open','{}'),
        (pg_temp.f(20),'assumption','Ancienne réponse','Atelier',pg_temp.f(31),'validated','{"resolution":"Privé"}'),
        (pg_temp.f(21),'assumption','Autre dossier','Autre',pg_temp.f(32),'validated','{"briefReason":"Autre"}');
create temp table baseline as select pg_temp.snapshot() as initial;
select ok(not (pg_temp.snapshot() ? 'register_decisions'), 'old and unrelated choices leave the snapshot intact');
update public.affaire_register_entries set status='clarify_with_client',metadata='{"briefReason":"Privé"}' where id=pg_temp.f(30);
select is(pg_temp.snapshot(),(select initial from baseline),'a pending question is not a decision');
update public.affaire_register_entries set status='rejected',metadata='{"briefReason":"Hors lot","memo":"Privé"}' where id=pg_temp.f(30);
select ok(public.intake_requires_validated_documents(pg_temp.f(20)), 'first reason enables manual refresh');
select is(pg_temp.snapshot()->'register_decisions',jsonb_build_array(jsonb_build_object(
  'id',pg_temp.f(30),'subject','Chauffage','reason','Hors lot','source',null,'proofs','[]'::jsonb,'status','rejected')), 'only the business reason is exported');
select isnt(pg_temp.snapshot()->>'revision',(select initial->>'revision' from baseline),'decisions invalidate in-flight drafts');
create temp table rejected as select pg_temp.snapshot() as initial;
update public.affaire_register_entries set status='validated',metadata='{"briefReason":"Coordination uniquement"}' where id=pg_temp.f(30);
select isnt(pg_temp.snapshot()->>'revision',(select initial->>'revision' from rejected),'corrected decisions get a fresh digest');
select ok(not has_function_privilege('authenticated','private.brief_decision_inputs(uuid)','EXECUTE') and
  not has_function_privilege('anon','public.read_affaire_intake_brief_inputs(uuid,boolean)','EXECUTE') and
  has_function_privilege('service_role','public.read_affaire_intake_brief_inputs(uuid,boolean)','EXECUTE'), 'input access stays service only');
select throws_ok($q$insert into public.affaire_briefs(id,project_id,upload_id,status,summary,project_object,generation_metadata)
  values(pg_temp.f(2),pg_temp.f(20),pg_temp.f(100),'a_confirmer','Résumé','Atelier',
    jsonb_build_object('input_revision',pg_temp.snapshot()->>'revision'))$q$,
  '40001','INTAKE_BRIEF_INPUT_CHANGED','an old worker cannot ignore decisions');
create temp view decisions as select jsonb_build_object('input_revision',pg_temp.snapshot()->>'revision',
  'decision_review',jsonb_build_object('method','manual','items',jsonb_build_array(
    (pg_temp.snapshot()#>'{register_decisions,0}')||'{"target":"record","effect":"Coordination uniquement","conflict":null}'::jsonb))) as data;
insert into public.affaire_briefs(id,project_id,upload_id,status,summary,project_object,generation_metadata)
  select pg_temp.f(2),pg_temp.f(20),pg_temp.f(100),'a_confirmer','Résumé','Atelier',data from decisions;
update private.affaire_intake_contracts set published_brief_id=pg_temp.f(2),published_upload_id=pg_temp.f(100),
  published_revision=pg_temp.snapshot()->>'revision' where project_id=pg_temp.f(20);
select is(private.intake_brief_state(pg_temp.f(20),true),'current','selection uses the latest locked inputs');
select throws_ok($q$update public.affaire_briefs set generation_metadata='{}' where id=pg_temp.f(2)$q$,
  '40001','INTAKE_BRIEF_INPUT_CHANGED','old client cannot erase the review');
select throws_ok($q$update public.affaire_briefs set generation_metadata=jsonb_set(generation_metadata,
  '{decision_review,accepted}',jsonb_build_array(pg_temp.f(29))) where id=pg_temp.f(2)$q$,
  '40001','INTAKE_BRIEF_INPUT_CHANGED','unknown selections are refused');
select throws_ok($q$update public.affaire_briefs set generation_metadata=jsonb_set(generation_metadata,
  '{decision_review,accepted}',jsonb_build_array(pg_temp.f(30))) where id=pg_temp.f(2)$q$,
  '40001','INTAKE_BRIEF_INPUT_CHANGED','history-only answers cannot become instructions');
select throws_ok($q$update public.affaire_briefs set status='confirme',confirmed_by=pg_temp.f(1),confirmed_at=now()
  where id=pg_temp.f(2)$q$,'40001','INTAKE_BRIEF_INPUT_CHANGED','confirmation needs an explicit choice');
update public.affaire_briefs set generation_metadata=jsonb_set(generation_metadata,'{decision_review,accepted}','[]') where id=pg_temp.f(2);
select lives_ok($q$update public.affaire_briefs set status='confirme',confirmed_by=pg_temp.f(1),confirmed_at=now()
  where id=pg_temp.f(2)$q$,'an explicit empty selection permits confirmation');
update public.affaire_register_entries set status='open',metadata='{}' where id=pg_temp.f(30);
select ok(not (pg_temp.snapshot() ? 'register_decisions'),'reopened choices are withdrawn from the next generation');
select throws_ok($q$update public.affaire_briefs set status='confirme',confirmed_by=pg_temp.f(1),confirmed_at=now()
  where id=pg_temp.f(2)$q$,'40001','INTAKE_BRIEF_INPUT_CHANGED','reopening invalidates confirmation');
-- Use the real reservation, service publication and receipt for a first brief.
select set_config('request.jwt.claim.sub',pg_temp.f(1)::text,true);
insert into public.affaire_intake_uploads(id,project_id,created_by,status)
  values(pg_temp.f(101),pg_temp.f(21),pg_temp.f(1),'deposited');
insert into public.affaire_intake_documents(upload_id,file_name,upload_status,classification_status,classification_source,document_kind)
  values(pg_temp.f(101),'Atelier.pdf','uploaded','classified','manual','cctp');
create function pg_temp.first_publication() returns text language plpgsql as $$
declare press record; s jsonb; draft jsonb;
begin
  select * into strict press from public.start_affaire_intake_analysis(pg_temp.f(21),false);
  if press.outcome<>'brief_only' or press.piece_count<>0 then return press.outcome; end if;
  perform public.claim_affaire_intake_analysis_launch(pg_temp.f(3),press.launch_id);
  s:=public.read_affaire_intake_brief_inputs(pg_temp.f(21));
  draft:=jsonb_build_object('summary','Synthèse','project_object','Atelier','last_generated_at',now(),
    'generation_metadata',jsonb_build_object('input_revision',s->>'revision',
      'decision_review',jsonb_build_object('method','ai','items',jsonb_build_array(
        (s#>'{register_decisions,0}')||'{"target":"estimate","effect":"Tarif de référence","conflict":null}'::jsonb))));
  perform public.publish_affaire_intake_brief(press.launch_id,pg_temp.f(3),null,s->>'revision',null,draft,'[]');
  perform public.finish_affaire_intake_upload_attempt(press.launch_id,pg_temp.f(3),'ready',now());
  return press.outcome;
end;
$$;
select is(pg_temp.first_publication(),'brief_only','first publication handles a decision without repeating document analysis');
select lives_ok($q$update public.affaire_briefs set generation_metadata=jsonb_set(generation_metadata,
  '{decision_review,accepted}',jsonb_build_array(pg_temp.f(32))) where project_id=pg_temp.f(21)$q$,
  'a current proposal can be accepted by id');
select is((select outcome from public.start_affaire_intake_analysis(pg_temp.f(21),false)),'nothing_waiting',
  'no second launch for unchanged decisions');
update public.affaire_register_entries set metadata='{"briefReason":"Autre","documentDecision":{"choices":[{"documentId":"ae590000-0000-4000-8000-000000000033"}]}}'
  where id=pg_temp.f(32);
select is(public.read_affaire_intake_brief_state(pg_temp.f(21)),'required','a different supporting file invalidates an identical answer');
select throws_ok($q$update public.affaire_briefs set generation_metadata=jsonb_set(generation_metadata,
  '{decision_review,accepted}','[]') where project_id=pg_temp.f(21)$q$,
  '40001','INTAKE_BRIEF_INPUT_CHANGED','an obsolete proposal cannot change the instruction');
select throws_ok($q$update public.affaire_briefs set generation_metadata=jsonb_set(generation_metadata,
  '{scope_instruction}','{"mode":"areas","text":"Hors toiture"}') where project_id=pg_temp.f(21)$q$,
  '40001','INTAKE_BRIEF_INPUT_CHANGED','an unchanged selection cannot apply a stale instruction');
select * from finish();
rollback;
