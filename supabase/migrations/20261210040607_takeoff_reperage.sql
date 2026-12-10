-- Calage des pages et repères des liaisons verticales. Les anciens écrivains conservent leurs signatures.
begin;
set local lock_timeout = '5s';
lock table public.estimate_projects, public.takeoff_building_levels, public.takeoff_verticals in share row exclusive mode nowait;

create table public.takeoff_page_calages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null, project_id uuid not null, building text not null,
  source_kind text not null check (source_kind in ('intake_document','plan_file')), source_id uuid not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'), page integer not null check (page > 0),
  page_width_pt numeric(12,3) not null check (page_width_pt between 0.001 and 10000000),
  page_height_pt numeric(12,3) not null check (page_height_pt between 0.001 and 10000000),
  a double precision not null, b double precision not null,
  tx double precision not null check (abs(tx) <= 1e10), ty double precision not null check (abs(ty) <= 1e10),
  role text not null check (role in ('reference','aligned')),
  method text not null check (method in ('reference','two_marks','registration')),
  status text not null check (status in ('presumed','validated')),
  evidence jsonb not null check (jsonb_typeof(evidence)='object' and octet_length(evidence::text)<=16384),
  frame_denominator double precision check (frame_denominator between 0.001 and 1000000),
  denominator_source jsonb, revision integer not null default 1,
  set_by uuid not null, set_at timestamptz not null default now(), validated_by uuid, validated_at timestamptz,
  foreign key (project_id,tenant_id) references public.estimate_projects(id,tenant_id) on delete cascade,
  unique (id,tenant_id,project_id), unique (tenant_id,project_id,building,source_kind,source_id,content_hash,page),
  check (a*a+b*b between 0.0025 and 400),
  check ((role='reference')=(method='reference') and (role<>'reference' or
    (a=1 and b=0 and tx=0 and ty=0 and status='validated'))),
  check ((status='validated')=(validated_by is not null) and (status='validated')=(validated_at is not null)),
  check ((frame_denominator is null)=(denominator_source is null) and (role='reference' or frame_denominator is null))
);
create unique index takeoff_page_calages_reference_idx on public.takeoff_page_calages(tenant_id,project_id,building) where role='reference';

create table public.takeoff_vertical_marks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null, project_id uuid not null, level_id uuid not null, vertical_id uuid not null, frame_id uuid not null,
  x double precision not null check (abs(x)<=2e10), y double precision not null check (abs(y)<=2e10),
  placed_on jsonb not null, origin text not null check (origin in ('hand','propagated')),
  revision integer not null default 1, set_by uuid not null, set_at timestamptz not null default now(),
  unique (tenant_id,project_id,vertical_id,level_id),
  foreign key (project_id,tenant_id) references public.estimate_projects(id,tenant_id) on delete cascade,
  foreign key (level_id,tenant_id,project_id) references public.takeoff_building_levels(id,tenant_id,project_id) on delete cascade,
  foreign key (vertical_id,tenant_id,project_id) references public.takeoff_verticals(id,tenant_id,project_id) on delete cascade,
  foreign key (frame_id,tenant_id,project_id) references public.takeoff_page_calages(id,tenant_id,project_id) on delete cascade
);
create index takeoff_vertical_marks_level_idx on public.takeoff_vertical_marks(level_id,tenant_id,project_id);
create index takeoff_vertical_marks_frame_idx on public.takeoff_vertical_marks(frame_id,tenant_id,project_id);

alter table public.takeoff_page_calages enable row level security;
alter table public.takeoff_vertical_marks enable row level security;
revoke all on public.takeoff_page_calages, public.takeoff_vertical_marks from public,anon,authenticated,service_role;
grant select on public.takeoff_page_calages, public.takeoff_vertical_marks to authenticated;
grant select,insert,update,delete on public.takeoff_page_calages, public.takeoff_vertical_marks to service_role;
create trigger takeoff_page_calages_writer before insert or update or delete on public.takeoff_page_calages
  for each row execute function private.refuse_takeoff_vertical_direct_write();
create trigger takeoff_vertical_marks_writer before insert or update or delete on public.takeoff_vertical_marks
  for each row execute function private.refuse_takeoff_vertical_direct_write();

create function private.reperage_linked(t uuid,p uuid,bld text,kind text,src uuid,h text,pg integer,lvl uuid default null)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists (select from public.takeoff_level_plans f join public.takeoff_building_levels l
    on (l.id,l.tenant_id,l.project_id)=(f.level_id,f.tenant_id,f.project_id)
    where (f.tenant_id,f.project_id,l.building,f.source_kind,f.source_id,f.content_hash,f.page)=(t,p,bld,kind,src,h,pg)
      and (lvl is null or f.level_id=lvl))
$$;
revoke all on function private.reperage_linked from public,anon,service_role;
grant execute on function private.reperage_linked to authenticated;
create policy takeoff_calages_read on public.takeoff_page_calages for select to authenticated using (
  private.can_access_takeoff_scope(tenant_id,project_id,null,false) and (role='reference' or
    private.reperage_linked(tenant_id,project_id,building,source_kind,source_id,content_hash,page)));
create policy takeoff_marks_read on public.takeoff_vertical_marks for select to authenticated using (
  private.can_access_takeoff_scope(tenant_id,project_id,null,false));

-- Include hidden non-reference orphans in the reset count and digest without exposing their page identities.
create function private.reperage_reset_state(t uuid,p uuid,bld text) returns jsonb
language sql stable security definer set search_path='' as $$
  with c as (select id,revision from public.takeoff_page_calages where tenant_id=t and project_id=p and building=bld),
  m as (select id,revision from public.takeoff_vertical_marks where tenant_id=t and project_id=p and frame_id in (select id from c)),
  rows as (select 'c' as kind,* from c union all select 'm',* from m)
  select jsonb_build_object('calages',(select count(*) from c),'marks',(select count(*) from m),
    'fingerprint',encode(sha256(convert_to(coalesce(string_agg(kind||id||':'||revision,',' order by kind,id),''),'UTF8')),'hex'))
    from rows having private.can_access_takeoff_scope(t,p,null,false)
$$;
revoke all on function private.reperage_reset_state from public,anon,service_role;
grant execute on function private.reperage_reset_state to authenticated;

-- One shared definition of the union of complete runs. An incomplete, descending or overlapping route propagates nothing.
create function private.reperage_route(t uuid,p uuid,v uuid) returns jsonb language sql stable security invoker set search_path='' as $$
  with runs as (
    select lo.building as lb,hi.building as hb,lo.rank as bottom,hi.rank as top,
      lag(hi.rank) over (order by r.position) as previous_top
    from public.takeoff_vertical_runs r
    left join public.takeoff_building_levels lo on (lo.id,lo.tenant_id,lo.project_id)=(r.bottom_level_id,t,p)
    left join public.takeoff_building_levels hi on (hi.id,hi.tenant_id,hi.project_id)=(r.top_level_id,t,p)
    where (r.tenant_id,r.project_id,r.vertical_id)=(t,p,v)
  ), buildings as (select lb as building from runs union select hb from runs)
  select jsonb_build_object('buildings',coalesce((select jsonb_agg(building order by building) from buildings where building is not null),'[]'),
    'intervals',case when (select count(building) from buildings)=1 and bool_and(bottom is not null and top is not null
      and bottom<top and (previous_top is null or previous_top<=bottom))
      then jsonb_agg(jsonb_build_array(bottom,top) order by bottom) else '[]'::jsonb end) from runs
$$;
revoke all on function private.reperage_route from public,anon,service_role;
grant execute on function private.reperage_route to authenticated;

-- Resolve only copies recorded for this linked source. The existing resolver still checks the current indice.
create function private.reperage_file(t uuid,p uuid,kind text,src uuid) returns uuid
language sql stable security invoker set search_path='' as $$
  select h.plan_file_id from public.takeoff_plan_location_sources h
  cross join lateral public.read_takeoff_plan_location_source(p,h.plan_file_id) r
  where (h.tenant_id,h.project_id,h.source_kind,h.source_id)=(t,p,kind,src)
    and (r.source_kind,r.source_id,r.current_copy)=(kind,src,true)
  order by h.plan_file_id limit 1
$$;
revoke all on function private.reperage_file from public,anon,service_role;
grant execute on function private.reperage_file to authenticated;

-- The viewer and the proposal need only the exact pages, their calages and the stack generation.
create function public.read_takeoff_reperage_sheets(p_project_id uuid,p_building text,p_pages jsonb) returns jsonb
language sql stable security invoker set search_path='' begin atomic
  with scope as (select public.current_tenant_id() as t,p_project_id as p),
  requested as (select distinct r.* from jsonb_to_recordset(p_pages) r(source_kind text,source_id uuid,content_hash text,page integer)),
  linked as (select r.* from requested r,scope where private.reperage_linked(t,p,p_building,r.source_kind,r.source_id,r.content_hash,r.page))
  select jsonb_build_object('can_write',private.can_access_takeoff_scope(t,p,null,true),
    'stack_revision',coalesce((select revision from public.takeoff_level_stacks where (tenant_id,project_id)=(t,p)),0),
    'sheets',coalesce((select jsonb_agg(to_jsonb(l)||jsonb_build_object('file_id',private.reperage_file(t,p,l.source_kind,l.source_id),'calage',to_jsonb(c)))
      from linked l left join public.takeoff_page_calages c on (c.tenant_id,c.project_id,c.building,c.source_kind,c.source_id,c.content_hash,c.page)
      =(t,p,p_building,l.source_kind,l.source_id,l.content_hash,l.page)),'[]'))
  from scope where private.can_access_takeoff_scope(t,p,null,false) and jsonb_array_length(p_pages) between 1 and 2;
end;
revoke all on function public.read_takeoff_reperage_sheets from public,anon,service_role;
grant execute on function public.read_takeoff_reperage_sheets to authenticated;

-- Bind private helper names at definition time, as in an RLS expression. Members have EXECUTE on the
-- individual predicates and no USAGE on the private schema. Table reads still run with the member's RLS.
create function public.read_takeoff_reperage(p_project_id uuid) returns jsonb language sql stable security invoker set search_path='' begin atomic
  with scope as (select public.current_tenant_id() as t,p_project_id as p),
  files as materialized (
    select f.*,private.reperage_file(t,p,f.source_kind,f.source_id) as file_id from scope
    cross join lateral (select distinct lp.source_kind,lp.source_id from public.takeoff_level_plans lp
      where (lp.tenant_id,lp.project_id)=(t,p)) f
  ), routes as materialized (
    select v.*,private.reperage_route(t,p,v.id) as route from public.takeoff_verticals v,scope where (v.tenant_id,v.project_id)=(t,p)
  ), levels as (select l.* from public.takeoff_building_levels l,scope where (l.tenant_id,l.project_id)=(t,p)),
  calages as (select c.*,private.reperage_linked(t,p,c.building,c.source_kind,c.source_id,c.content_hash,c.page) as linked
    from public.takeoff_page_calages c,scope where (c.tenant_id,c.project_id)=(t,p)),
  buildings as (select building from levels union select building from calages)
  select jsonb_build_object('can_write',private.can_access_takeoff_scope(t,p,null,true),
    'stack_revision',coalesce((select revision from public.takeoff_level_stacks where (tenant_id,project_id)=(t,p)),0),
    'register_revision',coalesce((select revision from public.takeoff_vertical_registers where (tenant_id,project_id)=(t,p)),0),
    'levels',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'building',l.building,'level',l.level,'rank',l.rank,
      'plans',coalesce((select jsonb_agg(jsonb_build_object('source_kind',f.source_kind,'source_id',f.source_id,'content_hash',f.content_hash,
        'page',f.page,'document_name',f.document_name,'zone',f.zone,'file_id',files.file_id) order by f.document_name,f.page,f.id)
        from public.takeoff_level_plans f left join files using(source_kind,source_id)
        where (f.tenant_id,f.project_id,f.level_id)=(t,p,l.id)),'[]')) order by l.building,l.rank) from levels l),'[]'),
    'calages',coalesce((select jsonb_agg(to_jsonb(c)||jsonb_build_object('review',c.evidence ? 'support' and not exists
      (select from calages s where (s.linked and c.evidence->'support'=jsonb_build_object('id',s.id,'revision',s.revision))
        -- The reference's matrix is immutable. Discovering its scale does not move a validated sheet.
        or (c.status='validated' and s.role='reference' and c.evidence->'support'->>'id'=s.id::text))))
      from calages c where c.linked or c.role='reference'),'[]'),
    'marks',coalesce((select jsonb_agg(to_jsonb(m)||jsonb_build_object('replace',c.building<>l.building or
      exists (select from jsonb_array_elements_text(v.route->'buildings') as rb(name) where rb.name<>l.building),
      'review',not exists (select from calages s where s.linked and (m.placed_on->'calage'=jsonb_build_object('id',s.id,'revision',s.revision)
        or (s.role='reference' and m.placed_on->'calage'->>'id'=s.id::text)))))
      from public.takeoff_vertical_marks m join levels l on l.id=m.level_id join calages c on c.id=m.frame_id join routes v on v.id=m.vertical_id
      where (m.tenant_id,m.project_id)=(t,p)),'[]'),
    'verticals',coalesce((select jsonb_agg(jsonb_build_object('id',v.id,'name',v.nature||'.'||v.number,'shaft',s.number)
      ||v.route order by s.number nulls last,v.rank)
      from routes v left join public.takeoff_vertical_shafts s on (s.id,s.tenant_id,s.project_id)=(v.shaft_id,v.tenant_id,v.project_id)
      where (v.tenant_id,v.project_id)=(t,p)),'[]'),
    'resets',coalesce((select jsonb_object_agg(building,private.reperage_reset_state(t,p,building)) from buildings),'{}'))
  from scope where private.can_access_takeoff_scope(t,p,null,false);
end;
revoke all on function public.read_takeoff_reperage from public,anon,service_role;
grant execute on function public.read_takeoff_reperage to authenticated;

create function private.reperage_right(t uuid,p uuid) returns void language plpgsql set search_path='' as $$
begin
  if private.can_access_takeoff_scope(t,p,null,true) is not true then
    raise exception 'REPERAGE_FORBIDDEN' using errcode='42501';
  end if;
end $$;
create function private.reperage_lock(t uuid,p uuid,stack_expected integer,register_expected integer,needs_register boolean)
returns void language plpgsql set search_path='' as $$
declare s integer; r integer;
begin
  perform private.reperage_right(t,p);
  perform from public.estimate_projects where (tenant_id,id)=(t,p) for key share;
  perform private.reperage_right(t,p);
  select revision into s from public.takeoff_level_stacks where (tenant_id,project_id)=(t,p) for share;
  perform private.reperage_right(t,p);
  if s is null then raise exception 'REPERAGE_STACK_MISSING' using errcode='P0002'; end if;
  if needs_register then
    select revision into r from public.takeoff_vertical_registers where (tenant_id,project_id)=(t,p) for share;
    perform private.reperage_right(t,p);
    if r is null and register_expected is distinct from 0 then raise exception 'REPERAGE_REGISTER_MISSING' using errcode='P0002'; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-reperage:'||p,0));
  perform private.reperage_right(t,p);
  if s is distinct from stack_expected or (needs_register and coalesce(r,0) is distinct from register_expected) then
    raise exception 'REPERAGE_CONFLICT' using errcode='40001';
  end if;
end $$;
create function private.reperage_expect(actual_id uuid,actual_revision integer,expected jsonb) returns void language plpgsql set search_path='' as $$
begin
  if expected is distinct from (case when actual_id is null then 'null'::jsonb else jsonb_build_object('id',actual_id,'revision',actual_revision) end) then
    raise exception 'REPERAGE_CONFLICT' using errcode='40001';
  end if;
end $$;
create function private.reperage_clean(t uuid,p uuid,bld text) returns void language sql set search_path='' as $$
  delete from public.takeoff_page_calages c where (c.tenant_id,c.project_id,c.building)=(t,p,bld) and c.role<>'reference'
    and not private.reperage_linked(t,p,bld,c.source_kind,c.source_id,c.content_hash,c.page)
$$;
revoke all on function private.reperage_right,private.reperage_lock,private.reperage_expect,private.reperage_clean from public,anon,authenticated,service_role;

-- The three landmarks on each page are normalized. Convert each with that sheet's visible size.
create function private.reperage_triangle(points jsonb,w double precision,h double precision) returns double precision[]
language plpgsql immutable set search_path='' as $$
declare pts double precision[]:='{}'; pt jsonb; x double precision; y double precision; span double precision; cross_area double precision;
begin
  if jsonb_array_length(points) is distinct from 3 then raise exception 'REPERAGE_POINTS' using errcode='22023'; end if;
  for pt in select value from jsonb_array_elements(points) loop
    x:=(pt->>'x')::double precision; y:=(pt->>'y')::double precision;
    if (x between 0 and 1 and y between 0 and 1) is not true then raise exception 'REPERAGE_POINTS' using errcode='22023'; end if;
    pts:=pts||array[x*w,y*h];
  end loop;
  span:=sqrt((pts[3]-pts[1])^2+(pts[4]-pts[2])^2);
  cross_area:=(pts[3]-pts[1])*(pts[6]-pts[2])-(pts[4]-pts[2])*(pts[5]-pts[1]);
  if span<4 or abs(cross_area)<4*span then raise exception 'REPERAGE_POINTS' using errcode='22023'; end if;
  return pts||cross_area;
end $$;
revoke all on function private.reperage_triangle from public,anon,authenticated,service_role;

create function private.reperage_calage(t uuid,p uuid,bld text,op jsonb,attested boolean) returns void language plpgsql set search_path='' as $$
declare
  cmd text:=op->>'op'; pg jsonb:=op->'page'; actor uuid:=auth.uid();
  cur public.takeoff_page_calages; ref public.takeoff_page_calages; support public.takeoff_page_calages;
  w numeric:=round((op->>'width')::numeric,3); h numeric:=round((op->>'height')::numeric,3);
  u double precision[]; v double precision[]; ux double precision; uy double precision; vx double precision; vy double precision;
  ra double precision; rb double precision; rx double precision; ry double precision; gap double precision;
  a1 double precision:=1; b1 double precision:=0; x1 double precision:=0; y1 double precision:=0;
  method1 text; status1 text:='validated'; evidence1 jsonb:='{}'; metric double precision; metric_source jsonb;
begin
  select * into ref from public.takeoff_page_calages c where (c.tenant_id,c.project_id,c.building,c.role)=(t,p,bld,'reference');
  if cmd='reset' then
    if op->>'fingerprint' is distinct from (private.reperage_reset_state(t,p,bld)->>'fingerprint') then
      raise exception 'REPERAGE_CONFLICT' using errcode='40001';
    end if;
    delete from public.takeoff_page_calages c where (c.tenant_id,c.project_id,c.building)=(t,p,bld);
    return;
  end if;
  if private.reperage_linked(t,p,bld,pg->>'source_kind',(pg->>'source_id')::uuid,pg->>'content_hash',(pg->>'page')::integer) is not true then
    raise exception 'REPERAGE_PAGE' using errcode='22023';
  end if;
  select * into cur from public.takeoff_page_calages c where (c.tenant_id,c.project_id,c.building,c.source_kind,c.source_id,c.content_hash,c.page)
    =(t,p,bld,pg->>'source_kind',(pg->>'source_id')::uuid,pg->>'content_hash',(pg->>'page')::integer);
  perform private.reperage_expect(cur.id,cur.revision,op->'expect');
  if cmd='choose_reference' then
    if ref.id is not null then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
    method1:='reference';
  elsif ref.id is null and op->'support'->>'id' is not null then
    raise exception 'REPERAGE_CONFLICT' using errcode='40001';
  elsif ref.id is null or cur.role='reference' then
    raise exception 'REPERAGE_REFERENCE' using errcode='22023';
  elsif cmd='remove' and cur.id is not null then
    delete from public.takeoff_page_calages where id=cur.id;
    return;
  elsif cmd in ('validate','validate_two_marks','registration') then
    select * into support from public.takeoff_page_calages c where (c.tenant_id,c.project_id,c.building)=(t,p,bld)
      and c.id=(op->'support'->>'id')::uuid and c.status='validated'
      and private.reperage_linked(t,p,bld,c.source_kind,c.source_id,c.content_hash,c.page);
    if support.id is null or support.id=cur.id then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
    perform private.reperage_expect(support.id,support.revision,op->'support');
    if cmd='validate' then
      if cur.status is distinct from 'presumed' or op->'support' is distinct from cur.evidence->'support' then
        raise exception 'REPERAGE_CONFLICT' using errcode='40001';
      end if;
      update public.takeoff_page_calages set status='validated',validated_by=actor,validated_at=now(),revision=revision+1 where id=cur.id;
      metric:=(cur.evidence->>'page_denominator')::double precision / sqrt(cur.a^2+cur.b^2);
      metric_source:=jsonb_build_object('calage',cur.id,'revision',cur.revision+1,'scale',cur.evidence->'scale_source');
    else
      if cmd='registration' and attested then
        method1:='registration'; status1:='presumed'; evidence1:=op->'evidence';
        ra:=(evidence1->>'page_denominator')::double precision/(evidence1->>'support_denominator')::double precision; rb:=0;
        rx:=(evidence1->>'dx')::double precision*72000/(25.4*(evidence1->>'support_denominator')::double precision);
        ry:=(evidence1->>'dy')::double precision*72000/(25.4*(evidence1->>'support_denominator')::double precision);
      elsif cmd='validate_two_marks' then
        method1:='two_marks';
        u:=private.reperage_triangle(op->'points'->'page',w,h);
        v:=private.reperage_triangle(op->'points'->'support',support.page_width_pt,support.page_height_pt);
        if sign(u[7])<>sign(v[7]) then raise exception 'REPERAGE_MIRROR' using errcode='22023'; end if;
        ux:=u[3]-u[1]; uy:=u[4]-u[2]; vx:=v[3]-v[1]; vy:=v[4]-v[2];
        ra:=(vx*ux+vy*uy)/(ux^2+uy^2); rb:=(vy*ux-vx*uy)/(ux^2+uy^2);
        rx:=v[1]-ra*u[1]+rb*u[2]; ry:=v[2]-rb*u[1]-ra*u[2];
        gap:=sqrt((ra*u[5]-rb*u[6]+rx-v[5])^2+(rb*u[5]+ra*u[6]+ry-v[6])^2);
        evidence1:=jsonb_build_object('points',op->'points','residual_pt',gap,'implied_ratio',sqrt(ra^2+rb^2));
      else raise exception 'REPERAGE_OPERATION' using errcode='22023'; end if;
      a1:=support.a*ra-support.b*rb; b1:=support.b*ra+support.a*rb;
      x1:=support.a*rx-support.b*ry+support.tx; y1:=support.b*rx+support.a*ry+support.ty;
      evidence1:=evidence1||jsonb_build_object('support',op->'support');
    end if;
  else raise exception 'REPERAGE_OPERATION' using errcode='22023'; end if;
  if cmd<>'validate' then
    if cur.id is not null and (cur.page_width_pt,cur.page_height_pt) is distinct from (w,h) then
      raise exception 'REPERAGE_DIMENSIONS' using errcode='22023';
    end if;
    if cur.id is null then
      insert into public.takeoff_page_calages (tenant_id,project_id,building,source_kind,source_id,content_hash,page,page_width_pt,page_height_pt,
        a,b,tx,ty,role,method,status,evidence,set_by,validated_by,validated_at)
      values(t,p,bld,pg->>'source_kind',(pg->>'source_id')::uuid,pg->>'content_hash',(pg->>'page')::integer,w,h,
        a1,b1,x1,y1,case when method1='reference' then 'reference' else 'aligned' end,method1,status1,evidence1,actor,
        case when status1='validated' then actor end,case when status1='validated' then now() end) returning * into cur;
    else
      update public.takeoff_page_calages set a=a1,b=b1,tx=x1,ty=y1,method=method1,status=status1,evidence=evidence1,set_by=actor,set_at=now(),
        validated_by=case when status1='validated' then actor end,validated_at=case when status1='validated' then now() end,
        revision=revision+1 where id=cur.id returning * into cur;
    end if;
    if attested and status1='validated' and op->>'denominator' is not null then
      metric:=(op->>'denominator')::double precision/sqrt(a1^2+b1^2);
      metric_source:=jsonb_build_object('calage',cur.id,'revision',cur.revision,'scale',op->>'scale_source');
    end if;
  end if;
  if metric is not null then
    update public.takeoff_page_calages set frame_denominator=metric,denominator_source=metric_source
      where (tenant_id,project_id,building,role)=(t,p,bld,'reference') and frame_denominator is null;
  end if;
end $$;
revoke all on function private.reperage_calage from public,anon,authenticated,service_role;

create function public.apply_takeoff_page_calages(p_project_id uuid,p_building text,p_ops jsonb,p_stack_revision integer,p_register_revision integer)
returns void language plpgsql security definer set search_path='' as $$
declare t uuid:=public.current_tenant_id(); op jsonb; reset boolean;
begin
  if jsonb_typeof(p_ops) is distinct from 'array' or jsonb_array_length(p_ops) not between 1 and 200 then
    raise exception 'REPERAGE_BATCH' using errcode='22023'; end if;
  reset:=p_ops @> '[{"op":"reset"}]';
  if (reset and jsonb_array_length(p_ops)<>1) or exists (select from jsonb_array_elements(p_ops) o
    group by o->'page'->>'source_kind',lower(o->'page'->>'source_id'),o->'page'->>'content_hash',(o->'page'->>'page')::integer having count(*)>1)
    then raise exception 'REPERAGE_BATCH' using errcode='22023'; end if;
  perform private.reperage_lock(t,p_project_id,p_stack_revision,p_register_revision,reset);
  if not reset then perform private.reperage_clean(t,p_project_id,p_building); end if;
  for op in select value from jsonb_array_elements(p_ops) loop
    perform private.reperage_calage(t,p_project_id,p_building,op,false);
  end loop;
end $$;
revoke all on function public.apply_takeoff_page_calages from public,anon,service_role;
grant execute on function public.apply_takeoff_page_calages to authenticated;

-- Only the server attests the registration. Use its authenticated member's subject for the existing lot 2a predicate,
-- including the active company lookup after each wait. Restore the subject before returning to the service caller.
create function private.record_takeoff_read_calage(p_actor_id uuid,p_tenant_id uuid,p_project_id uuid,p_building text,p_op jsonb,p_stack_revision integer)
returns void language plpgsql security definer set search_path='' as $$
declare previous_sub text:=current_setting('request.jwt.claim.sub',true);
begin
  if p_actor_id is null then raise exception 'REPERAGE_OPERATION' using errcode='22023'; end if;
  perform set_config('request.jwt.claim.sub',p_actor_id::text,true);
  perform private.reperage_lock(p_tenant_id,p_project_id,p_stack_revision,null,false);
  perform private.reperage_clean(p_tenant_id,p_project_id,p_building);
  perform private.reperage_calage(p_tenant_id,p_project_id,p_building,p_op,true);
  perform set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
end $$;
revoke all on function private.record_takeoff_read_calage from public,anon,authenticated,service_role;

create function public.record_takeoff_presumed_calage(p_actor_id uuid,p_tenant_id uuid,p_project_id uuid,p_building text,p_op jsonb,p_stack_revision integer)
returns void language plpgsql security definer set search_path='' as $$
begin
  if p_op->>'op' is distinct from 'registration' then raise exception 'REPERAGE_OPERATION' using errcode='22023'; end if;
  perform private.record_takeoff_read_calage(p_actor_id,p_tenant_id,p_project_id,p_building,p_op,p_stack_revision);
end $$;
create function public.record_takeoff_measured_calage(p_actor_id uuid,p_tenant_id uuid,p_project_id uuid,p_building text,p_op jsonb,p_stack_revision integer)
returns void language plpgsql security definer set search_path='' as $$
begin
  if (p_op->>'op' in ('choose_reference','validate_two_marks')) is not true then raise exception 'REPERAGE_OPERATION' using errcode='22023'; end if;
  perform private.record_takeoff_read_calage(p_actor_id,p_tenant_id,p_project_id,p_building,p_op,p_stack_revision);
end $$;
revoke all on function public.record_takeoff_measured_calage from public,anon,authenticated;
grant execute on function public.record_takeoff_measured_calage to service_role;
revoke all on function public.record_takeoff_presumed_calage from public,anon,authenticated;
grant execute on function public.record_takeoff_presumed_calage to service_role;

-- A mark's level can lose its last calibrated page without losing the mark itself.
create function private.reperage_level_calibrated(t uuid,p uuid,bld text,lvl uuid) returns boolean language sql stable set search_path='' as $$
  select exists (select from public.takeoff_page_calages c where (c.tenant_id,c.project_id,c.building,c.status)=(t,p,bld,'validated')
    and private.reperage_linked(t,p,bld,c.source_kind,c.source_id,c.content_hash,c.page,lvl))
$$;
revoke all on function private.reperage_level_calibrated from public,anon,authenticated,service_role;

create function public.apply_takeoff_vertical_marks(p_project_id uuid,p_ops jsonb,p_stack_revision integer,p_register_revision integer)
returns void language plpgsql security definer set search_path='' as $$
declare t uuid:=public.current_tenant_id(); p uuid:=p_project_id; op jsonb; cmd text; pg jsonb;
  lvl public.takeoff_building_levels; vid uuid; route jsonb; cal public.takeoff_page_calages; frame uuid;
  cur public.takeoff_vertical_marks; src public.takeoff_vertical_marks;
  px double precision; py double precision; fx double precision; fy double precision; placed jsonb;
begin
  if jsonb_typeof(p_ops) is distinct from 'array' or jsonb_array_length(p_ops) not between 1 and 400
    or exists (select from jsonb_array_elements(p_ops) o group by (o->>'vertical_id')::uuid,(o->>'level_id')::uuid having count(*)>1)
    then raise exception 'REPERAGE_BATCH' using errcode='22023'; end if;
  perform private.reperage_lock(t,p,p_stack_revision,p_register_revision,true);
  if coalesce(p_register_revision,0)=0 then raise exception 'REPERAGE_REGISTER_MISSING' using errcode='P0002'; end if;
  for op in select value from jsonb_array_elements(p_ops) loop
    cmd:=op->>'op'; vid:=(op->>'vertical_id')::uuid; pg:=op->'page';
    select * into lvl from public.takeoff_building_levels where (id,tenant_id,project_id)=((op->>'level_id')::uuid,t,p);
    if lvl.id is null or not exists(select from public.takeoff_verticals where (id,tenant_id,project_id)=(vid,t,p)) then
      raise exception 'REPERAGE_SCOPE' using errcode='22023'; end if;
    select * into cur from public.takeoff_vertical_marks m where (m.vertical_id,m.level_id,m.tenant_id,m.project_id)=(vid,lvl.id,t,p);
    perform private.reperage_expect(cur.id,cur.revision,op->'expect');
    if cmd='remove' and cur.id is not null then delete from public.takeoff_vertical_marks where id=cur.id; continue; end if;
    route:=private.reperage_route(t,p,vid);
    if exists (select from jsonb_array_elements_text(route->'buildings') as rb(name) where rb.name<>lvl.building) then
      raise exception 'REPERAGE_BUILDING' using errcode='22023'; end if;
    select * into cal from public.takeoff_page_calages c where (c.tenant_id,c.project_id,c.building,c.source_kind,c.source_id,c.content_hash,c.page)
      =(t,p,lvl.building,pg->>'source_kind',(pg->>'source_id')::uuid,pg->>'content_hash',(pg->>'page')::integer)
      and c.status='validated' and private.reperage_linked(t,p,lvl.building,c.source_kind,c.source_id,c.content_hash,c.page,lvl.id);
    if cal.id is null then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
    perform private.reperage_expect(cal.id,cal.revision,op->'calage');
    select id into strict frame from public.takeoff_page_calages where (tenant_id,project_id,building,role)=(t,p,lvl.building,'reference');
    if cmd='place' then
      px:=(op->'point'->>'x')::double precision; py:=(op->'point'->>'y')::double precision;
      fx:=cal.a*px*cal.page_width_pt-cal.b*py*cal.page_height_pt+cal.tx;
      fy:=cal.b*px*cal.page_width_pt+cal.a*py*cal.page_height_pt+cal.ty;
    elsif cmd='confirm' and cur.id is null then
      select m.* into src from public.takeoff_vertical_marks m join public.takeoff_building_levels l on (l.id,l.tenant_id,l.project_id)=(m.level_id,t,p)
        where (m.id,m.vertical_id,m.frame_id,m.tenant_id,m.project_id)=((op->'source'->>'id')::uuid,vid,frame,t,p)
          and l.building=lvl.building and l.id<>lvl.id and private.reperage_level_calibrated(t,p,lvl.building,l.id);
      if src.id is null then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
      perform private.reperage_expect(src.id,src.revision,op->'source');
      if not exists(select from jsonb_array_elements(route->'intervals') i where lvl.rank between (i->>0)::integer and (i->>1)::integer)
        then raise exception 'REPERAGE_ROUTE' using errcode='22023'; end if;
      if (op->'batch'='true'::jsonb or jsonb_array_length(p_ops)>1) and exists (
        select from public.takeoff_vertical_marks m where (m.tenant_id,m.project_id,m.frame_id,m.vertical_id)=(t,p,frame,vid)
          and (m.x,m.y) is distinct from (src.x,src.y) and private.reperage_level_calibrated(t,p,lvl.building,m.level_id))
        then raise exception 'REPERAGE_CONFLICT' using errcode='40001'; end if;
      fx:=src.x; fy:=src.y;
      px:=(cal.a*(fx-cal.tx)+cal.b*(fy-cal.ty))/((cal.a^2+cal.b^2)*cal.page_width_pt);
      py:=(-cal.b*(fx-cal.tx)+cal.a*(fy-cal.ty))/((cal.a^2+cal.b^2)*cal.page_height_pt);
    else raise exception 'REPERAGE_OPERATION' using errcode='22023'; end if;
    if (px between 0 and 1 and py between 0 and 1) is not true then raise exception 'REPERAGE_POINT' using errcode='22023'; end if;
    placed:=jsonb_build_object('source_kind',cal.source_kind,'source_id',cal.source_id,'content_hash',cal.content_hash,'page',cal.page,
      'point',jsonb_build_object('x',px,'y',py),'calage',op->'calage');
    insert into public.takeoff_vertical_marks(tenant_id,project_id,level_id,vertical_id,frame_id,x,y,placed_on,origin,set_by)
      values(t,p,lvl.id,vid,frame,fx,fy,placed,case when cmd='place' then 'hand' else 'propagated' end,auth.uid())
      on conflict (tenant_id,project_id,vertical_id,level_id) do update set frame_id=excluded.frame_id,x=excluded.x,y=excluded.y,
        placed_on=excluded.placed_on,origin=excluded.origin,set_by=excluded.set_by,set_at=now(),revision=takeoff_vertical_marks.revision+1;
  end loop;
end $$;
revoke all on function public.apply_takeoff_vertical_marks from public,anon,service_role;
grant execute on function public.apply_takeoff_vertical_marks to authenticated;
commit;
