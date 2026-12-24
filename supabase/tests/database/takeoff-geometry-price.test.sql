-- An authorized amount survives editing its witness, job revision and copying to another version.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path=extensions,public,pg_catalog;
select no_plan();
create function pg_temp.fx(n int) returns uuid language sql immutable as $$
 select ('c9010000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid
$$;
insert into auth.users(id,email,raw_user_meta_data) values(pg_temp.fx(1),'trace@example.test','{}');
select set_config('test.tenant',(select tenant_id::text from public.tenant_memberships where user_id=pg_temp.fx(1) limit 1),true);
insert into public.estimate_projects(id,tenant_id,user_id,name) values(pg_temp.fx(2),current_setting('test.tenant')::uuid,pg_temp.fx(1),'Fiction');
insert into public.estimate_versions(id,project_id,version_number,calc_engine_version,max_section_depth,
  sale_coefficient_fo,sale_coefficient_mo,gross_ht_cents,discount_applied_cents,commercial_rounding_cents) values(pg_temp.fx(3),pg_temp.fx(2),1,3,3,1,1,0,0,0);
select set_config('miaouffrage.estimate_v3_writer',pg_temp.fx(3)::text,true);
insert into public.takeoff_jobs(id,tenant_id,estimate_version_id,level,created_by,source_file_path)
 values(pg_temp.fx(4),current_setting('test.tenant')::uuid,pg_temp.fx(3),'C',pg_temp.fx(1),current_setting('test.tenant')||'/fiction.pdf');
insert into public.takeoff_results(id,tenant_id,job_id) values(pg_temp.fx(5),current_setting('test.tenant')::uuid,pg_temp.fx(4));
insert into public.takeoff_items(id,tenant_id,job_id,result_id,designation,quantity,unit,is_excluded)
 values(pg_temp.fx(6),current_setting('test.tenant')::uuid,pg_temp.fx(4),pg_temp.fx(5),'Axe',5,'ml',false);
insert into public.takeoff_vector_pages(id,job_id,result_id,source_page,reading,schema_version)
 values(pg_temp.fx(7),pg_temp.fx(4),pg_temp.fx(5),1,'{"scale":{"status":"format","denominator":50}}',1);
insert into public.takeoff_item_geometries(takeoff_item_id,job_id,vector_page_id,geometry,schema_version)
 values(pg_temp.fx(6),pg_temp.fx(4),pg_temp.fx(7),'{"length_m":5}',1);
insert into public.estimate_items(id,tenant_id,version_id,item_type,position,title) values
 (pg_temp.fx(8),current_setting('test.tenant')::uuid,pg_temp.fx(3),'section',1,'Lot');
insert into public.estimate_items(id,tenant_id,version_id,parent_id,item_type,position,title,quantity,unit_price_ht_cents,source_job_id,description,tax_rate_bp,k_fo,h_mo,k_mo,pu_ht_cents,line_total_ht_cents,line_tax_cents,line_total_ttc_cents)
 values(pg_temp.fx(9),current_setting('test.tenant')::uuid,pg_temp.fx(3),pg_temp.fx(8),'line',1,'Base',5,0,pg_temp.fx(4),'m',0,1,0,1,0,0,0,0),
 (pg_temp.fx(10),current_setting('test.tenant')::uuid,pg_temp.fx(3),pg_temp.fx(8),'line',2,'Déduction',0,0,pg_temp.fx(4),'m',0,1,0,1,0,0,0,0);
select set_config('test.stamp',public.takeoff_geometry_price_stamp(current_setting('test.tenant')::uuid,pg_temp.fx(4),pg_temp.fx(7),pg_temp.fx(6)),true);
create temp table command as select jsonb_build_object('job',pg_temp.fx(4),'page',pg_temp.fx(7),'geometry',pg_temp.fx(6),'contribution',pg_temp.fx(6),'part',0,
  'quantity',2,'line_id',pg_temp.fx(9),'mode','deduction','source_stamp',current_setting('test.stamp'),'shape_revision','shape1') proof,
  jsonb_build_array(jsonb_build_object('op','update','id',pg_temp.fx(9),'data',jsonb_build_object('quantity',3))) operations,
  clock_timestamp() token;
create function pg_temp.submit(p_changes jsonb default null) returns void language sql as $$
  insert into private.estimate_batch_receipts(version_id,operation_key,tenant_id,project_id,actor_id,canonical_request,response)
  select pg_temp.fx(3),pg_temp.fx(10),current_setting('test.tenant')::uuid,pg_temp.fx(2),pg_temp.fx(1),
    jsonb_build_object('expectedUpdatedAt',c.token,'operations',coalesce(p_changes,private.canonical_estimate_batch_operations(c.operations))),'{}' from pg_temp.command c
$$;
update public.estimate_items set source_metadata=jsonb_build_object('geometry_price',(select proof from command)) where id=pg_temp.fx(10);
select throws_ok('select pg_temp.submit()','40001','ESTIMATE_BATCH_STALE','price metadata alone cannot allocate a part');
update public.estimate_items set source_metadata=source_metadata||jsonb_build_object('geometry_price_permit',
  (select public.authorize_takeoff_geometry_price(pg_temp.fx(3),pg_temp.fx(1),pg_temp.fx(10),token,proof,operations) from command)) where id=pg_temp.fx(10);
select throws_ok($$select pg_temp.submit('[]')$$,'40001','ESTIMATE_BATCH_STALE','changing the authorized financial operations rolls back');
update public.takeoff_items set is_excluded=true where id=pg_temp.fx(6);
select throws_ok('select pg_temp.submit()','40001','ESTIMATE_BATCH_STALE','excluding the item between preview and commit rolls back');
update public.takeoff_items set is_excluded=false where id=pg_temp.fx(6);
update public.estimate_items set quantity=3 where id=pg_temp.fx(9);
select lives_ok('select pg_temp.submit()','an authorized native receipt records the deduction');
delete from public.estimate_items where id=pg_temp.fx(10);
create function pg_temp.balance(v uuid,line uuid,shape text) returns jsonb language sql as $$
 select public.takeoff_geometry_price_balance(current_setting('test.tenant')::uuid,v,pg_temp.fx(4),pg_temp.fx(7),pg_temp.fx(6),0,line,array[pg_temp.fx(6)],shape)
$$;
select is(pg_temp.balance(pg_temp.fx(3),pg_temp.fx(9),'shape1'),'{"allocated":true,"deducted":2,"changed":false}'::jsonb,'deleting the witness preserves amount and identity');
select is(pg_temp.balance(pg_temp.fx(3),pg_temp.fx(9),'redrawn')->>'changed','true','redrawing the retained shapes requires reconciliation');
select set_config('miaouffrage.estimate_v3_writer','',true);
select set_config('request.jwt.claim.sub',pg_temp.fx(1)::text,true);
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.fx(1),'role','authenticated')::text,true);
select set_config('test.copy',public.duplicate_estimate_version(pg_temp.fx(3),false)::text,true);
select is(pg_temp.balance(current_setting('test.copy')::uuid,(select id from public.estimate_items where version_id=current_setting('test.copy')::uuid and title='Base'),'shape1'),
  '{"allocated":true,"deducted":2,"changed":false}'::jsonb,'ordinary duplication inherits allocations and maps the new base line even when no witness remains');
-- The native receipt carries an alternative contour under the model contribution already sent to this line.
insert into takeoff_internal.geometry_price_allocations(version_id,job_id,page_id,geometry_id,contribution_id,part,shape_revision,base_line_id,quantity,mode)
  values(pg_temp.fx(3),pg_temp.fx(4),pg_temp.fx(7),pg_temp.fx(11),pg_temp.fx(12),0,'net',pg_temp.fx(9),1,'deduction');
select is(public.takeoff_geometry_price_balance(current_setting('test.tenant')::uuid,pg_temp.fx(3),pg_temp.fx(4),pg_temp.fx(7),pg_temp.fx(11),0,pg_temp.fx(9),array[pg_temp.fx(12)],'net')->>'deducted',
  '1','the stored contribution, distinct from its vector alternative, provides the deducted balance');
select is(public.takeoff_geometry_price_balance(current_setting('test.tenant')::uuid,pg_temp.fx(3),pg_temp.fx(4),pg_temp.fx(7),pg_temp.fx(11),0,pg_temp.fx(9),array[pg_temp.fx(11)],'net')->>'deducted',
  '0','the contour alone cannot consume another contribution balance');
select ok(not has_function_privilege('authenticated','public.takeoff_geometry_price_bindings(uuid,uuid,uuid)','execute')
  and not has_function_privilege('anon','public.takeoff_geometry_price_bindings(uuid,uuid,uuid)','execute'),
  'bound price sources require the estimating server');
select * from finish();
rollback;
