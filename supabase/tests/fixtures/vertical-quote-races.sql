-- Runs after the second reading is accepted and V1's editor lease is held. All five competing calls execute
-- real writers. Each one uses an isolated transaction and rolls back on its lock timeout.
select is(extensions.dblink_exec('race_setup',format($setup$
  begin;
  insert into public.takeoff_level_stacks(tenant_id,project_id,revision,created_by,updated_by)
    values(%1$L,%2$L,1,%3$L,%3$L);
  insert into public.takeoff_vertical_registers(tenant_id,project_id,revision,created_by,updated_by)
    values(%1$L,%2$L,1,%3$L,%3$L);
  commit;$setup$,pg_temp.tenant(),pg_temp.f(20),pg_temp.f(1))),'COMMIT','verticals use the same owned affaire and version as the send');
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
create function pg_temp.race_lock_timeout(s text,stmt text) returns text language plpgsql as $$
declare error_text text; observed_wait boolean;
begin
  perform extensions.dblink_exec(s,'begin; set local lock_timeout=''1000ms''');
  if s='race_a' then perform extensions.dblink_exec(s,pg_temp.as_server_sql()); end if;
  perform extensions.dblink_send_query(s,stmt);
  observed_wait:=pg_temp.waits_for(s,'race_b');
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
  '55P03','an editor update outside the selected line waits on the same draft') from public.estimate_items i
  where i.version_id=pg_temp.f(730) and i.id<>(select (l->>'estimate_item_id')::uuid from race_vertical_preview,lateral jsonb_array_elements(payload#>'{plan,lines}') l where l->>'selected'='true')
  order by (i.item_type='line') desc,i.id limit 1;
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
