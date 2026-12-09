-- Apply before or after the application. The authenticated writer keeps its signature, access checks,
-- page lock, revision and replay semantics. Historical tracés and events are never rewritten.
begin;
set local lock_timeout = '5s';

create schema takeoff_geo;
revoke all on schema takeoff_geo from public, anon, authenticated, service_role;
create extension postgis with schema takeoff_geo;
revoke all on all functions in schema takeoff_geo from public, anon, authenticated, service_role;
revoke all on all tables in schema takeoff_geo from public, anon, authenticated, service_role;

-- Normalised visible-page coordinates to a closed polygon in paper points. Old direct writers could
-- store self-intersecting rings. Repair those in memory for clipping, without changing their rows.
create function private.takeoff_trace_polygon(points jsonb, width float8, height float8, newly_added boolean)
returns takeoff_geo.geometry language plpgsql immutable strict set search_path = '' as $$
declare
  ring takeoff_geo.geometry[];
  shape takeoff_geo.geometry;
begin
  select array_agg(takeoff_geo.st_makepoint((p ->> 'x')::float8 * width, (p ->> 'y')::float8 * height) order by n)
    into ring from pg_catalog.jsonb_array_elements(points) with ordinality v(p, n);
  shape := takeoff_geo.st_makepolygon(takeoff_geo.st_makeline(pg_catalog.array_append(ring, ring[1])));
  if not takeoff_geo.st_isvalid(shape, 0) then
    if newly_added then
      raise exception 'TAKEOFF_TRACES_INVALID' using errcode = '22023';
    end if;
    shape := takeoff_geo.st_collectionextract(takeoff_geo.st_makevalid(shape), 3);
  end if;
  return shape;
end;
$$;
revoke all on function private.takeoff_trace_polygon(jsonb, float8, float8, boolean)
  from public, anon, authenticated, service_role;

-- Called after the gestures and the point cap, while the writer holds the page lock. Compare only
-- newly added, still live surfaces with earlier live surfaces of the same poste. This includes prior
-- adds in the batch and excludes removals regardless of gesture order, as in the server's check.
create function private.takeoff_trace_surface_overlap(company uuid, project uuid, page uuid, command_id_value uuid,
  width float8, height float8)
returns boolean language sql stable set search_path = '' as $$
  with added as materialized (
    select t.id, t.item_id, e.ordinal
    from public.takeoff_plan_trace_events e
    join public.takeoff_plan_traces t on t.id = e.trace_id and t.tenant_id = company and t.project_id = project
      and t.page_id = page and t.kind = 'surface' and t.removed_at is null
    where e.tenant_id = company and e.project_id = project and e.page_id = page
      and e.command_id = command_id_value and e.event = 'added'
  ), surfaces as materialized (
    select t.id, t.item_id, coalesce(a.ordinal, 0) as ordinal,
      private.takeoff_trace_polygon(t.points, width, height, a.id is not null) as shape
    from public.takeoff_plan_traces t left join added a on a.id = t.id
    where t.tenant_id = company and t.project_id = project and t.page_id = page and t.removed_at is null
      and t.kind = 'surface' and t.item_id in (select item_id from added)
  ), shares as (
    select z.id, z.area as zone_area, s.area as other_area, sum(takeoff_geo.st_area(piece.geom)) as shared
    from (select *, takeoff_geo.st_area(shape) as area from surfaces where ordinal > 0) z
    join (select *, takeoff_geo.st_area(shape) as area from surfaces) s
      on s.item_id = z.item_id and s.ordinal < z.ordinal and s.shape operator(takeoff_geo.&&) z.shape
    cross join lateral takeoff_geo.st_dump(takeoff_geo.st_collectionextract(takeoff_geo.st_intersection(z.shape, s.shape), 3)) piece
    -- Same relative roundoff margin as surfaceShares / overlappedSurfaces in trace-overlap.ts.
    where 2 * takeoff_geo.st_area(piece.geom) > least(z.area, s.area) * (1 + 1e-12)
       or 2 * takeoff_geo.st_area(piece.geom) > 6 * takeoff_geo.st_perimeter(piece.geom) * (1 + 1e-12)
    group by z.id, s.id, z.area, s.area
  )
  select exists (select 1 from shares group by id, zone_area
    having bool_or(shared >= 0.1 * least(zone_area, other_area) * (1 - 1e-12)) or sum(shared) >= 0.1 * zone_area * (1 - 1e-12))
$$;
revoke all on function private.takeoff_trace_surface_overlap(uuid, uuid, uuid, uuid, float8, float8)
  from public, anon, authenticated, service_role;

-- Replace the installed definition at its sole revision write. An unexpected writer aborts the
-- migration atomically. CREATE OR REPLACE preserves the writer's owner and existing grants.
do $$
declare
  definition text := pg_catalog.pg_get_functiondef('public.edit_takeoff_plan_traces(uuid,jsonb)'::regprocedure);
  anchor constant text := '  insert into public.takeoff_plan_trace_page_states (page_id, tenant_id, project_id, revision, last_command_id)';
begin
  if pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, anchor, '')) <> pg_catalog.length(anchor) then
    raise exception 'Unexpected takeoff plan trace writer';
  end if;
  execute pg_catalog.replace(definition, anchor, $check$  if private.takeoff_trace_surface_overlap(tenant, p_project_id, this_page.id, this_command,
      this_page.width::float8, this_page.height::float8) then
    raise exception 'TAKEOFF_TRACES_FILL_OVERLAP' using errcode = '22023';
  end if;
$check$ || anchor);
end;
$$;
commit;
