begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();
create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('ae6a0000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,email_confirmed_at) values
  (pg_temp.f(1),'intake-ai@example.test',now()), (pg_temp.f(2),'other-intake-ai@example.test',now());
insert into public.estimate_projects(id,tenant_id,user_id,name)
  select scope.id,member.tenant_id,member.user_id,scope.name
  from public.tenant_memberships member
  cross join (values (pg_temp.f(20),'Dossier fictif'), (pg_temp.f(21),'Autre dossier fictif'),
    (pg_temp.f(22),'Dossier fictif vidé')) scope(id,name)
  where member.user_id=pg_temp.f(1) and member.is_default;
insert into public.affaire_intake_uploads(id,project_id,created_by,status) values(pg_temp.f(30),pg_temp.f(20),pg_temp.f(1),'deposited');
insert into public.affaire_intake_documents(upload_id,file_name,upload_status,classification_status)
values (pg_temp.f(30),'A.png','uploaded','awaiting_launch');
create function pg_temp.tenant(actor uuid default pg_temp.f(1)) returns uuid language sql stable as $$
  select tenant_id from public.tenant_memberships where user_id=actor and is_default
$$;
create function pg_temp.start_batch(selection jsonb, is_retry boolean default false, actor uuid default pg_temp.f(1))
returns table(outcome text, batch_id uuid, piece_count integer) language sql as $$
  select * from public.start_affaire_intake_ai_batch(pg_temp.f(20),pg_temp.tenant(),actor,selection,is_retry)
$$;

set local role service_role;
select is((select outcome from pg_temp.start_batch('{"source":"rules_only","phase":"brief"}')),
  'needs_validation','the brief cannot reserve a batch while a new piece awaits classification');
select throws_ok($$select pg_temp.start_batch('{"source":"rules_only"}',true,pg_temp.f(2))$$,
  '42501','INTAKE_LAUNCH_FORBIDDEN','the payer must belong to the target affaire');
create temp table paid as select result.* from pg_temp.start_batch(
  '{"source":"personal_api_key","preferences":{"model":"gpt-6.2-sol","reasoningEffort":"medium"},"connection":{"id":"fixture","version":2}}'
) as result;
select is((select outcome from paid),'launched','the trusted reservation atomically attaches the payer to the launch');
select is(auth.uid(),null::uuid,'delegated authentication is restored after the RPC');
select is((select outcome from pg_temp.start_batch('{"source":"rules_only"}')),'already_running',
  'a second press cannot replace the accepted selection');

-- Make it overdue enough for either old worker operation.
update public.affaire_intake_uploads set created_at=now()-interval '31 minutes',next_retry_at=null
  where id=(select batch_id from paid);
select is((select count(*) from public.claim_affaire_intake_analysis_launch(pg_temp.f(38)) where upload_id=(select batch_id from paid)),0::bigint,
  'an old queue sweep cannot take the recorded launch');
select is((select count(*) from public.claim_affaire_intake_analysis_launch(pg_temp.f(39),(select batch_id from paid))),0::bigint,
  'the old worker cannot take a specific recorded launch');
select is((select status from public.affaire_intake_uploads where id=(select batch_id from paid)),
  'launch_queued','old claims leave the recorded launch queued');
-- If this suite is run against the old schema, undo its unauthorized claim so
-- the stop assertion can fail independently.
update public.affaire_intake_uploads set status='launch_queued',attempt_count=0,
  processing_lease_token=null,processing_lease_expires_at=null
  where id=(select batch_id from paid) and status='launch_processing';
select is(public.stop_affaire_intake_analysis((select batch_id from paid),null),null::text,
  'the old worker cannot retire an overdue recorded launch');
select is((select status from public.affaire_intake_uploads where id=(select batch_id from paid)),
  'launch_queued','the recorded launch is still queued');

select is((select attempt_count from public.claim_affaire_intake_analysis_launch_v2(pg_temp.f(40),(select batch_id from paid))),1,
  'the new worker can claim the recorded launch');
select ok(not has_function_privilege('authenticated','public.start_affaire_intake_ai_batch(uuid,uuid,uuid,jsonb,boolean)','execute')
  and not has_function_privilege('authenticated','public.read_affaire_intake_ai_batch(uuid,uuid,uuid,uuid)','execute')
  and not has_function_privilege('authenticated','public.reserve_affaire_intake_ai_call(uuid,uuid,uuid,uuid,uuid,text,text,text,bigint)','execute')
  and not has_function_privilege('anon','public.settle_affaire_intake_ai_call(uuid,uuid,uuid,uuid,uuid,uuid,text,bigint)','execute')
  and not has_function_privilege('authenticated','public.finish_affaire_intake_ai_retry(uuid,uuid,uuid,uuid)','execute')
  and not has_function_privilege('authenticated','public.claim_affaire_intake_analysis_launch_v2(uuid,uuid)','execute')
  and not has_function_privilege('authenticated','public.stop_affaire_intake_analysis_v2(uuid,uuid)','execute'),
  'only the server creates, reads and spends a batch');

create function pg_temp.read_batch(batch_id uuid) returns jsonb language sql as $$
  select public.read_affaire_intake_ai_batch(batch_id,pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1))
$$;
select is(public.read_affaire_intake_ai_batch((select batch_id from paid),pg_temp.tenant(pg_temp.f(2)),pg_temp.f(20),pg_temp.f(1)),
  null::jsonb,'a valid id reveals no selection for the wrong tenant');
select is(public.read_affaire_intake_ai_batch((select batch_id from paid),pg_temp.tenant(),pg_temp.f(21),pg_temp.f(1)),
  null::jsonb,'a valid id reveals no selection for the wrong project');
select is(public.read_affaire_intake_ai_batch((select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(2)),
  null::jsonb,'a valid id reveals no selection for the wrong payer');

-- The server records exactly the displayed dollar cents and rejects invalid service inputs.
create temp table personal_limit as select * from pg_temp.start_batch(
  '{"source":"personal_api_key","preferences":{"model":"gpt-6.3-astra"},"connection":{"id":"fixture","version":2},"ceilingNanoUsd":5410000000}',true);
select is((pg_temp.read_batch((select batch_id from personal_limit))->>'ceiling_nano_usd')::bigint,
  5410000000::bigint,'the authorized euro conversion is frozen for this batch');
select ok(public.reserve_affaire_intake_ai_call((select batch_id from personal_limit),pg_temp.tenant(),pg_temp.f(20),
  pg_temp.f(1),null,'classification','gpt-6.3-astra','high',5400000000) is not null,
  'a reservation can exceed the old fixed cap on this new batch');
select is(public.reserve_affaire_intake_ai_call((select batch_id from personal_limit),pg_temp.tenant(),pg_temp.f(20),
  pg_temp.f(1),null,'transcription','gpt-6.3-astra','high',10000001),null::uuid,
  'a resumed stage cannot exceed the remaining cent');
select is((pg_temp.read_batch((select batch_id from personal_limit))->>'remaining_nano_usd')::bigint,
  10000000::bigint,'refusal does not debit the last cent');
select throws_ok($$select pg_temp.start_batch(
  '{"source":"personal_api_key","preferences":{"model":"gpt-6.3-astra"},"connection":{"id":"fixture","version":2},"ceilingNanoUsd":10100001}',true)$$,
  '22023','INTAKE_SELECTION_INVALID','a fractional dollar cent cannot be admitted');
select throws_ok($$select pg_temp.start_batch('{"source":"rules_only","ceilingNanoUsd":5410000000}',true)$$,
  '22023','INTAKE_SELECTION_INVALID','rules cannot authorize a budget');

create temp table retried as select result.* from pg_temp.start_batch(
  '{"source":"personal_api_key","preferences":{"model":"gpt-6.1-terra","reasoningEffort":"high"},"connection":{"id":"second","version":3}}',true
) as result;
select is((pg_temp.read_batch((select batch_id from retried))->>'remaining_nano_usd')::bigint,
  2000000000::bigint,'an explicit retry gets a fresh independent budget');

create temp table held as select public.reserve_affaire_intake_ai_call(
  (select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),pg_temp.f(40),'classification','gpt-6.2-sol','medium',900000000) as call_id;
select ok((select call_id from held) is not null,'the first document holds its maximum cost');
select throws_ok($$select public.settle_affaire_intake_ai_call(
  (select batch_id from paid),pg_temp.tenant(pg_temp.f(2)),pg_temp.f(20),pg_temp.f(1),(select call_id from held),pg_temp.f(40),'fixture',0)$$,
  '42501','INTAKE_AI_RESERVATION_FORBIDDEN','a valid reservation cannot settle under another tenant');
select throws_ok($$select public.settle_affaire_intake_ai_call(
  (select batch_id from paid),pg_temp.tenant(),pg_temp.f(21),pg_temp.f(1),(select call_id from held),pg_temp.f(40),'fixture',0)$$,
  '42501','INTAKE_AI_RESERVATION_FORBIDDEN','a valid reservation cannot settle under another project');
select throws_ok($$select public.settle_affaire_intake_ai_call(
  (select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(2),(select call_id from held),pg_temp.f(40),'fixture',0)$$,
  '42501','INTAKE_AI_RESERVATION_FORBIDDEN','a valid reservation cannot settle under another payer');
select throws_ok($$select public.settle_affaire_intake_ai_call(
  (select batch_id from retried),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),(select call_id from held),pg_temp.f(40),'fixture',0)$$,
  '42501','INTAKE_AI_RESERVATION_FORBIDDEN','the receipt belongs to the original batch even within the same scope');
select throws_ok($$select public.settle_affaire_intake_ai_call(
  (select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),(select call_id from held),pg_temp.f(41),'fixture',0)$$,
  '42501','INTAKE_AI_RESERVATION_FORBIDDEN','the receipt belongs to the original lease');

select public.settle_affaire_intake_ai_call((select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),
  (select call_id from held),pg_temp.f(40),'gpt-6.2-sol-snapshot',300000000);
select public.settle_affaire_intake_ai_call((select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),
  (select call_id from held),pg_temp.f(40),'gpt-6.2-sol-snapshot',0);
select is((pg_temp.read_batch((select batch_id from paid))->>'remaining_nano_usd')::bigint,
  1700000000::bigint,'only one refund credits unused hold');
select ok(public.reserve_affaire_intake_ai_call(
  (select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),pg_temp.f(40),'transcription','gpt-6.1-terra','high',900000000) is not null,
  'an unsettled OCR hold survives an interrupted worker');
update public.affaire_intake_uploads set processing_lease_expires_at = now() - interval '1 min' where id=(select batch_id from paid);
select is((select attempt_count from public.claim_affaire_intake_analysis_launch_v2(pg_temp.f(41),(select batch_id from paid))),2,
  'another lease resumes the lot');
select is(pg_temp.read_batch((select batch_id from paid))#>>'{selection,connection,id}','fixture',
  'the resumed lot keeps the accepted connection');
select throws_ok($$select public.reserve_affaire_intake_ai_call(
  (select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),pg_temp.f(40),'brief','gpt-6.2-sol','medium',1)$$,'40001','INTAKE_LEASE_LOST',
  'a superseded lease cannot reserve a new request');
select is(public.reserve_affaire_intake_ai_call(
  (select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),pg_temp.f(41),'brief','gpt-6.2-sol','medium',800000001),null::uuid,
  'the entire batch stops before exceeding its ceiling');
select is(public.reserve_affaire_intake_ai_call(
  (select batch_id from paid),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),pg_temp.f(41),'brief','gpt-6.2-sol','medium',1),null::uuid,
  'an exhausted batch cannot resume spending on a smaller call');
select is((pg_temp.read_batch((select batch_id from paid))->>'remaining_nano_usd')::bigint,
  800000000::bigint,'refused calls do not consume budget');
select ok((pg_temp.read_batch((select batch_id from paid))->>'budget_stop_message') like '%plafond du lot%',
  'the batch keeps the reason for stopping in French');

update public.affaire_intake_uploads set processing_lease_expires_at = now() - interval '31 minutes'
  where id=(select batch_id from paid);
select is(public.stop_affaire_intake_analysis_v2((select batch_id from paid),null),'ai_connection_unavailable',
  'the new worker alone can retire an overdue recorded launch');

select throws_ok($$select public.finish_affaire_intake_ai_retry((select batch_id from retried),pg_temp.tenant(pg_temp.f(2)),pg_temp.f(20),pg_temp.f(1))$$,
  '42501','INTAKE_AI_BATCH_FORBIDDEN','a valid retry id cannot be closed from another tenant');
select throws_ok($$select public.finish_affaire_intake_ai_retry((select batch_id from retried),pg_temp.tenant(),pg_temp.f(21),pg_temp.f(1))$$,
  '42501','INTAKE_AI_BATCH_FORBIDDEN','a valid retry id cannot be closed from another project');
select throws_ok($$select public.finish_affaire_intake_ai_retry((select batch_id from retried),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(2))$$,
  '42501','INTAKE_AI_BATCH_FORBIDDEN','a valid retry id cannot be closed by another payer');
select is(pg_temp.read_batch((select batch_id from retried))->>'finished_at',null::text,
  'the refused closure attempts leave the retry open');
select public.finish_affaire_intake_ai_retry((select batch_id from retried),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1));
select throws_ok($$select public.reserve_affaire_intake_ai_call(
  (select batch_id from retried),pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),null,'brief','gpt-6.1-terra','high',1)$$,
  '40001','INTAKE_AI_BATCH_CLOSED','a finished retry admits no further request');

insert into public.affaire_intake_uploads(id,project_id,created_by,status) values(pg_temp.f(50),pg_temp.f(21),pg_temp.f(1),'deposited');
insert into public.affaire_intake_documents(id,upload_id,file_name,upload_status,classification_status)
  values(pg_temp.f(51),pg_temp.f(50),'Notice.pdf','uploaded','awaiting_launch');
create temp table classification_batch as select * from public.start_affaire_intake_ai_batch(
  pg_temp.f(21),pg_temp.tenant(),pg_temp.f(1),'{"source":"rules_only","phase":"classify"}',false);
select is((select outcome from classification_batch),'launched','the classification can start before validation');
select is((select count(*) from public.claim_affaire_intake_analysis_launch_v2(pg_temp.f(52),(select batch_id from classification_batch))),
  1::bigint,'the worker claims the classification batch');
update public.affaire_intake_documents set classification_status = 'classified', classification_source = 'heuristic',
  document_kind = 'cctp', confidence = 1 where id = pg_temp.f(51);
select ok(public.finish_affaire_intake_upload_attempt((select batch_id from classification_batch),pg_temp.f(52),'ready',clock_timestamp()),
  'classification closes without a brief publication receipt');
select is((select outcome from public.start_affaire_intake_ai_batch(
  pg_temp.f(21),pg_temp.tenant(),pg_temp.f(1),'{"source":"rules_only","phase":"brief"}',false)),
  'needs_validation','even a classified piece with full confidence still needs a manual validation');
reset role;
select set_config('request.jwt.claim.sub',pg_temp.f(1)::text,true);
set local role authenticated;
select is((select outcome from public.start_affaire_intake_analysis(pg_temp.f(21),false)),
  'needs_validation','the historical brief-only press respects document validation');
select is((select outcome from public.start_affaire_intake_analysis(pg_temp.f(21),true,'profile','authorization')),
  'needs_validation','the historical press with scan settings also respects document validation');
reset role;
select set_config('request.jwt.claim.sub','',true);
set local role service_role;
update public.affaire_intake_documents set classification_source = 'manual', manually_overridden_at = clock_timestamp()
  where id = pg_temp.f(51);
select is((select outcome from public.start_affaire_intake_ai_batch(
  pg_temp.f(21),pg_temp.tenant(),pg_temp.f(1),'{"source":"rules_only","phase":"brief"}',false)),
  'brief_only','manual validation unlocks the separate preparation batch');
reset role;
select is((select count(*) from private.affaire_intake_ai_calls where batch_id=(select batch_id from paid)),2::bigint,
  'only admitted requests have spend receipts');
select ok((select convalidated from pg_constraint
  where conrelid='public.affaire_intake_document_transcriptions'::regclass and conname='affaire_intake_transcriptions_ai_source_check'),
  'the named source constraint is validated after the migration');

insert into public.affaire_briefs(id,project_id,tenant_id,summary,project_object,updated_at)
  values(pg_temp.f(53),pg_temp.f(21),pg_temp.tenant(),'Synthèse initiale','Objet','2026-01-01T00:00:00Z');
select set_config('request.jwt.claim.sub',pg_temp.f(1)::text,true);
set local role authenticated;
select throws_ok($$select public.save_affaire_brief_edit(pg_temp.f(21),pg_temp.f(53),'2026-01-01T00:00:00Z',
  '{"summary":"Nouvelle synthèse","scope":[],"vigilance_points":[],"assumptions":[],"missing_elements":[],"generation_metadata":{}}',
  jsonb_build_array(jsonb_build_object('sourceDocumentId',pg_temp.f(51),'entryIndex',0,'sourceFileName','Notice.pdf')))$$,
  '23502',null,'an invalid source rolls back the brief edit');
select is((select summary from public.affaire_briefs where id=pg_temp.f(53)), 'Synthèse initiale',
  'the failed edit leaves the previous brief text in place');
select throws_ok($$select public.save_affaire_brief_edit(pg_temp.f(21),pg_temp.f(53),'2026-01-01T00:00:00Z',
  '{"lots":["  "]}','[]')$$, '22023',null,'an empty lot label is rejected');
select throws_ok($$select public.save_affaire_brief_edit(pg_temp.f(21),pg_temp.f(53),'2026-01-01T00:00:00Z',
  '{"lots":null}','[]')$$, '22023',null,'null cannot silently erase the selected lots');
select ok(public.save_affaire_brief_edit(pg_temp.f(21),pg_temp.f(53),'2026-01-01T00:00:00Z',
  '{"summary":"Nouvelle synthèse","lots":["08 Plomberie"],"scope":[],"vigilance_points":[],"assumptions":[],"missing_elements":[],"generation_metadata":{}}',
  jsonb_build_array(jsonb_build_object('sourceDocumentId',pg_temp.f(51),'blockKey','summary','entryIndex',0,'sourceFileName','Notice.pdf'))),
  'one write saves the updated brief with its sources');
select ok(not public.save_affaire_brief_edit(pg_temp.f(21),pg_temp.f(53),'2026-01-01T00:00:00Z',
  '{"summary":"Version périmée","lots":[],"scope":[],"vigilance_points":[],"assumptions":[],"missing_elements":[],"generation_metadata":{}}','[]'),
  'a stale edit does not replace the new text or links');
select is((select lots from public.affaire_briefs where id=pg_temp.f(53)), '["08 Plomberie"]'::jsonb,
  'a stale edit cannot erase the selected lots');
select is((select summary from public.affaire_briefs where id=pg_temp.f(53)), 'Nouvelle synthèse',
  'the brief retains the current edit');
select results_eq($$select source_document_id, block_key, entry_index from public.affaire_brief_source_links
  where brief_id=pg_temp.f(53)$$,$$values (pg_temp.f(51),'summary'::text,0)$$,
  'the saved revision keeps the exact source after a concurrent stale edit');
reset role;

-- The source was removed and the prior brief is still present. A launch may
-- retire it, but a waiting piece is excluded from the digest, so publication
-- must also validate the live dossier under its locks.
insert into public.affaire_intake_uploads(id,project_id,created_by,status) values(pg_temp.f(60),pg_temp.f(22),pg_temp.f(1),'deposited');
insert into public.affaire_briefs(id,project_id,tenant_id,upload_id,summary,project_object,updated_at)
  values(pg_temp.f(61),pg_temp.f(22),pg_temp.tenant(),pg_temp.f(60),'Brief précédent','Objet','2026-01-01T00:00:00Z');
set local role service_role;
create temp table empty_batch as select * from public.start_affaire_intake_ai_batch(
  pg_temp.f(22),pg_temp.tenant(),pg_temp.f(1),' {"source":"rules_only","phase":"brief"}',false);
select is((select outcome from empty_batch),'brief_only','a brief with no remaining piece can be retired');
select is((select count(*) from public.claim_affaire_intake_analysis_launch_v2(pg_temp.f(62),(select batch_id from empty_batch))),
  1::bigint,'the retirement batch can be claimed');
create temp table before_replacement as select public.read_affaire_intake_brief_inputs(pg_temp.f(22)) as snapshot;
insert into public.affaire_intake_documents(id,upload_id,file_name,upload_status,classification_status)
  values(pg_temp.f(63),pg_temp.f(60),'Nouvelle pièce.pdf','uploaded','awaiting_launch');
select is(public.read_affaire_intake_brief_inputs(pg_temp.f(22))->>'revision',
  (select snapshot->>'revision' from before_replacement),'the new waiting piece is outside the brief input digest');
select throws_ok($$select public.publish_affaire_intake_brief((select batch_id from empty_batch),pg_temp.f(62),null,
  (select snapshot->>'revision' from before_replacement),(select (snapshot->>'brief_updated_at')::timestamptz from before_replacement),null,'[]')$$,
  '40001','INTAKE_BRIEF_VALIDATION_REQUIRED','publication cannot retire a brief after a waiting piece was deposited');
select results_eq($$select id,summary,updated_at from public.affaire_briefs where project_id=pg_temp.f(22)$$,
  $$values (pg_temp.f(61),'Brief précédent'::text,'2026-01-01T00:00:00Z'::timestamptz)$$,
  'the refused retirement keeps the exact brief revision');
reset role;
select * from finish();
rollback;
