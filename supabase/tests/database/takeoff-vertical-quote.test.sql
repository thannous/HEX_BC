begin;
create extension if not exists pgtap with schema extensions;
set local search_path=extensions,public,pg_catalog;
select no_plan();
\ir ../fixtures/vertical-quote-postes.sql
-- Send a real 2c part to a draft. Keep these checks in this transaction to reuse the two-company fixture.
insert into public.estimate_versions (id,tenant_id,project_id,version_number,calc_engine_version,max_section_depth,
  currency,status,margin_mode,margin_multiplier,margin_bp,global_coefficient,discount_bp,discount_mode,tax_rate_bp,
  rounding_mode,rounding_step_cents,sale_coefficient_fo,sale_coefficient_mo,gross_ht_cents,discount_applied_cents,
  commercial_rounding_cents,total_ht_cents,total_tax_cents,total_ttc_cents)
values(pg_temp.f(900),pg_temp.f(10),pg_temp.f(20),1,3,3,'EUR','draft','fixed',1,0,1,0,'simple',2000,'none',1,1.3,1.2,0,0,0,0,0,0);
select pg_temp.write(1,pg_temp.cmd('set',901,302,0,pg_temp.part(25.3)));
create function pg_temp.quote_choices() returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(302),'action','set'))
$$;
create function pg_temp.quote_preview() returns jsonb language sql as $$
  select public.preview_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),pg_temp.f(900),true,pg_temp.quote_choices())
$$;
create temp table vertical_preview as select pg_temp.quote_preview() as payload;
create function pg_temp.confirm_quote(ht integer default 0) returns jsonb language sql as $$
  select public.confirm_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),pg_temp.f(900),true,pg_temp.quote_choices(),
    pg_temp.f(902),payload->>'digest',jsonb_build_object('before',0,'after',ht,'lines',jsonb_build_object(pg_temp.f(302)::text,jsonb_build_array(0,ht))))
    from vertical_preview
$$;
select is((select (payload#>>'{plan,lines,0,quantity_after}')::numeric from vertical_preview),26::numeric,'25.30 m rounds once to 26 m');
select is((select count(*) from public.estimate_items where version_id=pg_temp.f(900)),0::bigint,'preview creates no sections or lines');
select throws_ok('select pg_temp.confirm_quote()','55000','VERTICAL_SEND_LEASE','first confirmation requires the editor lease');
insert into public.draft_locks(version_id,user_id,tenant_id,expires_at,session_id)
  values(pg_temp.f(900),pg_temp.f(1),pg_temp.f(10),now()+interval '5 minutes',pg_temp.f(903));
select throws_ok('select pg_temp.confirm_quote(1)','40001','VERTICAL_SEND_AMOUNT_CHANGED','one cent of difference rolls back the entire send');
select is((select count(*) from public.takeoff_item_vertical_send_parts where version_id=pg_temp.f(900)),0::bigint,'failed confirmation left no journal');
select is(pg_temp.confirm_quote()->>'replayed','false','first confirmation commits');
set constraints all immediate;
set constraints all deferred;
select is((select quantity from public.estimate_items where version_id=pg_temp.f(900) and item_type='line'),26::numeric,'canonical writer persisted 26 m');
\ir ../fixtures/vertical-quote-line-regressions.sql
delete from public.draft_locks where version_id=pg_temp.f(900);
select is(pg_temp.confirm_quote()->>'replayed','true','a lost response is returned after releasing the lease');
-- A known request is only a lookup after current rights have been re-established. It never extends the old actor's access.
update public.tenant_memberships set is_default=false where user_id=pg_temp.f(1);
update public.tenant_memberships set is_default=true where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(11);
select throws_ok('select pg_temp.confirm_quote()','42501','REDISTRIBUTION_FORBIDDEN','switching the active company also hides a known receipt');
update public.tenant_memberships set is_default=false where user_id=pg_temp.f(1);
update public.tenant_memberships set is_default=true where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(10);
update public.tenant_memberships set role='viewer' where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(10);
select throws_ok('select pg_temp.confirm_quote()','42501','REDISTRIBUTION_FORBIDDEN','a former writer cannot replay after becoming a viewer');
update public.tenant_memberships set role='engineer' where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(10);
update public.estimate_projects set is_archived=true where id=pg_temp.f(20);
select throws_ok('select pg_temp.confirm_quote()','42501','REDISTRIBUTION_FORBIDDEN','an archived affaire refuses the known write intent');
update public.estimate_projects set is_archived=false where id=pg_temp.f(20);
update public.tenants set is_active=false where id=pg_temp.f(10);
select throws_ok('select pg_temp.confirm_quote()','42501','REDISTRIBUTION_FORBIDDEN','a suspended tenant cannot replay');
update public.tenants set is_active=true where id=pg_temp.f(10);
select is(pg_temp.confirm_quote()->>'replayed','true','restored rights permit consultation without a lease');

select throws_ok($q$select public.preview_takeoff_vertical_send(pg_temp.f(11),pg_temp.f(1),pg_temp.f(21),pg_temp.f(900),true,'[]')$q$,
  '42501','REDISTRIBUTION_FORBIDDEN','same member cannot choose their other company');
select throws_ok($q$select public.preview_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(3),pg_temp.f(20),pg_temp.f(900),true,'[]')$q$,
  '42501','REDISTRIBUTION_FORBIDDEN','viewer cannot prepare a write');
select throws_ok($q$select public.preview_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),pg_temp.f(900),true,
  jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(330),'action','set')))$q$,'22023','VERTICAL_SEND_INVALID',
  'choosing a poste in the other company reveals no quantity or receipt');
select throws_ok($q$select public.confirm_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),pg_temp.f(900),true,
  pg_temp.quote_choices(),pg_temp.f(902),repeat('0',64),'{}')$q$,'40001','VERTICAL_SEND_REQUEST_CONFLICT',
  'reusing a receipt key for another request discloses no result');
select is((select count(*) from pg_constraint where conrelid='public.takeoff_item_vertical_send_parts'::regclass
  and confrelid='public.takeoff_item_send_receipts'::regclass),1::bigint,'one unambiguous relationship to receipts');
\ir ../fixtures/vertical-quote-vectors.sql
select is(private.takeoff_item_send_composed((row_->>0)::numeric,(row_->>1)::numeric+(row_->>2)::numeric,0,1),
  (row_->>3)::numeric,'same reference, raw plan quantity and vertical as the planner')
from vertical_vectors, lateral jsonb_array_elements(doc->'quantity') row_;
select is(jsonb_build_array(jsonb_array_length(coalesce(h.metadata#>'{takeoff_quantity_policy,contributions}','[]')),h.ambiguous),
  jsonb_build_array(test->'kept',test->'ambiguous'),'same historical sources and overlap decision as the planner')
from vertical_vectors,lateral jsonb_array_elements(doc#>'{history,cases}') test cross join lateral private.vertical_source_history(
  jsonb_build_object('takeoff_quantity_policy',jsonb_build_object('version',2,'contributions',jsonb_build_array(doc#>'{history,block}'))),
  (test->>'incoming')::uuid,test->'native') h;
with inputs as (select doc#>'{pricing,input}' input,doc->'pricing' v from vertical_vectors),
  runs as (select private.estimate_v3_compute_items(input->'items',input->'params') actual,v->'before' expected from inputs
    union all select private.estimate_v3_compute_items(jsonb_set(input->'items','{0,quantity}',v->'quantity'),input->'params'),v->'after' from inputs)
select is(jsonb_build_array(actual#>'{totals,total_ht_cents}',actual#>'{lines,0,line_total_ht_cents}',actual#>'{lines,1,line_total_ht_cents}'),
  expected,'v3 imposed PU, fixed discount and commercial rounding include the cent on the other line') from runs;

-- A copy carries what was actually sent, even after the source poste has changed. A second copy proves local receipt mapping.
select pg_temp.write(1,pg_temp.cmd('set',911,302,1,pg_temp.part(27.3)));
select pg_temp.sign_in(1);
set local role authenticated;
create temp table copy_of_vertical as select public.duplicate_estimate_version(pg_temp.f(900),false) version_id;
create temp table copy_twice as select public.duplicate_estimate_version(version_id,false) version_id from copy_of_vertical;
reset role;
select is((select jsonb_agg(jsonb_build_array(v.source_revision,v.quantity,r.command_kind) order by v.source_revision)
  from public.takeoff_item_vertical_send_parts v join public.takeoff_item_send_receipts r on r.id=v.receipt_id
  where v.version_id in(select version_id from copy_of_vertical union all select version_id from copy_twice)),
  '[[1,25.3,"copy"],[1,25.3,"copy"]]'::jsonb,'both copies carry the sent revision with independent local receipts');

create temp table first_vertical as select t.estimate_item_id line_id,t.id target_id from public.takeoff_item_send_targets t where t.version_id=pg_temp.f(900);
select set_config('miaouffrage.estimate_v3_writer',pg_temp.f(900)::text,true);
update public.estimate_items set imposed_pu_ht_cents=123 where id=(select line_id from first_vertical);
select public.estimate_v3_complete_entry_for_writer(pg_temp.f(900),array[(select line_id from first_vertical)]);
insert into public.draft_locks(version_id,user_id,tenant_id,expires_at,session_id)
  values(pg_temp.f(900),pg_temp.f(1),pg_temp.f(10),now()+interval '5 minutes',pg_temp.f(903));

create function pg_temp.quote_op(version_ uuid,action_ text,options_ jsonb default '{}') returns jsonb language sql as $$
  select public.preview_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),version_,true,
    jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(302),'action',action_)||options_))
$$;
create function pg_temp.confirm_op(version_ uuid,action_ text,options_ jsonb,key_ integer,old_cents integer,new_cents integer)
returns jsonb language sql as $$
  select public.confirm_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),version_,true,
    p#>'{plan,choices}',pg_temp.f(key_),p->>'digest',jsonb_build_object('before',old_cents,'after',new_cents,
      'lines',jsonb_build_object(pg_temp.f(302)::text,jsonb_build_array(old_cents,new_cents))))
    from pg_temp.quote_op(version_,action_,options_) p
$$;
select is(pg_temp.quote_op(pg_temp.f(900),'set')#>>'{plan,lines,0,status}','stale','the newer 2c revision waits for a send');
select is((pg_temp.confirm_op(pg_temp.f(900),'set','{}',912,3198,3444)#>>'{lines,0,quantity_after}')::numeric,28::numeric,'27.30 replaces the 25.30 on the same priced line');
select is(pg_temp.quote_op(pg_temp.f(900),'withdraw')#>>'{plan,lines,0,action}','keep','withdrawal alone cannot delete a priced line');
select throws_ok($q$select pg_temp.confirm_op(pg_temp.f(900),'withdraw','{}',913,3444,3444)$q$,'40001','VERTICAL_SEND_STALE','keeping the priced line requires an explicit choice');
select is(pg_temp.confirm_op(pg_temp.f(900),'withdraw','{"keep":true}',913,3444,3444)#>>'{lines,0,action}','keep',
  'last protected line becomes manual');
select is((select jsonb_build_array(i.quantity,i.imposed_pu_ht_cents,i.line_total_ht_cents,i.source_metadata ? 'takeoff_item_send')
  from public.estimate_items i where i.id=(select line_id from first_vertical)),'[28,123,3444,false]'::jsonb,'manual line retains ID, price and quantity');
select ok((select t.estimate_item_id is null and t.compartment_key='vacated:'||t.id from public.takeoff_item_send_targets t
  where t.id=(select target_id from first_vertical)),'retired target no longer reserves the line');
select ok((pg_temp.quote_op(pg_temp.f(900),'set')#>>'{plan,lines,0,reason}') like '%rattachement%','subsequent send asks for reattachment');
set local role authenticated;
create temp table copy_manual as select public.duplicate_estimate_version(pg_temp.f(900),false) version_id;
reset role;
select ok((select pg_temp.quote_op(version_id,'set')#>>'{plan,lines,0,reason}' from copy_manual) like '%rattachement%','the copy remembers which manual line needs explicit reattachment');
select is(pg_temp.confirm_op(pg_temp.f(900),'set','{"reattach":true,"recompose":true}',914,3444,3444)#>>'{lines,0,estimate_item_id}',
  (select line_id::text from first_vertical),'explicit reattachment uses the same ID');
select is((select count(*) from public.estimate_items where version_id=pg_temp.f(900) and item_type='line'),1::bigint,'no second priced line');
-- A changed quote unit cannot be recomposed from metres. The price, use and real line unit must survive the explicit withdrawal.
savepoint incompatible_unit;
select set_config('miaouffrage.estimate_v3_writer',pg_temp.f(900)::text,true);
update public.estimate_items set unit_code='u' where id=(select line_id from first_vertical);
select pg_temp.sign_in(1);
set local role authenticated;
select is((select jsonb_build_array(s->'sent_quantity',s->'sent_unit',s->'quantity',s->'line_unit')
  from jsonb_array_elements(public.read_takeoff_vertical_statuses(pg_temp.f(10),pg_temp.f(20),array[pg_temp.f(302)])) s
  where s->>'version_id'=pg_temp.f(900)::text),'[27.3,"ml",28,"u"]'::jsonb,'status exposes each quantity with its own unit');
reset role;
select is(pg_temp.quote_op(pg_temp.f(900),'set')#>>'{plan,lines,0,reason}','L’unité de la ligne a changé.',
  'a changed line unit blocks a new send');
select is((select jsonb_build_array(l->'action',l->'usage',l->'line_unit') from
  (select pg_temp.quote_op(pg_temp.f(900),'withdraw')#>'{plan,lines,0}' l) q),'["keep","chiffrée ou modifiée","u"]'::jsonb,
  'the preview shows the actual line unit and the protection on withdrawal');
select is((select jsonb_build_array(l->'action',l->'usage',l->'line_unit',l->'ht_before',l->'ht_after') from
  (select pg_temp.confirm_op(pg_temp.f(900),'withdraw','{"keep":true}',958,3444,3444)#>'{lines,0}' l) q),
  '["keep","chiffrée ou modifiée","u",3444,3444]'::jsonb,'the receipt freezes the unit, use and price it kept');
rollback to savepoint incompatible_unit;
-- An unrelated saved family is harmless even when the register generation advances. A changed mark at equal quantity matters.
insert into public.takeoff_verticals(id,tenant_id,project_id,rank,nature,number,set_by,set_at)
  values(pg_temp.f(951),pg_temp.f(10),pg_temp.f(20),0,'EU','1',pg_temp.f(1),now());
insert into public.takeoff_vertical_runs(tenant_id,project_id,vertical_id,position,crosses_top_slab,typed_height_m,material,diameter)
  values(pg_temp.f(10),pg_temp.f(20),pg_temp.f(951),0,true,3.2,'PVC','Ø100');
select pg_temp.write(1,pg_temp.cmd('set',952,300,0,pg_temp.part(3.2,'ml','length',null,
  jsonb_build_array(pg_temp.lines()->0))||'{"verticals_count":1}'::jsonb));
insert into public.takeoff_verticals(id,tenant_id,project_id,rank,nature,number,set_by,set_at)
  values(pg_temp.f(953),pg_temp.f(10),pg_temp.f(20),1,'EP','1',pg_temp.f(1),now());
select ok((select private.vertical_selection_current(p,p.register_revision+1,p.stack_revision)
  from public.takeoff_item_vertical_parts p where p.item_id=pg_temp.f(300)),'unchanged EU selection survives an unrelated EP edit');
update public.takeoff_verticals set number='2' where id=pg_temp.f(951);
select ok(not (select private.vertical_selection_current(p,p.register_revision+1,p.stack_revision)
  from public.takeoff_item_vertical_parts p where p.item_id=pg_temp.f(300)),'renamed mark changes the evidence at equal quantity');
grant select on first_vertical to authenticated;
select pg_temp.sign_in(3);
set local role authenticated;
select is((select public.read_takeoff_vertical_line_sources(pg_temp.f(10),pg_temp.f(20),pg_temp.f(900),array[line_id]) from first_vertical),
  '{}'::jsonb,'a viewer outside this affaire cannot see its line proof');
reset role;
update public.tenant_memberships set role='viewer' where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(10);
select pg_temp.sign_in(1);
set local role authenticated;
select ok((select public.read_takeoff_vertical_line_sources(pg_temp.f(10),pg_temp.f(20),pg_temp.f(900),array[line_id]) ? line_id::text from first_vertical),
  'the affaire owner with read-only rights sees the sent proof without a job');
select is(public.read_takeoff_vertical_line_sources(pg_temp.f(11),pg_temp.f(21),pg_temp.f(900),array[pg_temp.f(914)]),'{}'::jsonb,'foreign line sources are invisible');
reset role;

delete from public.estimate_versions where id=(select version_id from copy_twice);
set constraints all immediate;
select is((select count(*) from public.takeoff_item_vertical_send_parts where version_id=(select version_id from copy_twice)),0::bigint,'version removal cascades to its own vertical journal');
select ok(not has_table_privilege('service_role','public.takeoff_item_vertical_send_parts','TRUNCATE')
  and not has_table_privilege('authenticated','public.takeoff_item_vertical_send_parts','TRUNCATE'),'neither reader nor server role can truncate the vertical journal');

-- A DPGF poste takes the plan send's address: its import's line, else a new line beside the list's other imports, and
-- nothing while the draft holds none of the list's DPGF (a later import would give the poste a second line).
update public.tenant_memberships set role='engineer' where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(10);
set local session_replication_role = replica;
update public.takeoff_list_revision_entries set origin=origin||jsonb_build_object('importId',pg_temp.f(961))
  where revision_id=pg_temp.f(310) and item_id=pg_temp.f(303);
set local session_replication_role = origin;
-- The fixture writes the draft as the database owner, like the first one (no member session).
select set_config('request.jwt.claim.sub','',true),set_config('request.jwt.claims','',true);
insert into public.estimate_versions (id,tenant_id,project_id,version_number,calc_engine_version,max_section_depth,
  currency,status,margin_mode,margin_multiplier,margin_bp,global_coefficient,discount_bp,discount_mode,tax_rate_bp,
  rounding_mode,rounding_step_cents,sale_coefficient_fo,sale_coefficient_mo,gross_ht_cents,discount_applied_cents,
  commercial_rounding_cents,total_ht_cents,total_tax_cents,total_ttc_cents)
values(pg_temp.f(960),pg_temp.f(10),pg_temp.f(20),7,3,3,'EUR','draft','fixed',1,0,1,0,'simple',2000,'none',1,1.3,1.2,0,0,0,0,0,0);
select pg_temp.write(1,pg_temp.cmd('set',964,303,0,pg_temp.part(10.4)));
create function pg_temp.dpgf_poste_line() returns jsonb language sql as $$
  select l from jsonb_array_elements(public.preview_takeoff_vertical_send(pg_temp.f(10),pg_temp.f(1),pg_temp.f(20),pg_temp.f(960),true,
    jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(303),'action','set')))#>'{plan,lines}') l
  where l->>'item_id'=pg_temp.f(303)::text
$$;
select is(pg_temp.dpgf_poste_line()->>'reason',
  'La liste des postes vient de la DPGF, mais ce brouillon n’en contient aucune ligne. Importez-la d’abord.',
  'a DPGF poste waits for the import in a draft holding none of the list''s DPGF, instead of asking for a filiation');
set local session_replication_role = replica;
update public.takeoff_list_revision_entries set origin_kind='dpgf',origin=jsonb_build_object('kind','dpgf','reference','1.2','importId',pg_temp.f(962))
  where revision_id=pg_temp.f(310) and item_id=pg_temp.f(301);
set local session_replication_role = origin;
select set_config('miaouffrage.estimate_v3_writer',pg_temp.f(960)::text,true);
insert into public.estimate_items (id,tenant_id,version_id,parent_id,item_type,position,title)
  values(pg_temp.f(965),pg_temp.f(10),pg_temp.f(960),null,'section',1,'Lot DPGF fictif');
insert into public.estimate_items (id,tenant_id,version_id,parent_id,item_type,position,title,quantity,unit_code,source_provider,
  source_metadata,unit_price_ht_cents,pu_ht_cents,tax_rate_bp,k_fo,h_mo,k_mo,line_total_ht_cents,line_tax_cents,line_total_ttc_cents)
  values(pg_temp.f(966),pg_temp.f(10),pg_temp.f(960),pg_temp.f(965),'line',1,'Traversées fictives',4,'u','dpgf',
    jsonb_build_object('import_id',pg_temp.f(962)),0,0,2000,1,0,1,0,0,0);
select set_config('miaouffrage.estimate_v3_writer','',true);
select is(pg_temp.dpgf_poste_line()->'reason','null'::jsonb,
  'beside the list''s other import, a DPGF poste goes to a new line as its first plan would');
select is(pg_temp.dpgf_poste_line()->'estimate_item_id','null'::jsonb,'that line is created by the send, not a line of the other import');

select is(
  (select array(select pg_get_indexdef(i.indexrelid, position, true)
    from generate_subscripts(expected.columns, 1) as keys(position) order by position)
   from pg_index i
   where i.indrelid = expected.table_name::regclass
     and i.indexrelid = to_regclass(expected.index_name)
     and i.indisvalid and i.indpred is null and i.indnkeyatts >= cardinality(expected.columns)),
  expected.columns,
  expected.index_name || ' starts with all foreign key columns in order')
from (values
  ('public.takeoff_item_vertical_send_parts', 'public.takeoff_vertical_send_target_fk_idx',
    array['target_id', 'tenant_id', 'project_id', 'version_id', 'item_id']),
  ('public.takeoff_item_vertical_send_parts', 'public.takeoff_vertical_send_receipt_fk_idx',
    array['receipt_id', 'tenant_id', 'project_id', 'version_id']),
  ('private.takeoff_vertical_retained_lines', 'private.takeoff_vertical_retained_receipt_fk_idx',
    array['receipt_id', 'tenant_id', 'project_id', 'version_id'])
) as expected(table_name, index_name, columns);
select ok(to_regclass('public.takeoff_vertical_send_by_target') is null,
  'the former single-column target index is gone');
select ok(to_regclass('public.takeoff_vertical_send_by_receipt') is null,
  'the former single-column receipt index is gone');
select * from finish();
rollback;
