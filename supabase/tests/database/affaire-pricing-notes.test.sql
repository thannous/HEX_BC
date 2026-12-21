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
create temp table snapshots as select pg_temp.snapshot() as initial;
insert into public.affaire_notes(tenant_id,project_id,body) select tenant_id,pg_temp.f(20),'Privé' from fixture;
select is(pg_temp.snapshot(), (select initial from snapshots), 'internal text never affects the brief');
insert into public.affaire_pricing_notes(tenant_id,project_id,body)
  select tenant_id,pg_temp.f(21),'Autre dossier' from fixture;
select is(pg_temp.snapshot(), (select initial from snapshots), 'other projects are isolated');
insert into public.affaire_pricing_notes(tenant_id,project_id,body)
  select tenant_id,pg_temp.f(20),'Zone A' from fixture;
create temp table priced as select pg_temp.snapshot() as current_snapshot;
select is(pg_temp.snapshot()->>'pricing_notes','Zone A','pricing text available to an explicit generation');
select ok(pg_temp.snapshot()::text not like '%Privé%', 'internal text excluded even when both fields exist');
select is(pg_temp.snapshot()->>'pricing_notes_revision',
  (select revision::text from public.affaire_pricing_notes where project_id=pg_temp.f(20)), 'receipt binds the pricing revision');
select ok(public.intake_requires_validated_documents(pg_temp.f(20)), 'first pricing note enters the explicit launch workflow');
update public.affaire_notes set body='Rappel' where project_id=pg_temp.f(20);
select is(pg_temp.snapshot(), (select current_snapshot from priced), 'an internal edit does not stale the brief');
update public.affaire_pricing_notes set body='Zone B' where project_id=pg_temp.f(20);
select isnt(pg_temp.snapshot()->>'revision', (select current_snapshot->>'revision' from priced), 'pricing edits invalidate in-flight drafts');
select isnt(pg_temp.snapshot()->>'pricing_notes_revision', (select current_snapshot->>'pricing_notes_revision' from priced), 'pricing revision rotates');
update public.affaire_pricing_notes set body='' where project_id=pg_temp.f(20);
select ok(not (pg_temp.snapshot() ? 'pricing_notes'), 'cleared notes are no longer sent');
select is((select body from public.affaire_notes where project_id=pg_temp.f(20)), 'Rappel', 'clearing pricing preserves internal text');
select * from finish();
rollback;
