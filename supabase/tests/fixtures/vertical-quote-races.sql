-- Runs after the second reading is accepted and V1's editor lease is held. All five competing calls execute
-- real writers. Each one uses an isolated transaction and rolls back on its lock timeout.
select is(extensions.dblink_exec('race_setup',format($setup$
  begin;
  select set_config('miaouffrage.estimate_v3_writer',%4$L,true);
  insert into public.estimate_items(id,tenant_id,version_id,parent_id,item_type,position,title,description,quantity,unit_code,pricing_status,
    unit_price_ht_cents,tax_rate_bp,k_fo,h_mo,h_mo_majoration,k_mo,pu_ht_cents,line_total_ht_cents,line_tax_cents,line_total_ttc_cents)
    select %5$L,i.tenant_id,i.version_id,i.parent_id,'line',9000,'Témoin hors sélection','u',1,'u','priced',0,0,1,0,1,1,0,0,0,0
    from public.estimate_items i where i.version_id=%4$L and i.item_type='line' limit 1;
  insert into public.takeoff_level_stacks(tenant_id,project_id,revision,created_by,updated_by)
    values(%1$L,%2$L,1,%3$L,%3$L);
  insert into public.takeoff_vertical_registers(tenant_id,project_id,revision,created_by,updated_by)
    values(%1$L,%2$L,1,%3$L,%3$L);
  commit;$setup$,pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),pg_temp.f(730),pg_temp.f(8808))),'COMMIT','verticals use the same owned affaire and version as the send');
create function pg_temp.race_part_cmd(expected_ integer,intent_ integer) returns jsonb language sql as $$
  select jsonb_build_object('gesture','set','intent_key',pg_temp.f(intent_),'item_id',pg_temp.f(300),'expected_revision',expected_,
    'part',jsonb_build_object('measure','slabs','quantity',2,'unit','u','scope_kind','all','shaft_id',null,'shaft_number',null,'shaft_label',null,
    'lines',jsonb_build_array(jsonb_build_object('nature','EU','material_key','pvc','diameter_key','ø:100','material','PVC','diameter','Ø100')),
    'verticals_count',1,'left_out_count',0,'register_revision',1,'stack_revision',1,'list_revision',1))
$$;
select is((select x.part->>'active' from extensions.dblink('race_setup',format(
  'select public.set_takeoff_item_vertical_part(%L,%L,%L,%L::jsonb)',pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),pg_temp.race_part_cmd(0,8801))) x(part jsonb)),'true','freeze the real 2c part');
create temp table race_vertical_preview as select public.preview_takeoff_vertical_send(pg_temp.tenant(),pg_temp.f(1),pg_temp.f(20),pg_temp.f(730),true,
  jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(300),'action','set','recompose',true,'accept_gap',true))) payload;
create temp table race_vertical_confirm as
  with intended as(select payload,l, payload#>'{pricing,items}' items,payload#>'{pricing,params}' params
    from race_vertical_preview,lateral jsonb_array_elements(payload#>'{plan,lines}') l where l->>'selected'='true'),
  projected as(select *,private.estimate_v3_compute_items((select jsonb_agg(case when i->>'id'=l->>'estimate_item_id' then
    jsonb_set(i,'{quantity}',l->'quantity_after') else i end order by n) from jsonb_array_elements(items) with ordinality x(i,n)),params) price from intended)
  select format('select public.confirm_takeoff_vertical_send(%L,%L,%L,%L,true,%L::jsonb,%L,%L,%L::jsonb)',
    pg_temp.tenant(),pg_temp.f(1),pg_temp.f(20),pg_temp.f(730),payload#>'{plan,choices}',pg_temp.f(8802),payload->>'digest',
    jsonb_build_object('before',payload#>'{plan,ht_before}','after',price#>'{totals,total_ht_cents}',
      'lines',jsonb_build_object(l->>'item_id',jsonb_build_array(l->'ht_before',(select pl->'line_total_ht_cents'
        from jsonb_array_elements(price->'lines') pl where pl->>'id'=l->>'estimate_item_id'))))) command from projected;
select is(extensions.dblink_exec('race_b','begin'),'BEGIN','the vertical confirmation holds its transaction open');
select is((select x.sent->>'replayed' from extensions.dblink('race_b',(select command from race_vertical_confirm)) x(sent jsonb)),'false','real vertical send reached its receipt under locks');
-- The active target was created by a plan. Cascading deletion from that job must fail on the journal FK.
select is(extensions.dblink_exec('race_b','set local role postgres'),'SET','check the actual cascade with table-owner privileges');
select is(extensions.dblink_exec('race_b',$remote$
  create function pg_temp.try_delete_vertical_job(version_ uuid) returns text language plpgsql as $probe$
  declare source_job uuid; last_constraint text;
  begin
    select r.job_id into strict source_job from public.takeoff_item_vertical_send_parts v
    join public.takeoff_item_send_targets t on t.id=v.target_id join public.takeoff_item_send_receipts r on r.id=t.created_by_receipt_id
    where v.version_id=version_ and v.state='live';
    begin
      -- ON DELETE SET NULL on the estimate line is itself a v3 line edit. Give this owned
      -- transaction that writer context so the terminal constraint can be reached.
      perform set_config('miaouffrage.estimate_v3_writer',version_::text,true);
      delete from public.takeoff_jobs where id=source_job;
      set constraints public.takeoff_vertical_send_target_fkey immediate;
      raise exception 'unexpected deletion' using errcode='P0002';
    exception when foreign_key_violation then
      get stacked diagnostics last_constraint=constraint_name;
      return last_constraint;
    when no_data_found then return 'no protected target';
    end;
  end;$probe$;$remote$),'CREATE FUNCTION','prepare the transactional delete probe');
select is((select r.name from extensions.dblink('race_b',format('select pg_temp.try_delete_vertical_job(%L)',pg_temp.f(730))) r(name text)),
  'takeoff_vertical_send_target_fkey','deleting the source job cannot cascade away a sent vertical');
select is(extensions.dblink_exec('race_b','set local role service_role'),'SET','restore the vertical writer context');
create function pg_temp.race_lock_timeout(s text,stmt text,holder text default 'race_b') returns text language plpgsql as $$
declare error_text text; observed_wait boolean;
begin
  perform extensions.dblink_exec(s,'begin; set local lock_timeout=''1000ms''');
  if s='race_a' then perform extensions.dblink_exec(s,pg_temp.as_server_sql()); end if;
  perform extensions.dblink_send_query(s,stmt);
  observed_wait:=pg_temp.waits_for(s,holder);
  perform pg_temp.answered(s);
  begin perform * from extensions.dblink_get_result(s) as r(result text);
  exception when others then error_text:=sqlstate; end;
  perform * from extensions.dblink_get_result(s,false) as r(result text);
  perform extensions.dblink_exec(s,'rollback');
  return case when observed_wait then error_text else coalesce(error_text,'did not wait') end;
end;
$$;
-- The purchase RPC validates its request shape before locking the version. It has not charged a draft when it waits.
select is(pg_temp.race_lock_timeout('race_c',format('select public.create_estimate_purchase_order_drafts(%L,%L,%L,%L)',
  pg_temp.f(730),pg_temp.f(8803),jsonb_build_array(jsonb_build_object('item_id',i.id,'review_fingerprint',repeat('a',64))),
  jsonb_build_array(jsonb_build_object('supplier_id',pg_temp.f(8804),'delivery_site_id',pg_temp.f(8805),'delivery_site_updated_at',now(),'item_ids',jsonb_build_array(i.id))))),
  '55P03','real purchase draft writer waits for the vertical send') from public.estimate_items i
  where i.version_id=pg_temp.f(730) and i.id=(select (l->>'estimate_item_id')::uuid from race_vertical_preview,lateral jsonb_array_elements(payload#>'{plan,lines}') l where l->>'selected'='true');
select is(pg_temp.race_lock_timeout('race_c',format('update public.estimate_items set title=title where id=%L returning id',i.id)),
  '55P03','an editor update outside the selected line waits on the same draft') from public.estimate_items i where i.id=pg_temp.f(8808);
select is(pg_temp.race_lock_timeout('race_c',format('select public.duplicate_estimate_version(%L,false)',pg_temp.f(730))),
  '55P03','version duplication waits for the journal');
select is(pg_temp.race_lock_timeout('race_a',pg_temp.send_sql(8806,'20-second-reading')),
  '55P03','the real plan confirmation waits on the same affaire');
select is(pg_temp.race_lock_timeout('race_a',format('select public.set_takeoff_item_vertical_part(%L,%L,%L,%L)',
  pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1),pg_temp.race_part_cmd(1,8807))),
  '55P03','a new 2c revision waits for the vertical confirmation');
select is(extensions.dblink_exec('race_b','rollback'),'ROLLBACK','discard the vertical send for the existing old-contract race that follows');
select is((select count(*) from public.takeoff_item_vertical_send_parts where version_id=pg_temp.f(730)),0::bigint,'all five conflicts left the vertical journal intact');
select ok(not exists(select from private.estimate_purchase_receipts where idempotency_key=pg_temp.f(8803)),'the blocked purchase created no receipt');

-- Reverse the order: let the real editor hold the unrelated line. A failed vertical confirmation cannot publish a receipt.
select is(extensions.dblink_exec('race_c','begin'),'BEGIN','open the other editor');
select is(extensions.dblink_exec('race_c',format('update public.estimate_items set title=title where id=%L',pg_temp.f(8808))),
  'UPDATE 1','another editor holds an ordinary line outside the selection');
select is(pg_temp.race_lock_timeout('race_b',(select command from race_vertical_confirm),'race_c'),'55P03',
  'the whole vertical confirmation is aborted when the editor holds an unrelated line');
select is(extensions.dblink_exec('race_c','rollback'),'ROLLBACK','close the other editor');
select ok(not exists(select from public.takeoff_item_send_receipts where request_id=pg_temp.f(8802)),
  'retryable vertical conflict left no receipt');

-- The original admissions that follow require the exact pre-race 2c revision (zero).
select is(extensions.dblink_exec('race_setup',format($clean$
  begin;
  delete from public.takeoff_item_vertical_part_events where intent_key=%1$L and project_id=%2$L;
  delete from public.takeoff_item_vertical_parts where item_id=%3$L and project_id=%2$L;
  delete from public.takeoff_vertical_registers where project_id=%2$L;
  delete from public.takeoff_level_stacks where project_id=%2$L;
  select set_config('miaouffrage.estimate_v3_writer',%4$L,true);
  delete from public.estimate_items where id=%5$L and version_id=%4$L;
  commit;$clean$,pg_temp.f(8801),pg_temp.f(20),pg_temp.f(300),pg_temp.f(730),pg_temp.f(8808))),'COMMIT','restore only the data created for the five vertical races');
update plans set body=pg_temp.plan_into(pg_temp.f(1120), pg_temp.f(730)) where name='20-second-reading';
