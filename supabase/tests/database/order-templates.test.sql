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

create function pg_temp.draft(p_supplier text, p_site text, p_notes text)
returns text
language sql
as $draft$
  select format($sql$select public.create_purchase_order_draft(
      jsonb_build_object('supplier_id', %L, 'delivery_site_id', %L, 'notes', %L),
      jsonb_build_array(jsonb_build_object('designation', 'Coude 90° inox DN 50', 'quantity', 2, 'unit', 'u',
        'unit_price_ht_cents', 1150, 'tax_rate_bp', 2000)))$sql$, p_supplier, p_site, p_notes);
$draft$;

select set_config('test.author','c6200000-0000-4000-8000-000000000001',true);
select set_config('test.tenant','c6200000-0000-4000-8000-000000000101',true);
create function pg_temp.run(q text) returns text language sql as $$
  select pg_temp.pls_run(current_setting('test.author')::uuid,q)
$$;
create function pg_temp.save_bank(rev int, message text) returns text language sql as $$
  select pg_temp.run(format('select public.save_order_template_bank(%L,%s,%L)',current_setting('test.tenant'),rev,
    jsonb_build_object('company',jsonb_build_object('name','Entreprise test','address','','phone','','seat','','form','','capital','',
    'siren','','registry','','siret','','vat','','additional','','logo',''),'preferred','visa','models',
      jsonb_build_array(jsonb_build_object('id','visa','title','Avec visa','layout','visa','ink','#112233','accent','#445566','message',message)))))
$$;
select is(pg_temp.run($$select public.read_order_template_bank('c6200000-0000-4000-8000-000000000102')$$),
  '42501 PURCHASE_ORDER_ACCESS_DENIED','other membership cannot expose another library');
select is(pg_temp.save_bank(0,'Test'),'42501 PURCHASE_ORDER_ACCESS_DENIED','engineers cannot publish');
select is(pg_temp.run(pg_temp.draft('c6200000-0000-4000-8000-000000000301','c6200000-0000-4000-8000-000000000801','factory')),
  'ok 1','ordinary creation');
select is((select document_template->>'preset' from public.purchase_orders where notes='factory'), 'classic','default is classic');
select is(pg_temp.run($$select public.create_templated_purchase_order_draft(
  '{"supplier_id":"c6200000-0000-4000-8000-000000000301","delivery_site_id":"c6200000-0000-4000-8000-000000000801","notes":"invalid"}',
  '[{"designation":"Test","quantity":1,"unit":"u","unit_price_ht_cents":100,"tax_rate_bp":2000}]',
  '{"id":"missing","revision":0,"tenantId":"c6200000-0000-4000-8000-000000000101"}')$$),'22023 INVALID_TEMPLATE','unknown choice rejected');
select is((select count(*) from public.purchase_orders where notes='invalid'),0::bigint,'entire draft rolled back');
select is(pg_temp.run($$select public.create_templated_purchase_order_draft(
  '{"supplier_id":"c6200000-0000-4000-8000-000000000301","delivery_site_id":"c6200000-0000-4000-8000-000000000801","notes":"explicit"}',
  '[{"designation":"Test","quantity":1,"unit":"u","unit_price_ht_cents":100,"tax_rate_bp":2000}]',
  '{"id":"compact","revision":0,"tenantId":"c6200000-0000-4000-8000-000000000101"}')$$),'ok 1','engineer chooses at creation');
select is((select document_template->>'preset' from public.purchase_orders where notes='explicit'), 'compact','choice applied');
update public.tenant_memberships set role='admin' where tenant_id=current_setting('test.tenant')::uuid;
select is(pg_temp.run(format($q$select public.save_order_template_bank(%L,0,
  '{"preferred":"a","company":{"name":"Incomplete"},"models":[{"id":"a","layout":"classic","title":"A","message":"B","ink":"#112233","accent":"#445566"}]}')$q$,
  current_setting('test.tenant'))),'22023 INVALID_TEMPLATE_BANK','incomplete company refused');
select is(pg_temp.save_bank(0,E'\t'),'22023 INVALID_TEMPLATE_BANK','blank message refused');
select is(pg_temp.save_bank(0,'First'),'ok 1','admin publishes');
select is(pg_temp.save_bank(0,'Conflict'),'40001 TEMPLATE_BANK_CHANGED','stale writer rejected');
select is(pg_temp.run(pg_temp.draft('c6200000-0000-4000-8000-000000000301','c6200000-0000-4000-8000-000000000801','first')),
  'ok 1','uses the company default');
select is(pg_temp.run($$update public.purchase_orders set status='sent' where notes='first'$$),'ok 1','issue draft');
select is(pg_temp.save_bank(1,'Next'),'ok 1','publish new settings');
select is((select document_template#>>'{model,message}' from public.purchase_orders where notes='first'),'First','sent copy is independent');
select is(pg_temp.run($$update public.purchase_orders set status='draft' where notes='first'$$),'ok 1','reopen');
select is(pg_temp.run($$update public.purchase_orders set document_template=null where notes='first'$$),
  '42501 ORDER_TEMPLATE_LOCKED','reopening cannot change the template');
select is(pg_temp.run($$update public.purchase_orders set template_locked=false where notes='first'$$),
  '42501 ORDER_TEMPLATE_LOCKED','cannot remove lock');
select is(pg_temp.run($$update public.purchase_orders set document_template=jsonb_build_object('id','visa','revision',1,'expectedRevision',edit_revision) where notes='factory'$$),
  '40001 TEMPLATE_BANK_CHANGED','stale choice rejected');
select is(pg_temp.run($$update public.purchase_orders set document_template=jsonb_build_object('id','visa','revision',2,'expectedRevision',edit_revision) where notes='factory'$$),
  'ok 1','apply new template to existing unissued draft');
select is((select document_template#>>'{model,message}' from public.purchase_orders where notes='factory'),'Next','fresh copy');
insert into public.purchase_order_sends(id,tenant_id,purchase_order_id,order_revision,recipient,subject,message,redirected,requested_by)
  select gen_random_uuid(),tenant_id,id,edit_revision,'test@example.test','Test','',true,user_id from public.purchase_orders where notes='factory';
select is(pg_temp.run($$update public.purchase_orders set document_template=null where notes='factory'$$),
  '42501 ORDER_TEMPLATE_LOCKED','in-flight send protects the copy');
update public.purchase_order_sends set status='sent',provider_message_id='test',settled_at=now()
  where purchase_order_id=(select id from public.purchase_orders where notes='factory');
select is(pg_temp.run($$update public.purchase_orders set document_template=null where notes='factory'$$),
  '42501 ORDER_TEMPLATE_LOCKED','accepted send protects even a draft');
-- A new presentation is a real draft edit when internal approval is enabled.
select is(pg_temp.run($$select public.save_document_naming('c6200000-0000-4000-8000-000000000101',0,'XYZ',
  '{"quote":{"recipient":true,"subject":true,"version":true},"order":{"recipient":false,"subject":false,"version":false},
    "amendment":{"recipient":false,"subject":false,"version":false}}','{}')$$),'ok 1','enable validation');
select is(pg_temp.run($$select public.validate_purchase_order_internally(id,edit_revision)
  from public.purchase_orders where notes='explicit'$$),'ok 1','approve a compact draft');
select set_config('test.official',(select reference from public.purchase_orders where notes='explicit'),true);
select is(pg_temp.run($$update public.purchase_orders set document_template=jsonb_build_object(
  'id','visa','revision',2,'expectedRevision',edit_revision) where notes='explicit'$$),'ok 1','choose a new layout');
select is(pg_temp.run($$update public.purchase_orders set status='sent' where notes='explicit'$$),
  '55000 PURCHASE_ORDER_VALIDATION_REQUIRED','layout changes require approval again');
select is(pg_temp.run($$select public.validate_purchase_order_internally(id,edit_revision)
  from public.purchase_orders where notes='explicit'$$),'ok 1','approve the new layout');
select is((select reference from public.purchase_orders where notes='explicit'),current_setting('test.official'),'approval keeps the number');
select * from finish();
rollback;
