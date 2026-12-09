-- Each fictional history starts from the same real 25.30 m send and draft lease.
-- Carry results across savepoint rollback so each pgTAP assertion remains numbered.
create function pg_temp.line_preview(operation text, item_ integer default 302, version_ uuid default pg_temp.f(900))
returns jsonb language sql as $$
 select l from jsonb_array_elements(public.preview_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),version_,true,
 jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(item_),'action',operation)))#>'{plan,lines}') l
 where l->>'selected'='true'
$$;
create function pg_temp.line_receipt(version_ uuid, operation text, before_ integer, after_ integer)
returns jsonb language plpgsql as $$
declare choices jsonb:=jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(302),'action',operation,'recompose',true));
  preview jsonb;
begin
  preview:=public.preview_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),version_,true,choices);
  return public.confirm_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),version_,true,choices,
    gen_random_uuid(),preview->>'digest',jsonb_build_object('before',before_,'after',after_,
    'lines',jsonb_build_object(pg_temp.f(302)::text,jsonb_build_array(before_,after_))));
exception when others then return jsonb_build_object('error',sqlerrm);
end;
$$;
savepoint unitless;
select pg_temp.sign_in(1);
select set_config('miaouffrage.estimate_v3_writer',pg_temp.f(900)::text,true);
update public.estimate_items set unit_code=null,pricing_status='out_of_scope',source_provider='dpgf',quantity=31,
  source_metadata=source_metadata||jsonb_build_object('takeoff_quantity_policy',jsonb_build_object('version',2,
    'contributions',jsonb_build_array(jsonb_build_object('job_id',pg_temp.f(8140),'quantity',5,'protective',0,'printed_gap',0,
    'item_ids',jsonb_build_array(pg_temp.f(8141)))))) where version_id=pg_temp.f(900) and item_type='line';
set local role authenticated;
select jsonb_build_array(value->'unit',value#>'{vertical,unit}',value#>'{plans,0,quantity}',value#>'{plans,0,unit}') unitless
from jsonb_each(public.read_takeoff_vertical_line_sources(pg_temp.f(10),pg_temp.f(20),pg_temp.f(900))) \gset
reset role;
insert into public.dpgf_imports(id,tenant_id,user_id,filename,source_format,status,row_count,parse_mode,project_id)
values(pg_temp.f(8142),pg_temp.f(10),pg_temp.f(1),'Unités fictives.xlsx','xlsx','completed',1,'server',pg_temp.f(20));
insert into public.dpgf_rows_mapped(id,tenant_id,import_id,payload,status)
values(pg_temp.f(8143),pg_temp.f(10),pg_temp.f(8142),'{"mapped_row":{"unite":"ml"}}','mapped');
update public.estimate_items set source_metadata=source_metadata||jsonb_build_object('mapped_row_id',pg_temp.f(8143))
  where version_id=pg_temp.f(900) and item_type='line';
set local role authenticated;
select value#>'{plans,0,unit}' mapped_unit from jsonb_each(public.read_takeoff_vertical_line_sources(pg_temp.f(10),pg_temp.f(20),pg_temp.f(900))) \gset
reset role;
update public.estimate_items set source_metadata=source_metadata||'{"dpgf_source_unit":"m"}' where version_id=pg_temp.f(900) and item_type='line';
set local role authenticated;
select value#>'{plans,0,unit}' as historical_unit_json from jsonb_each(public.read_takeoff_vertical_line_sources(pg_temp.f(10),pg_temp.f(20),pg_temp.f(900))) \gset
reset role;
rollback to savepoint unitless;
select is(:'unitless'::jsonb,'[null,"ml",5,null]'::jsonb,'Hors lot keeps the sent unit and five historical units of unknown denomination');
select is(:'mapped_unit'::jsonb,'"ml"'::jsonb,'a legacy mapping in the affaire attests the historical unit');
select is(:'historical_unit_json'::jsonb,'"m"'::jsonb,'Hors lot retains the attested DPGF unit of its historical contribution');

savepoint diameter;
-- Seed the two fields as if the poste had this diameter at the first send.
set local session_replication_role=replica;
update public.takeoff_list_revision_entries set qualifiers='{"diameter":"DN 80/100"}' where item_id=pg_temp.f(302);
update public.takeoff_item_send_targets set diameter=private.takeoff_item_send_diameter('DN 80/100') where item_id=pg_temp.f(302);
set local session_replication_role=origin;
select coalesce(pg_temp.line_preview('set')->>'reason','') diameter_same \gset
set local session_replication_role=replica;
update public.takeoff_list_revision_entries set qualifiers='{"diameter":"DN 81/100"}' where item_id=pg_temp.f(302);
set local session_replication_role=origin;
select coalesce(pg_temp.line_preview('set')->>'reason','') diameter_changed \gset
rollback to savepoint diameter;
select is(:'diameter_same'::text,'Cette révision est déjà au devis.','identical DN 80/100 remains sent');
select ok(:'diameter_changed' like '%diamètre%','a genuinely different diameter blocks a send');

savepoint identity;
-- The plan target has acquired a known basis and material. The next list is incompatible in both fields.
set local session_replication_role=replica;
update public.takeoff_item_send_targets set basis='axe exterieur',material='pvc',network='eu'
  where item_id=pg_temp.f(302);
update public.takeoff_list_revision_entries set measurement_basis='axe intérieur',qualifiers='{"material":"acier","network":"EU"}'
  where item_id=pg_temp.f(302);
set local session_replication_role=origin;
select pg_temp.line_preview('set')->>'reason' identity_refusal \gset
select private.vertical_plan_facts(pg_temp.f(10),pg_temp.f(900),
  jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(302))))->0 vertical_identity \gset
select private.vertical_plan_omission(pg_temp.f(10),pg_temp.f(900),pg_temp.f(310),pg_temp.f(8010),pg_temp.f(302),
  jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(302),'unit','m'))) plan_refusal \gset
rollback to savepoint identity;
select ok(:'identity_refusal' like '%base de mesure%', 'vertical onto plan refuses a different known material or basis');
select ok(:'vertical_identity'::jsonb @> '{"basis":"axe exterieur","material":"pvc","network":"eu","diameter":null}',
  'the draft projects all four identity fields to the plan');
select is(:'plan_refusal'::text,'vertical_target_unavailable','the writer rechecks the incoming plan against the same target');

savepoint split;
-- An existing, regular plan compartment beside Non réparti. Only the setup seeds this journal.
set local session_replication_role=replica;
update public.takeoff_item_send_targets set breakdown='by_level',compartment_key='unallocated' where item_id=pg_temp.f(302);
insert into public.estimate_items
select (jsonb_populate_record(null::public.estimate_items,to_jsonb(i)||jsonb_build_object('id',pg_temp.f(8001),'position',2,'title','Étage 1','quantity',12.2))).*
from public.estimate_items i where version_id=pg_temp.f(900) and item_type='line';
insert into public.takeoff_item_send_targets(id,tenant_id,project_id,version_id,item_id,breakdown,compartment_key,line_kind,unit_code,created_by_receipt_id,estimate_item_id)
select pg_temp.f(8002),tenant_id,project_id,version_id,item_id,'by_level','level:[null,"1"]','new_line',unit_code,created_by_receipt_id,pg_temp.f(8001)
from public.takeoff_item_send_targets where item_id=pg_temp.f(302);
insert into public.takeoff_item_send_parts(tenant_id,project_id,version_id,target_id,receipt_id,job_id,item_id,plan_logical_id,kind,answer_id,answer_revision,decision_revision,observation_ids,takeoff_item_ids,quantity,unit,unit_code,pages)
select tenant_id,project_id,version_id,id,created_by_receipt_id,pg_temp.f(8010),item_id,pg_temp.f(8011),'measured',pg_temp.f(8012),repeat('a',64),1,array[pg_temp.f(8013)],array[pg_temp.f(8014)],12.2,'m','m',array[1] from public.takeoff_item_send_targets where id=pg_temp.f(8002);
set local session_replication_role=origin;
savepoint missing_compartment;
set local session_replication_role=replica;
insert into public.takeoff_item_send_parts
select (jsonb_populate_record(null::public.takeoff_item_send_parts,to_jsonb(p)||jsonb_build_object(
  'id',pg_temp.f(8101),'target_id',t.id,'plan_logical_id',pg_temp.f(8102),'job_id',pg_temp.f(8103),
  'answer_id',pg_temp.f(8104),'observation_ids',array[pg_temp.f(8105)],'takeoff_item_ids',array[pg_temp.f(8106)]))).*
from public.takeoff_item_send_parts p cross join public.takeoff_item_send_targets t
where p.target_id=pg_temp.f(8002) and t.item_id=pg_temp.f(302) and t.compartment_key='unallocated';
update public.estimate_items set quantity=38 where id=(select estimate_item_id from public.takeoff_item_send_targets where compartment_key='unallocated');
set local session_replication_role=origin;
select pg_temp.line_receipt(pg_temp.f(900),'withdraw',0,0) removed \gset
select estimate_item_id original_line from public.takeoff_item_send_targets where item_id=pg_temp.f(302) and compartment_key='unallocated' \gset
select set_config('miaouffrage.estimate_v3_writer',pg_temp.f(900)::text,true);
delete from public.estimate_items where id=pg_temp.f(8001);
savepoint missing_floor;
select pg_temp.line_receipt(pg_temp.f(900),'set',0,0) resend \gset
select quantity recomposed from public.estimate_items where id=:'original_line' \gset
select sum(quantity) floor_plan from public.takeoff_item_send_parts where target_id=pg_temp.f(8002) and state='live' \gset
rollback to savepoint missing_floor;
delete from public.estimate_items where id=:'original_line';
select pg_temp.line_receipt(pg_temp.f(900),'set',0,0) missing_target \gset
select count(*) remaining_lines from public.estimate_items where version_id=pg_temp.f(900) and item_type='line' \gset
rollback to savepoint missing_compartment;
select pg_temp.write(1,pg_temp.cmd('set',8050,302,1,pg_temp.part(27.3)));
select pg_temp.line_receipt(pg_temp.f(900),'set',0,0) split_receipt \gset
select jsonb_agg(jsonb_build_array(t.compartment_key,t.estimate_item_id,i.quantity) order by t.compartment_key) compartments
 from public.takeoff_item_send_targets t join public.estimate_items i on i.id=t.estimate_item_id where t.item_id=pg_temp.f(302) \gset
select estimate_item_id split_original from public.takeoff_item_send_targets where item_id=pg_temp.f(302) and compartment_key='unallocated' \gset
select pg_temp.write(1,pg_temp.cmd('set',8051,300,0,pg_temp.part(5)));
select pg_temp.line_preview('set',300)->>'mode' new_mode \gset
set local session_replication_role=replica;
update public.takeoff_item_send_targets set item_id=pg_temp.f(300),estimate_item_id=null,compartment_key='together',breakdown='together' where id=pg_temp.f(8002);
update public.takeoff_item_send_parts set item_id=pg_temp.f(300) where target_id=pg_temp.f(8002);
delete from public.estimate_items where id=pg_temp.f(8001);
set local session_replication_role=origin;
select coalesce(pg_temp.line_preview('set',300)->>'reason','') deleted_reason \gset
rollback to savepoint split;
select is(:'removed'::jsonb#>'{lines,0,quantity_after}','13'::jsonb,'withdrawal leaves the 12.20 m of Non réparti on its line');
select is(jsonb_build_array(:'resend'::jsonb->'error',:'resend'::jsonb#>'{lines,0,estimate_item_id}',:'resend'::jsonb#>'{lines,0,quantity_after}',:'recomposed'::numeric,:'floor_plan'::numeric),
  jsonb_build_array(null,:'original_line',38,38,12.2),'deleting the sibling floor still allows the receipt for 13 to 38 m on the same line');
select is(jsonb_build_array(:'missing_target'::jsonb->'error',:'remaining_lines'::integer),'["VERTICAL_SEND_STALE",0]'::jsonb,
  'deleting the requested compartment rejects confirmation without recreating a line');
select is(:'split_receipt'::jsonb#>>'{lines,0,estimate_item_id}',:'split_original','a sibling floor allows the vertical to feed its original line');
select is(:'compartments'::jsonb,jsonb_build_array(jsonb_build_array('level:[null,"1"]',pg_temp.f(8001),12.2),
 jsonb_build_array('unallocated',:'split_original',28)),'both compartment IDs and the floor quantity survive a second send');
select is(:'new_mode'::text,'together','a new poste does not inherit another poste’s breakdown');
select ok(:'deleted_reason' like '%supprimée%','a deleted target with live plan parts cannot create a new line');

savepoint removed;
set local session_replication_role=replica;
insert into public.takeoff_item_send_parts(tenant_id,project_id,version_id,target_id,receipt_id,job_id,item_id,plan_logical_id,kind,answer_id,answer_revision,decision_revision,observation_ids,takeoff_item_ids,quantity,unit,unit_code,pages)
select tenant_id,project_id,version_id,id,created_by_receipt_id,pg_temp.f(8010),item_id,pg_temp.f(8011),'measured',pg_temp.f(8012),repeat('a',64),1,array[pg_temp.f(8013)],array[pg_temp.f(8014)],12.2,'m','m',array[1] from public.takeoff_item_send_targets where item_id=pg_temp.f(302);
update public.estimate_items set quantity=38 where version_id=pg_temp.f(900) and item_type='line';
-- A newer list without the former poste.
insert into public.takeoff_list_revisions(id,tenant_id,project_id,revision,cause,sources,item_count,content_sha256,gesture_sha256,intent_key,created_by)
select pg_temp.f(8060),tenant_id,project_id,revision+1,cause,sources,0,repeat('b',64),repeat('c',64),pg_temp.f(8061),created_by from public.takeoff_list_revisions where id=pg_temp.f(310);
set local session_replication_role=origin;
select pg_temp.line_preview('withdraw') removed_preview \gset
select pg_temp.line_receipt(pg_temp.f(900),'withdraw',0,0) removed_receipt \gset
select quantity remaining from public.estimate_items where version_id=pg_temp.f(900) and item_type='line' \gset
rollback to savepoint removed;
select is(:'removed_preview'::jsonb->>'action','withdraw','an absent list entry does not change the unit');
select is(:'removed_receipt'::jsonb#>'{lines,0,quantity_after}','13'::jsonb,'receipt confirms only the remaining 12.20 m of plan, rounded to 13');
select is(:'remaining'::numeric,13::numeric,'withdrawal from a removed poste updates the actual quote');

savepoint history;
-- A DPGF block already retired by a remesure. The legacy policy remains on the line like the real writer leaves it.
set local session_replication_role=replica;
update public.estimate_items set quantity=26, imposed_pu_ht_cents=123, source_provider='dpgf',source_metadata=source_metadata||jsonb_build_object('takeoff_quantity_policy',
 jsonb_build_object('version',2,'contributions',jsonb_build_array(jsonb_build_object('job_id',pg_temp.f(8110),'quantity',10,'protective',0,'printed_gap',0,'item_ids',jsonb_build_array(pg_temp.f(8114)))))) where version_id=pg_temp.f(900) and item_type='line';
update public.takeoff_item_send_targets set breakdown='dpgf',compartment_key='dpgf',line_kind='dpgf_line' where item_id=pg_temp.f(302);
insert into public.takeoff_item_send_parts(tenant_id,project_id,version_id,target_id,receipt_id,job_id,item_id,plan_logical_id,kind,answer_id,answer_revision,decision_revision,observation_ids,takeoff_item_ids,quantity,unit,unit_code,pages,state,replaced_at,replaced_by_receipt_id)
select tenant_id,project_id,version_id,id,created_by_receipt_id,pg_temp.f(8110),item_id,pg_temp.f(8111),'measured',pg_temp.f(8112),repeat('a',64),1,array[pg_temp.f(8113)],array[pg_temp.f(8114)],10,'ml','ml',array[1],'replaced',now(),created_by_receipt_id from public.takeoff_item_send_targets where item_id=pg_temp.f(302);
set local session_replication_role=origin;
select set_config('miaouffrage.estimate_v3_writer',pg_temp.f(900)::text,true);
select public.estimate_v3_complete_entry_for_writer(pg_temp.f(900),array(select id from public.estimate_items where version_id=pg_temp.f(900) and item_type='line'));
select pg_temp.sign_in(1);
set local role authenticated;
create temp table review_copy as select public.duplicate_estimate_version(pg_temp.f(900),false) id;
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
create temp table review_grandchild as select public.duplicate_estimate_version(id,false) id from review_copy;
reset role;
insert into public.draft_locks(version_id,user_id,tenant_id,expires_at,session_id)
 select v.id,pg_temp.f(1),pg_temp.f(10),now()+interval '5 minutes',gen_random_uuid() from
 (select id from review_copy union all select id from review_grandchild) v;
-- A new revision has the same quantity, while both copies still hold the first sent inscription.
select pg_temp.write(1,pg_temp.cmd('set',8172,302,1,pg_temp.part(27.3)));
select pg_temp.write(1,pg_temp.cmd('set',8173,302,2,pg_temp.part(25.3)));
create function pg_temp.quote_roundtrip(v uuid) returns jsonb language plpgsql as $$
declare again jsonb; removed jsonb;
begin
  again:=pg_temp.line_receipt(v,'set',3198,3198);
  removed:=pg_temp.line_receipt(v,'withdraw',3198,0);
  if again ? 'error' or removed ? 'error' then return jsonb_build_object('resend',again->'error','withdraw',removed->'error'); end if;
  return jsonb_build_array(again#>'{lines,0,quantity_after}',again#>'{amounts,after}',removed#>'{lines,0,quantity_after}',removed#>'{amounts,after}');
end; $$;
select pg_temp.line_preview('set',302,id)->>'plan_quantity' copied_plan from review_copy \gset
select pg_temp.quote_roundtrip(pg_temp.f(900)) original_amounts \gset
select pg_temp.quote_roundtrip(id) copied_amounts from review_copy \gset
delete from public.estimate_versions where id=pg_temp.f(900);
set constraints all immediate;
set constraints all deferred; -- the next ordinary send writes its receipt at the end of its transaction
select pg_temp.quote_roundtrip(id) grandchild_amounts from review_grandchild \gset
rollback to savepoint history;
select is(:'copied_plan'::numeric,0::numeric,'the copy knows which replaced plan had already covered the historical 10 m');
select is(:'original_amounts'::jsonb,'[26,3198,0,0]'::jsonb,'original DPGF resend and withdrawal in cents');
select is(:'copied_amounts'::jsonb,:'original_amounts'::jsonb,'the first copy has the same receipts and cents');
select is(:'grandchild_amounts'::jsonb,:'original_amounts'::jsonb,'the grandchild has the same receipts and cents after deleting the original');
