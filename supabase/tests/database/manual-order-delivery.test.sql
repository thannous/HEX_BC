begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Member 1 is an engineer of company 101 (active: default) and of company 102.
insert into auth.users (id, email, raw_user_meta_data) values
  ('c6200000-0000-4000-8000-000000000001', 'commandes-deux-societes@example.test', '{}'::jsonb);
-- The sign-up gives them a company of their own: not the default one here.
update public.tenant_memberships set is_default = false where user_id = 'c6200000-0000-4000-8000-000000000001';
insert into public.tenants (id, name, slug) values
  ('c6200000-0000-4000-8000-000000000101', 'Société active fictive', 'societe-active-fictive'),
  ('c6200000-0000-4000-8000-000000000102', 'Autre société fictive', 'autre-societe-fictive');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  ('c6200000-0000-4000-8000-000000000101', 'c6200000-0000-4000-8000-000000000001', 'engineer', true, '2020-01-01'),
  ('c6200000-0000-4000-8000-000000000102', 'c6200000-0000-4000-8000-000000000001', 'engineer', false, '2020-01-02');

insert into public.suppliers (id, tenant_id, name) values
  ('c6200000-0000-4000-8000-000000000301', 'c6200000-0000-4000-8000-000000000101', 'Fournisseur de la société active'),
  ('c6200000-0000-4000-8000-000000000302', 'c6200000-0000-4000-8000-000000000102', 'Fournisseur de l''autre société');
insert into public.delivery_sites (id, tenant_id, name) values
  ('c6200000-0000-4000-8000-000000000801', 'c6200000-0000-4000-8000-000000000101', 'Chantier de la société active'),
  ('c6200000-0000-4000-8000-000000000802', 'c6200000-0000-4000-8000-000000000102', 'Chantier de l''autre société');

-- Runs one statement as the signed-in member: « ok <rows> », or « <sqlstate> <message> ».
create function pg_temp.pls_run(p_user uuid, p_sql text)
returns text
language plpgsql
as $run$
declare
  run_result text;
  affected bigint;
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', p_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    execute p_sql;
    get diagnostics affected = row_count;
    run_result := 'ok ' || affected;
  exception when others then
    run_result := sqlstate || ' ' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return run_result;
end;
$run$;

select set_config('test.author','c6200000-0000-4000-8000-000000000001',true);
select set_config('test.tenant','c6200000-0000-4000-8000-000000000101',true);
create function pg_temp.run(q text) returns text language sql as $$
  select pg_temp.pls_run(current_setting('test.author')::uuid,q)
$$;

insert into public.estimate_projects (id,tenant_id,user_id,name,site_address,is_archived)
select ('c6200000-0000-4000-8000-00000000020'||i)::uuid, ('c6200000-0000-4000-8000-00000000010'||(case when i=2 then 2 else 1 end))::uuid,
  current_setting('test.author')::uuid, 'Affaire '||i, '12 rue des Lilas', i=3 from generate_series(1,3) i;

create function pg_temp.manual(project text, tag text) returns text language sql as $$
  select pg_temp.run(format($q$select public.create_templated_purchase_order_draft(
    jsonb_build_object('supplier_id','c6200000-0000-4000-8000-000000000301','project_id',%L::text,'notes',%L,
      'manual_delivery',jsonb_build_object('address','12 rue des Lilas','contactName','Camille','contactPhone','0102030405')),
    '[{"designation":"Coude","quantity":2,"unit":"u","unit_price_ht_cents":1150,"tax_rate_bp":2000}]',
    jsonb_build_object('tenantId',current_setting('test.tenant'),'revision',0,'id','classic'))$q$, project, tag))
$$;
select is(pg_temp.manual('c6200000-0000-4000-8000-000000000202','other'),'42501 PURCHASE_ORDER_PROJECT_DENIED','other company refused');
select is(pg_temp.manual('c6200000-0000-4000-8000-000000000203','archived'),'42501 PURCHASE_ORDER_PROJECT_DENIED','archived affaire refused');
select is(pg_temp.manual('c6200000-0000-4000-8000-000000000201','site'),'ok 1','create manual order with affaire');
select is(pg_temp.manual(null,'overhead'),'ok 1','create explicit overhead order');
select is((select i.imputation from public.purchase_order_items i join public.purchase_orders o on o.id=i.purchase_order_id
  where o.notes='site' and i.project_id=o.project_id and o.project_id='c6200000-0000-4000-8000-000000000201'),'project','project reaches the article');
select is((select i.imputation from public.purchase_order_items i join public.purchase_orders o on o.id=i.purchase_order_id
  where o.notes='overhead' and i.project_id is null and o.project_id is null),'overhead','overhead has no fake project');
select is(pg_temp.run($$update public.purchase_orders set project_id=null where notes='site'$$),
  '22023 PURCHASE_ORDER_INPUT_INVALID','cannot detach a project');
select is(pg_temp.run($$select public.replace_purchase_order_draft(id,
  '{"manual_delivery":{"address":"Retrait comptoir","contactName":"","contactPhone":""}}',null,edit_revision)
  from public.purchase_orders where notes='site'$$),'ok 1','edit delivery on draft');
select is((select manual_delivery->>'address' from public.purchase_orders where notes='site'),'Retrait comptoir','address replaced');
select is((select site_address from public.estimate_projects where id='c6200000-0000-4000-8000-000000000201'),'12 rue des Lilas','site unchanged');
select is(pg_temp.run($$select public.replace_purchase_order_draft(id,
  '{"manual_delivery":{"address":"A","contactName":"","contactPhone":""}}',null,edit_revision-1)
  from public.purchase_orders where notes='site'$$),'40001 PURCHASE_ORDER_REVISION_CONFLICT','stale delivery rejected');
select is(pg_temp.run($$update public.purchase_orders set status='sent' where notes='overhead'$$),'ok 1','issue overhead order');
select is(pg_temp.run($$select public.replace_purchase_order_draft(id,
  '{"manual_delivery":{"address":"Dépôt","contactName":"","contactPhone":""}}',null,edit_revision)
  from public.purchase_orders where notes='overhead'$$),'42501 PURCHASE_ORDER_DRAFT_NOT_EDITABLE','issued order is read-only');
select is(pg_temp.run($$select public.replace_purchase_order_draft(id,
  '{"delivery_site_id":"c6200000-0000-4000-8000-000000000801"}',null,edit_revision)
  from public.purchase_orders where notes='site'$$),'22023 PURCHASE_ORDER_HEADER_INVALID','cannot mix delivery modes');
select is((select manual_delivery->>'address' from public.purchase_orders where notes='overhead'),'12 rue des Lilas','issued address stays intact');
select * from finish();
rollback;
