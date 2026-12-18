begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(19);

insert into auth.users (id, email, raw_user_meta_data) values
  ('b7650000-0000-4000-8000-000000000001', 'ecart-a@example.test', '{}'),
  ('b7650000-0000-4000-8000-000000000002', 'ecart-b@example.test', '{}');
select set_config('test.tenant_id',tenant_id::text,true) from public.tenant_memberships where user_id='b7650000-0000-4000-8000-000000000001' and is_default;
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('b7650000-0000-4000-8000-000000000010', current_setting('test.tenant_id')::uuid, 'b7650000-0000-4000-8000-000000000001', 'EP28 affaire');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth,
  currency, status, margin_mode, margin_multiplier, margin_bp, global_coefficient, discount_bp, discount_mode, tax_rate_bp,
  rounding_mode, rounding_step_cents, sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents,
  commercial_rounding_cents, total_ht_cents, total_tax_cents, total_ttc_cents)
values ('b7650000-0000-4000-8000-000000000101', current_setting('test.tenant_id')::uuid, 'b7650000-0000-4000-8000-000000000010',
  1, 3, 3, 'EUR', 'draft', 'fixed', 1, 0, 1, 0, 'simple', 2000, 'none', 1, 1.3, 1.2, 0, 0, 0, 0, 0, 0);
set local role authenticated;
select set_config('request.jwt.claim.sub','b7650000-0000-4000-8000-000000000001',true);
select lives_ok($$insert into public.supplier_consultation_workspaces (tenant_id,project_id,version_id,user_id,workspace)
  select tenant_id,project_id,id,auth.uid(),'{}' from public.estimate_versions where id='b7650000-0000-4000-8000-000000000101'$$,'création personnelle');
select is((select count(*) from public.supplier_consultation_workspaces),1::bigint,'lecture depuis le compte');
select set_config('test.old',(select revision::text from public.supplier_consultation_workspaces),true);
select set_config('test.quote', current_setting('test.tenant_id') || '/' || auth.uid()::text ||
  '/b7650000-0000-4000-8000-000000000101/' || repeat('a',64) || '.pdf',true);
select lives_ok($$insert into storage.objects(bucket_id,name) values
  ('supplier-consultation-quotes',current_setting('test.quote'))$$,'original privé du brouillon');
select throws_ok($$insert into storage.objects(bucket_id,name) values
  ('supplier-consultation-quotes',replace(current_setting('test.quote'),'.pdf','.html'))$$,'42501',null,'extension refusée');
select throws_ok($$insert into storage.objects(bucket_id,name) values
  ('supplier-consultation-quotes',replace(current_setting('test.quote'),'000000000101','000000000102'))$$,'42501',null,'autre version refusée');
select is((select count(*) from storage.objects where name=current_setting('test.quote')),1::bigint,'original du brouillon lisible');
update public.supplier_consultation_workspaces set workspace='{"names":"A"}'
  where revision=current_setting('test.old')::uuid;
update public.supplier_consultation_workspaces set workspace='{"names":"B"}' where revision=current_setting('test.old')::uuid;
select is((select workspace->>'names' from public.supplier_consultation_workspaces),'A','révision périmée ignorée');
select throws_ok($$update public.supplier_consultation_workspaces set user_id=gen_random_uuid()$$,'42501',null,'propriétaire immuable');
select throws_ok($$insert into public.supplier_consultation_workspaces (tenant_id,project_id,version_id,user_id,workspace)
 select tenant_id,project_id,id,'b7650000-0000-4000-8000-000000000002','{}' from public.estimate_versions
 where id='b7650000-0000-4000-8000-000000000101'$$,'42501',null,'usurpation interdite');
select set_config('request.jwt.claim.sub','b7650000-0000-4000-8000-000000000002',true);
select is_empty($$select * from public.supplier_consultation_workspaces$$,'autre compte');
reset role;
-- Fixture only: acceptance normally runs through the locked sending workflow.
set local session_replication_role = replica;
update public.estimate_versions set status='accepted' where id='b7650000-0000-4000-8000-000000000101';
set local session_replication_role = origin;
update public.tenant_memberships set is_default=false where user_id='b7650000-0000-4000-8000-000000000002';
insert into public.tenant_memberships(tenant_id,user_id,role,is_default) values
  (current_setting('test.tenant_id')::uuid,'b7650000-0000-4000-8000-000000000002','admin',true);
set local role authenticated;
select is((select count(*) from public.estimate_versions where id='b7650000-0000-4000-8000-000000000101'),
  1::bigint,'le second administrateur peut lire la version acceptée');
select is_empty($$select * from public.supplier_consultation_workspaces$$,'historique privé après acceptation');
select is_empty($$select name from storage.objects where name=current_setting('test.quote')$$,'original invisible à un autre administrateur');
select set_config('request.jwt.claim.sub','b7650000-0000-4000-8000-000000000001',true);
select is((select workspace->>'names' from public.supplier_consultation_workspaces),'A','historique accessible à son auteur');
select is((select count(*) from storage.objects where name=current_setting('test.quote')),1::bigint,'original accessible après acceptation');
select throws_ok($$insert into storage.objects(bucket_id,name) values
  ('supplier-consultation-quotes',replace(current_setting('test.quote'),'.pdf','.xlsx'))$$,'42501',null,'aucun ajout après acceptation');
update public.supplier_consultation_workspaces set workspace='{"names":"C"}';
select is((select workspace->>'names' from public.supplier_consultation_workspaces),'A','aucune écriture après acceptation');
reset role;
update public.tenant_memberships set role='viewer' where user_id='b7650000-0000-4000-8000-000000000001' and is_default;
set local role authenticated;
select set_config('request.jwt.claim.sub','b7650000-0000-4000-8000-000000000001',true);
select is_empty($$select * from public.supplier_consultation_workspaces$$,'droits retirés');
select is_empty($$select name from storage.objects where name=current_setting('test.quote')$$,'original inaccessible après retrait des droits');
select * from finish();
rollback;
