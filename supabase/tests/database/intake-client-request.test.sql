begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();
create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('ae590000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into auth.users(id,email,email_confirmed_at) values
  (pg_temp.f(1),'request@example.test',now()),(pg_temp.f(2),'other@example.test',now());
insert into public.estimate_projects(id,tenant_id,user_id,name)
  select pg_temp.f(n),tenant_id,user_id,'Atelier fictif' from public.tenant_memberships,generate_series(20,21) n
    where user_id=pg_temp.f(1) and is_default;
insert into public.affaire_intake_uploads(id,project_id,created_by,status)
  select pg_temp.f(n+10),pg_temp.f(n),pg_temp.f(1),'deposited' from generate_series(20,21) n;
insert into public.affaire_intake_documents(id,upload_id,file_name,upload_status,classification_status,document_kind,classification_source,document_priority)
values (pg_temp.f(40),pg_temp.f(30),'Demande.eml','uploaded','classified','emails','manual','secondary'),
  (pg_temp.f(41),pg_temp.f(30),'Notice.pdf','uploaded','classified','cctp','manual','primary'),
  (pg_temp.f(42),pg_temp.f(31),'Autre.eml','uploaded','classified','emails','manual','secondary');
create function pg_temp.choose(prev integer, doc integer, actor integer default 1) returns boolean language sql as $$
  select public.set_intake_request_document(pg_temp.f(20),
    (select tenant_id from public.estimate_projects where id=pg_temp.f(20)),pg_temp.f(actor),pg_temp.f(prev),pg_temp.f(doc))
$$;
set local role service_role;
select ok(not has_function_privilege('authenticated','public.set_intake_request_document(uuid,uuid,uuid,uuid,uuid)','execute')
  and not has_function_privilege('anon','public.read_intake_request_document(uuid)','execute'),'server only');
select ok(not pg_temp.choose(null,40,2),'another member cannot set the role');
select ok(not pg_temp.choose(null,42),'no cross-project choice');
select ok(pg_temp.choose(null,40),'choose mail');
create temp table before_change as select public.read_affaire_intake_brief_inputs(pg_temp.f(20),true) snapshot;
select is((select snapshot->>'request_document_id' from before_change),pg_temp.f(40)::text,'included in the generation inputs');
select ok(not pg_temp.choose(null,41),'stale concurrent tab');
select ok(pg_temp.choose(40,41),'replace');
select isnt(public.read_affaire_intake_brief_inputs(pg_temp.f(20))->>'revision',(select snapshot->>'revision' from before_change),'invalidate older generation');
select ok(not pg_temp.choose(40,null),'stale removal refused');
select ok(pg_temp.choose(41,null),'clear');
select ok(not (public.read_affaire_intake_brief_inputs(pg_temp.f(20)) ? 'request_document_id'),'no implicit replacement');
select is((select document_priority::text from public.affaire_intake_documents where id=pg_temp.f(41)),'primary','CCTP still primary');
select is((select count(*) from public.affaire_intake_uploads where status <> 'deposited' and project_id=pg_temp.f(20)),0::bigint,'no launch');
select ok(pg_temp.choose(null,40),'select again');
update public.affaire_intake_documents set deletion_token=pg_temp.f(50) where id=pg_temp.f(40);
select is(public.read_intake_request_document(pg_temp.f(20)),null::uuid,'hide deleting piece');
select ok(not pg_temp.choose(null,40),'no designation during deletion');
select * from finish();
rollback;
