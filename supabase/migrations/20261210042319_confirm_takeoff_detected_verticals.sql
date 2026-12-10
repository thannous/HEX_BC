begin;
set local lock_timeout = '2s';
lock table public.takeoff_vertical_marks in access exclusive mode nowait;
alter table public.takeoff_vertical_marks drop constraint takeoff_vertical_marks_origin_check,
  add constraint takeoff_vertical_marks_origin_check check (origin in ('hand','propagated','detected'));

-- A detected chain is a separate user gesture. Existing marks remain the estimator's witnesses.
-- Apply the lot 3 placement checks to each new mark, then measure from the resulting frame points.
create function private.confirm_detected_chain(t uuid,p uuid,bld text,frame public.takeoff_page_calages,
  s integer,r integer,expected_r integer,op jsonb) returns void language plpgsql set search_path='' as $$
declare
  v public.takeoff_verticals; m public.takeoff_vertical_marks; previous public.takeoff_vertical_marks;
  low public.takeoff_building_levels; lvl public.takeoff_building_levels; last_rank integer;
  cal public.takeoff_page_calages; part record; covered integer:=0; gaps double precision[]:='{}';
  part_extra numeric; part_offsets integer; default_note text;
  -- Same point/scale conversion as markRadiusPt in chain-passages.ts.
  same_passage_radius_pt constant double precision:=coalesce(0.50*72000/(25.4*frame.frame_denominator),6);
  tight_passage_radius_pt constant double precision:=coalesce(0.06*72000/(25.4*frame.frame_denominator),1);
  mark jsonb; run_payload jsonb; route jsonb; vnum text:=op->>'number'; nat text:=op->>'nature';
  gap double precision; extra double precision:=0; offsets integer:=0; created_marks integer:=0;
  wanted_note text; run_pos integer; px double precision; py double precision;
begin
  if jsonb_typeof(op->'marks') is distinct from 'array' or jsonb_array_length(op->'marks') not between 1 and 400
    or nat is null or nat !~ '^[A-Z][A-Z0-9]{0,7}$' then raise exception 'REPERAGE_BATCH' using errcode='22023'; end if;
  if vnum is null then
    select (coalesce(max(number::integer) filter (where number ~ '^[0-9]+$'),0)+1)::text into vnum
    from public.takeoff_verticals where (tenant_id,project_id,nature)=(t,p,nat);
    if length(vnum)>6 then
      select candidate::text into vnum from generate_series(1,401) candidate
        where not exists(select from public.takeoff_verticals x where (x.tenant_id,x.project_id,x.nature,x.number)=(t,p,nat,candidate::text))
        order by candidate limit 1;
    end if;
  end if;
  select * into v from public.takeoff_verticals where (tenant_id,project_id,nature,number)=(t,p,nat,vnum);
  perform private.reperage_expect(v.id,expected_r,op->'vertical');
  if not private.takeoff_vertical_payload_ok('[]',jsonb_build_array(jsonb_build_object('nature',nat,'number',vnum,'runs','[]'::jsonb)))
    then raise exception 'REPERAGE_VERTICAL' using errcode='22023'; end if;
  if v.id is null then
    insert into public.takeoff_verticals(tenant_id,project_id,nature,number,rank,set_by,set_at)
    select t,p,nat,vnum,coalesce(max(rank)+1,0),auth.uid(),now() from public.takeoff_verticals where (tenant_id,project_id)=(t,p)
    returning * into v;
  end if;
  for mark in select value from jsonb_array_elements(op->'marks') loop
    select * into lvl from public.takeoff_building_levels where (tenant_id,project_id,building,id)=(t,p,bld,(mark->>'level_id')::uuid);
    if lvl.id is null or (last_rank is not null and lvl.rank<>last_rank+1) then
      raise exception 'REPERAGE_LEVELS' using errcode='22023'; end if;
    if low.id is null then low:=lvl; end if;
    last_rank:=lvl.rank;
    select * into cal from public.takeoff_page_calages c where (c.tenant_id,c.project_id,c.building,c.id)=(t,p,bld,(mark->'calage'->>'id')::uuid)
      and c.status='validated' and private.reperage_linked(t,p,bld,c.source_kind,c.source_id,c.content_hash,c.page,lvl.id)
      and (c.source_kind,c.source_id,c.content_hash,c.page)=(mark->'page'->>'source_kind',(mark->'page'->>'source_id')::uuid,
        mark->'page'->>'content_hash',(mark->'page'->>'page')::integer);
    if cal.id is null then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
    perform private.reperage_expect(cal.id,cal.revision,mark->'calage');
    if cal.evidence ? 'support' and not exists(select from public.takeoff_page_calages c where (c.tenant_id,c.project_id,c.building)=(t,p,bld)
      and ((cal.evidence->'support'=jsonb_build_object('id',c.id,'revision',c.revision)
        and private.reperage_linked(t,p,bld,c.source_kind,c.source_id,c.content_hash,c.page))
        or (c.role='reference' and cal.evidence->'support'->>'id'=c.id::text))) then
      raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
    px:=(mark->'point'->>'x')::double precision; py:=(mark->'point'->>'y')::double precision;
    if (px between 0 and 1 and py between 0 and 1) is not true then raise exception 'REPERAGE_POINT' using errcode='22023'; end if;
    select * into m from public.takeoff_vertical_marks where (tenant_id,project_id,vertical_id,level_id)=(t,p,v.id,lvl.id);
    perform private.reperage_expect(m.id,m.revision,mark->'expect');
    if m.id is null then
      -- A mark placed on this spot after detection need not have changed the rubric generation.
      if exists(select from public.takeoff_vertical_marks other where
        (other.tenant_id,other.project_id,other.level_id,other.frame_id)=(t,p,lvl.id,frame.id)
        and (other.x-(cal.a*px*cal.page_width_pt-cal.b*py*cal.page_height_pt+cal.tx))^2+
          (other.y-(cal.b*px*cal.page_width_pt+cal.a*py*cal.page_height_pt+cal.ty))^2<=tight_passage_radius_pt^2)
        then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
      perform public.apply_takeoff_vertical_marks(p,jsonb_build_array(mark||jsonb_build_object('op','place','vertical_id',v.id)),s,r);
      update public.takeoff_vertical_marks set origin='detected' where (tenant_id,project_id,vertical_id,level_id)=(t,p,v.id,lvl.id) returning * into m;
      created_marks:=created_marks+1;
    elsif m.frame_id<>frame.id or
      (m.x-(cal.a*px*cal.page_width_pt-cal.b*py*cal.page_height_pt+cal.tx))^2+
      (m.y-(cal.b*px*cal.page_width_pt+cal.a*py*cal.page_height_pt+cal.ty))^2>same_passage_radius_pt^2 then
      raise exception 'REPERAGE_OCCUPIED' using errcode='22023';
    end if;
    if previous.id is not null then
      gap:=sqrt((m.x-previous.x)^2+(m.y-previous.y)^2)*25.4/72000*frame.frame_denominator;
      if gap is null or gap>3 then raise exception 'REPERAGE_DISTANCE' using errcode='22023'; end if;
      gaps:=array_append(gaps,gap);
      if gap>0.50 then extra:=extra+gap; offsets:=offsets+1; end if;
    end if;
    previous:=m;
  end loop;
  -- An elbow count or an allowance that differs from the preview requires a new click.
  if ((op->>'offset_count')::integer=offsets and abs((op->>'extra_m')::double precision-extra)<=0.000001) is not true
    then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
  if created_marks=0 then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
  if low.id=lvl.id then return; end if;
  default_note:=format('%s dévoiement%s · %s coudes',offsets,case when offsets>1 then 's' else '' end,offsets*2);
  wanted_note:=case when offsets>0 then coalesce(nullif(btrim(op->>'extra_note'),''),default_note) end;
  run_payload:=jsonb_build_object('bottom_level_id',low.id,'top_level_id',lvl.id,'crosses_top_slab',true,
    'extra_length_m',round(extra::numeric,2),'extra_note',wanted_note,'material',op->'material','diameter',op->'diameter');
  if not private.takeoff_vertical_payload_ok('[]',jsonb_build_array(jsonb_build_object('nature',nat,'number',vnum,'runs',jsonb_build_array(run_payload))))
    then raise exception 'REPERAGE_RUN' using errcode='22023'; end if;
  -- Each gap belongs to the existing run spanning this particular pair of floors.
  -- Existing routes have ordered, non-overlapping intervals (lot 2 rubric validator).
  for part in
    select x.*,greatest(lo.rank,low.rank) as first_rank,least(hi.rank,lvl.rank) as last_rank
      from public.takeoff_vertical_runs x
      join public.takeoff_building_levels lo on (lo.id,lo.tenant_id,lo.project_id,lo.building)=(x.bottom_level_id,t,p,bld)
      join public.takeoff_building_levels hi on (hi.id,hi.tenant_id,hi.project_id,hi.building)=(x.top_level_id,t,p,bld)
      where (x.tenant_id,x.project_id,x.vertical_id)=(t,p,v.id) and lo.rank<lvl.rank and hi.rank>low.rank
      order by lo.rank
  loop
    if part.first_rank<>low.rank+covered then raise exception 'REPERAGE_ROUTE' using errcode='22023'; end if;
    covered:=covered+part.last_rank-part.first_rank;
    select coalesce(sum(g),0),count(*) into part_extra,part_offsets
      from unnest(gaps[part.first_rank-low.rank+1:part.last_rank-low.rank]) g where g>0.50;
    if part_offsets>0 then
      if part.extra_length_m<>0 or part.extra_note is not null then
        raise exception 'REPERAGE_ALLOWANCE_EXISTS' using errcode='22023'; end if;
      update public.takeoff_vertical_runs set extra_length_m=round(part_extra,2),
        extra_note=case when wanted_note=default_note then format('%s dévoiement%s · %s coudes',part_offsets,
            case when part_offsets>1 then 's' else '' end,part_offsets*2) else wanted_note end
        where id=part.id;
    end if;
  end loop;
  if covered>0 and covered<>lvl.rank-low.rank then raise exception 'REPERAGE_ROUTE' using errcode='22023'; end if;
  if covered=0 then
    select coalesce(min(x.position) filter(where lo.rank>=low.rank),max(x.position)+1,0) into run_pos
      from public.takeoff_vertical_runs x left join public.takeoff_building_levels lo on (lo.id,lo.tenant_id,lo.project_id)=(x.bottom_level_id,t,p)
      where (x.tenant_id,x.project_id,x.vertical_id)=(t,p,v.id);
    update public.takeoff_vertical_runs set position=position+1 where vertical_id=v.id and position>=run_pos;
    insert into public.takeoff_vertical_runs(tenant_id,project_id,vertical_id,position,bottom_level_id,bottom_level_label,
      top_level_id,top_level_label,extra_length_m,extra_note,material,diameter)
      values(t,p,v.id,run_pos,low.id,low.level,lvl.id,lvl.level,round(extra::numeric,2),wanted_note,op->>'material',op->>'diameter');
    select jsonb_agg(jsonb_build_object('bottom_level_id',bottom_level_id,'top_level_id',top_level_id) order by position) into route
      from public.takeoff_vertical_runs where (tenant_id,project_id,vertical_id)=(t,p,v.id);
    if jsonb_array_length(route)>12 or not private.takeoff_vertical_route_ok(t,p,route) then
      raise exception 'REPERAGE_ROUTE' using errcode='22023'; end if;
  end if;
  update public.takeoff_verticals set set_by=auth.uid(),set_at=now(),updated_at=now() where id=v.id;
end $$;
revoke all on function private.confirm_detected_chain from public,anon,authenticated,service_role;

create function public.confirm_takeoff_detected_verticals(p_project_id uuid,p_ops jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  t uuid:=public.current_tenant_id(); p uuid:=p_project_id; bld text:=p_ops->>'building';
  expected integer:=(p_ops->>'register_revision')::integer; r integer; s integer; op jsonb;
  frame public.takeoff_page_calages; created boolean:=false;
begin
  perform private.reperage_right(t,p);
  if jsonb_typeof(p_ops->'verticals') is distinct from 'array' or jsonb_array_length(p_ops->'verticals') not between 1 and 400
    or exists(select from jsonb_array_elements(p_ops->'verticals') v where v->>'number' is not null
      group by v->>'nature',v->>'number' having count(*)>1)
    then raise exception 'REPERAGE_BATCH' using errcode='22023'; end if;
  perform from public.estimate_projects where (tenant_id,id)=(t,p) for key share;
  perform private.reperage_right(t,p);
  select revision into s from public.takeoff_level_stacks where (tenant_id,project_id)=(t,p) for share;
  perform private.reperage_right(t,p);
  if s is null or s is distinct from (p_ops->>'stack_revision')::integer then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
  select revision into r from public.takeoff_vertical_registers where (tenant_id,project_id)=(t,p) for update;
  perform private.reperage_right(t,p);
  if coalesce(r,0) is distinct from expected then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
  if r is null then
    insert into public.takeoff_vertical_registers(tenant_id,project_id,revision,created_by,updated_by)
      values(t,p,1,auth.uid(),auth.uid()) on conflict do nothing returning revision into r;
    perform private.reperage_right(t,p);
    if r is null then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
    created:=true;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-reperage:'||p,0));
  perform private.reperage_right(t,p);
  select * into frame from public.takeoff_page_calages where (tenant_id,project_id,building,role)=(t,p,bld,'reference');
  if frame.id is null then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
  perform private.reperage_expect(frame.id,frame.revision,p_ops->'frame');
  -- Reserve the names the estimator read before allocating the next numbers of unnamed passages.
  for op in select value from jsonb_array_elements(p_ops->'verticals') with ordinality
    order by (value->>'number' is null),ordinality loop
    begin
      perform private.confirm_detected_chain(t,p,bld,frame,s,r,expected,op);
    exception when invalid_parameter_value then
      raise exception using errcode=sqlstate,message=sqlerrm,detail=concat_ws('.',op->>'nature',op->>'number');
    end;
  end loop;
  if (select count(*) from public.takeoff_verticals where (tenant_id,project_id)=(t,p))>400
    or (select count(*) from public.takeoff_vertical_runs where (tenant_id,project_id)=(t,p))>1200 then
    raise exception 'REPERAGE_BATCH' using errcode='22023'; end if;
  if not created then
    update public.takeoff_vertical_registers set revision=r+1,updated_by=auth.uid(),updated_at=now() where (tenant_id,project_id)=(t,p);
  end if;
end $$;
revoke all on function public.confirm_takeoff_detected_verticals from public,anon,service_role;
grant execute on function public.confirm_takeoff_detected_verticals to authenticated;
commit;
