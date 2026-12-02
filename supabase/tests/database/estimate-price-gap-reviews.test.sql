begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(11);

insert into auth.users (id, email, raw_user_meta_data) values
  ('b7650000-0000-4000-8000-000000000001', 'ecart-a@example.test', '{}'),
  ('b7650000-0000-4000-8000-000000000002', 'ecart-b@example.test', '{}');
insert into public.estimate_projects(id, tenant_id, user_id, name)
select 'b7650000-0000-4000-8000-000000000010', tenant_id, user_id, 'Affaire fictive'
from public.tenant_memberships where user_id = 'b7650000-0000-4000-8000-000000000001' and is_default;
insert into public.estimate_versions(id, project_id, version_number, calc_engine_version, max_section_depth,
  total_ht_cents, total_tax_cents, total_ttc_cents)
values ('b7650000-0000-4000-8000-000000000020', 'b7650000-0000-4000-8000-000000000010', 1, 1, 1, 25200, 5040, 30240);
insert into public.draft_locks(version_id, user_id, session_id, tenant_id)
select 'b7650000-0000-4000-8000-000000000020', user_id, 'b7650000-0000-4000-8000-000000000030', tenant_id
from public.estimate_projects where id = 'b7650000-0000-4000-8000-000000000010';

set local role authenticated;
select set_config('request.jwt.claim.sub','b7650000-0000-4000-8000-000000000001',true);
select is(public.justify_estimate_price_gap('b7650000-0000-4000-8000-000000000020',
  'b7650000-0000-4000-8000-000000000030',repeat('a',64),' Gaine occupée '), 'Gaine occupée', 'le motif est enregistré');
select is(public.justify_estimate_price_gap('b7650000-0000-4000-8000-000000000020',
  'b7650000-0000-4000-8000-000000000030',repeat('a',64),'Autre motif'), 'Gaine occupée', 'un nouvel envoi conserve le premier motif');
select results_eq($$select reason from public.read_estimate_price_gap_reviews('b7650000-0000-4000-8000-000000000020',
  array[repeat('a',64)])$$, $$values ('Gaine occupée'::text)$$, 'le propriétaire retrouve le motif examiné');
select is_empty($$select * from public.read_estimate_price_gap_reviews('b7650000-0000-4000-8000-000000000020',
  array[repeat('b',64)])$$, 'un autre écart du devis reste à justifier');
select throws_ok($$select public.justify_estimate_price_gap('b7650000-0000-4000-8000-000000000020',
  'b7650000-0000-4000-8000-000000000031',repeat('b',64),'Accès')$$, '42501', 'DRAFT_LOCK_REQUIRED',
  'seule la session qui détient le brouillon peut consigner un motif');

select set_config('request.jwt.claim.sub','b7650000-0000-4000-8000-000000000002',true);
select is_empty($$select * from public.read_estimate_price_gap_reviews('b7650000-0000-4000-8000-000000000020',
  array[repeat('a',64)])$$, 'les motifs restent dans le devis du propriétaire');
select throws_ok($$select public.justify_estimate_price_gap('b7650000-0000-4000-8000-000000000020',
  'b7650000-0000-4000-8000-000000000030',repeat('b',64),'Accès')$$, '42501', 'ESTIMATE_ACCESS_DENIED',
  'seul un membre autorisé de cette entreprise peut écrire');

reset role;
update public.tenant_memberships set role = 'viewer'
where user_id = 'b7650000-0000-4000-8000-000000000001' and is_default;
set local role authenticated;
select set_config('request.jwt.claim.sub','b7650000-0000-4000-8000-000000000001',true);
select results_eq($$select reason from public.read_estimate_price_gap_reviews('b7650000-0000-4000-8000-000000000020',
  array[repeat('a',64)])$$, $$values ('Gaine occupée'::text)$$, 'le propriétaire en consultation retrouve le motif');
select throws_ok($$select public.justify_estimate_price_gap('b7650000-0000-4000-8000-000000000020',
  'b7650000-0000-4000-8000-000000000030',repeat('b',64),'Accès')$$, '42501', 'ESTIMATE_READ_ONLY',
  'un ancien bail ne confère pas un droit de rédaction au propriétaire devenu lecteur');
reset role;
update public.tenant_memberships set role = 'admin'
where user_id = 'b7650000-0000-4000-8000-000000000001' and is_default;
update public.estimate_projects set is_archived = true where id = 'b7650000-0000-4000-8000-000000000010';
set local role authenticated;
select set_config('request.jwt.claim.sub','b7650000-0000-4000-8000-000000000001',true);
select throws_ok($$select public.justify_estimate_price_gap('b7650000-0000-4000-8000-000000000020',
  'b7650000-0000-4000-8000-000000000030',repeat('b',64),'Accès')$$, '42501', 'ESTIMATE_READ_ONLY',
  'une affaire archivée conserve la revue en lecture seule');
select results_eq($$select reason from public.read_estimate_price_gap_reviews('b7650000-0000-4000-8000-000000000020',
  array[repeat('a',64)])$$, $$values ('Gaine occupée'::text)$$, 'le devis archivé affiche le motif initial');
reset role;
select * from finish();
rollback;
