-- A spans pages 2 and 7. B has one verified count on page 2.
create function pg_temp.held_page_plan(t uuid,p uuid,v uuid,leave_page boolean) returns jsonb language plpgsql as $$
declare parts_ jsonb; body_ jsonb;
begin
   -- Add the measured observation on page 7 of poste 310. Its other measure and poste 311 are on page 2.
   set local session_replication_role=replica;
   insert into public.takeoff_items select (jsonb_populate_record(null::public.takeoff_items,to_jsonb(i)||jsonb_build_object(
     'id',pg_temp.f(7150),'source_page',7,'quantity',3))).* from public.takeoff_items i where i.id=pg_temp.f(821);
   insert into public.takeoff_item_answer_observations select (jsonb_populate_record(null::public.takeoff_item_answer_observations,to_jsonb(o)||jsonb_build_object(
     'id',pg_temp.f(7151),'takeoff_item_id',pg_temp.f(7150),'ordinal',2,'page',7,'quantity',3))).* from public.takeoff_item_answer_observations o where o.takeoff_item_id=pg_temp.f(821);
   set local session_replication_role=origin;
   perform set_config('mergeone.takeoff_item_send',pg_temp.f(7081)::text,true);
   -- A prior plan occupying page 7, on its own independent line.
   insert into public.estimate_items select (jsonb_populate_record(null::public.estimate_items,to_jsonb(i)||jsonb_build_object(
     'id',pg_temp.f(7100),'position',2,'quantity',1,'title','Autre ligne'))).* from public.estimate_items i where id=pg_temp.f(7080);
   insert into public.takeoff_item_send_targets(id,tenant_id,project_id,version_id,item_id,breakdown,compartment_key,
       line_kind,unit_code,created_by_receipt_id,estimate_item_id)
     values(pg_temp.f(7101),t,p,v,pg_temp.f(310),'by_level','level:[null,"2"]','new_line','u',pg_temp.f(7081),pg_temp.f(7100));
   insert into public.takeoff_item_send_parts(id,tenant_id,project_id,version_id,target_id,receipt_id,job_id,item_id,plan_logical_id,kind,answer_id,answer_revision,
      decision_revision,observation_ids,takeoff_item_ids,quantity,unit,unit_code,pages)
     values(pg_temp.f(7102),t,p,v,pg_temp.f(7101),pg_temp.f(7081),pg_temp.f(7110),pg_temp.f(310),pg_temp.f(7111),
      'measured',pg_temp.f(7112),repeat('c',64),1,array[pg_temp.f(7113)],array[pg_temp.f(7114)],1,'u','u',array[7]);
   insert into public.takeoff_item_send_pages(tenant_id,project_id,version_id,receipt_id,job_id,document,page,item_ids,part_ids)
     values(t,p,v,pg_temp.f(7081),pg_temp.f(7110),pg_temp.document(21),7,array[pg_temp.f(310)],array[pg_temp.f(7102)]);
   perform set_config('mergeone.takeoff_item_send','',true);
   select jsonb_agg(z) into parts_ from private.takeoff_item_send_resolved_parts(t,p,pg_temp.job(21),array[2,7]) z;
   body_:=pg_temp.plan(21,v,311,1)||jsonb_build_object('version',2,'sent_verticals','[]'::jsonb,
     'left_out',jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(310),'reason','vertical_reattach')),
     'parts_not_sent',(select jsonb_agg(jsonb_build_object('item_id',z->'item_id','kind',z->'kind','observation_ids',jsonb_build_array(z->'observation_id'),
       'quantity',z->'quantity','unit',z->'unit','pages',z->'pages','reason',case when z->'pages'='[7]' then 'left_out' else 'vertical_reattach' end))
       from jsonb_array_elements(parts_) z where z->>'item_id'=pg_temp.f(310)::text));
   body_:=jsonb_set(jsonb_set(body_,'{targets,0,line,title}','"Poste 1 (fictif)"'),'{targets,0,contributions}',(select jsonb_agg(jsonb_build_object('answer_id',z->'answer_id','answer_revision',z->'answer_revision','kind',z->'kind',
     'observation_ids','[]'::jsonb,'quantity',z->'quantity','unit',z->'unit','pages',z->'pages','marks_revision',z->'marks_revision',
     'identity',jsonb_build_object('unit','u','basis',null,'network',null,'material',null,'diameter',null)))
     from jsonb_array_elements(parts_) z where z->>'item_id'=pg_temp.f(311)::text));
   if leave_page then
      body_:=jsonb_set(body_,'{dependencies,resolutions}','[{"key":"page:7","choice":{"kind":"leave_out"}}]');
   end if;
   body_:=jsonb_set(body_,'{dependencies,lines}',(select jsonb_build_array(jsonb_build_object('estimate_item_id',id,'updated_at',updated_at,'quantity',quantity,'dpgf',null)) from public.estimate_items where id=pg_temp.f(7100)));
   return body_;
end;
$$;
create function pg_temp.vertical_mixed(reason_ text, fact_ boolean, leave_page boolean default null) returns jsonb language plpgsql as $$
declare
 a uuid := (select id from public.takeoff_item_answers where item_id=pg_temp.f(311));
 t uuid:=pg_temp.tenant(); p uuid:= pg_temp.f(21); actor_ uuid:=pg_temp.f(1);
 scope_ jsonb:=jsonb_build_object('scope', jsonb_build_object('kind','plan','plan_logical_id',pg_temp.plan_file(21)));
 detail_ text; choice jsonb; r jsonb; result_ jsonb; body_ jsonb; v uuid:=pg_temp.f(721);
begin
 begin
 perform set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',actor_)::text,true);
 perform set_config('request.jwt.claim.sub',actor_::text,true);
 perform public.edit_takeoff_count_marks(t,p,pg_temp.f(7012),jsonb_build_object(a,0),jsonb_build_array(
   jsonb_build_object('op','add','answer_id',a,'key',pg_temp.f(7013),'page',2,'x',0.7,'y',0.8,
   'geometry','{"version":1,"view_box":[0,0,100,100],"rotation":0,"user_unit":1,"width":100,"height":100}'::jsonb),
   jsonb_build_object('op','verify','answer_id',a,'pages','[2,7]'::jsonb)));
 choice:=pg_temp.cmd('accept_measured',7014,array[311],scope_||jsonb_build_object('quantity_choice',
    jsonb_build_object('source','verified_count','alternative_quantity',null::integer,'verified_quantity',1)));
 choice:=jsonb_set(jsonb_set(choice,'{targets,0,entry_revision}','0'::jsonb),'{targets,0,answers,0,entry_revision}','0');
 r:=public.review_takeoff_items(t,p,choice);
 if (r ->> 'outcome') is distinct from 'applied' then raise exception 'setup count %',r; end if;
   r:=public.review_takeoff_items(t,p,pg_temp.choose_quantity(7016,'measured'));
   if (r ->> 'outcome') is distinct from 'applied' then raise exception 'setup measure %',r; end if;
   perform public.persist_estimate_creation_atomic(t,actor_,p,null,pg_temp.payload(721),'[]'::jsonb,null);
   insert into public.draft_locks(version_id,user_id,tenant_id,expires_at,session_id)
     values(v,actor_,t,now()+interval '5 minutes',gen_random_uuid());
   perform set_config('miaouffrage.estimate_v3_writer',v::text,true);
   insert into public.estimate_items(id,version_id,tenant_id,item_type,title,position)
     values(pg_temp.f(7082),v,t,'section','Autre rubrique',1);
   insert into public.estimate_items (id,version_id,tenant_id,parent_id,item_type,title,position,quantity,unit_code,pricing_status,
     unit_price_ht_cents,tax_rate_bp,k_fo,h_mo,h_mo_majoration,k_mo,pu_ht_cents,line_total_ht_cents,line_tax_cents,line_total_ttc_cents)
     values(pg_temp.f(7080),v,t,pg_temp.f(7082),'line','Conservée comme saisie',1,38,'u','priced',
       0,2000,1,0,1,1,0,0,0,0);
   if fact_ then
     perform set_config('mergeone.takeoff_item_send',pg_temp.f(7081)::text,true);
     insert into public.takeoff_item_send_receipts(id,tenant_id,project_id,version_id,request_id,command_kind,format_version,
       actor_id,plan_sha256,version_created,write_plan,result)
       values(pg_temp.f(7081),t,p,v,gen_random_uuid(),'verticals',2,actor_,repeat('a',64),false,'{}','{}');
     if reason_='vertical_reattach' then
       insert into private.takeoff_vertical_retained_lines(tenant_id,project_id,version_id,item_id,line_id,receipt_id)
         values(t,p,v,pg_temp.f(case when leave_page is null then 311 else 310 end),pg_temp.f(7080),pg_temp.f(7081));
     else
       insert into public.takeoff_item_send_targets(id,tenant_id,project_id,version_id,item_id,breakdown,compartment_key,
         line_kind,unit_code,created_by_receipt_id,estimate_item_id)
         values(pg_temp.f(7083),t,p,v,pg_temp.f(311),'dpgf','dpgf','dpgf_line','u',pg_temp.f(7081),pg_temp.f(7080));
       insert into public.takeoff_item_vertical_send_parts(tenant_id,project_id,version_id,item_id,target_id,receipt_id,
         source_part_id,source_revision,measure,quantity,unit,unit_code,selection)
         values(t,p,v,pg_temp.f(311),pg_temp.f(7083),pg_temp.f(7081),pg_temp.f(7084),1,
           case when reason_='vertical_target_unavailable' then 'length' else 'slabs' end,38,
           case when reason_='vertical_target_unavailable' then 'm' else 'u' end,
           case when reason_='vertical_target_unavailable' then 'ml' else 'u' end,'{}');
       if reason_='vertical_history_ambiguous' then
         update public.estimate_items set source_provider='dpgf',source_metadata=jsonb_build_object('takeoff_quantity_policy',
           jsonb_build_object('version',2,'contributions',jsonb_build_array(jsonb_build_object('job_id',pg_temp.job(20),
             'quantity',2,'item_ids',jsonb_build_array(pg_temp.f(7085),pg_temp.f(7086)))))) where id=pg_temp.f(7080);
         insert into private.takeoff_copied_plan_coverage(target_id,sources)
           values(pg_temp.f(7083),jsonb_build_array(jsonb_build_object('job_id',pg_temp.job(20),'ids',jsonb_build_array(pg_temp.f(7085)))));
       end if;
     end if;
     perform set_config('mergeone.takeoff_item_send','',true);
   end if;
   if leave_page is not null then
     body_:=pg_temp.held_page_plan(t,p,v,leave_page);
   else
     body_:=pg_temp.plan(21,v,310,2)||jsonb_build_object('version',2,'sent_verticals',private.vertical_plan_facts(t,v,
         jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(311)))),
       'left_out',jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(311),'reason',reason_)),
       'parts_not_sent',jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(311),'kind','verified_count','marks_revision',1,
         'observation_ids','[]'::jsonb,'quantity',1,'unit','u','pages','[2]'::jsonb,'reason',reason_)));
   end if;
   perform set_config('request.jwt.claims','{"role":"service_role"}',true);
   perform set_config('request.jwt.claim.sub','',true);
   begin
     perform set_config('role','service_role',true);
     r:=public.send_takeoff_item_plan(t,actor_,false,jsonb_build_object('request_id',pg_temp.f(7018),'plan',body_));
     perform set_config('role','none',true);
     result_:=jsonb_build_array(r->'lines_written',(select quantity from public.estimate_items where id=pg_temp.f(7080)),
       (select quantity from public.takeoff_item_send_parts where version_id=v and item_id=pg_temp.f(case when leave_page is null then 310 else 311 end) and state='live'));
     if leave_page is not null then
       result_:=result_||jsonb_build_array((select quantity from public.estimate_items where id=pg_temp.f(7100)),
         (select array_agg(id) from public.takeoff_item_send_parts where version_id=v and item_id=pg_temp.f(310) and state='live'));
     end if;
   exception when sqlstate '40001' then
     get stacked diagnostics detail_=pg_exception_detail;
     result_:=case when leave_page is null then to_jsonb(sqlerrm) else jsonb_build_array(sqlerrm,detail_::jsonb->'reason') end;
   end;
   raise sqlstate 'Z1000';
 exception when sqlstate 'Z1000' then null;
 end;
 return result_;
end;
$$;
select is(pg_temp.vertical_mixed(reason_,true),'[1,38,2]'::jsonb,
 format('mixed confirmation leaves A at 38 and writes B at 2 on proven %s',reason_))
from unnest(array['vertical_reattach','vertical_target_unavailable','vertical_history_ambiguous']) reason_;
select is(pg_temp.vertical_mixed(reason_,false),to_jsonb('TAKEOFF_ITEM_SEND_PREVIEW_STALE'::text),
 format('the locked writer rejects an unsupported omission of A: %s',reason_))
from unnest(array['vertical_reattach','vertical_target_unavailable','vertical_history_ambiguous']) reason_;
select is(pg_temp.vertical_mixed('vertical_reattach',true,true),jsonb_build_array(1,38,1,1,array[pg_temp.f(7102)]),
  'B is written once, the retained A line and its earlier page 7 line keep their quantities');
select is(pg_temp.vertical_mixed('vertical_reattach',true,false),'["TAKEOFF_ITEM_SEND_PREVIEW_STALE","item_changed"]'::jsonb,
  'a page omission without the matching decision still rejects the mixed send');
