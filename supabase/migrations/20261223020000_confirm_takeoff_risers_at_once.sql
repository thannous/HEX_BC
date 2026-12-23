-- A riser confirmed on the plan is written whole, in one transaction: its tronçons, then its marks, against the rubric,
-- the levels, the sheets and the marks the screen read. Whatever is refused leaves nothing behind. The marks come second: every level they
-- join is counted by then, and confirm_takeoff_detected_verticals makes no tronçon of its own. Security invoker: the two
-- writers check the right, the affaire and every reference themselves.
create function public.confirm_takeoff_risers(p_project_id uuid, p_ops jsonb, p_shafts jsonb, p_verticals jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  seen integer := (p_ops ->> 'register_revision')::integer;
  saved jsonb;
begin
  saved := public.save_takeoff_vertical_register(p_project_id, seen, (p_ops ->> 'stack_revision')::integer, p_shafts, p_verticals);
  -- The levels a riser crosses come from the sheets as they were laid out and from its marks, even when it adds none. The
  -- lock is the one every gesture on them takes.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-reperage:' || p_project_id, 0));
  if public.read_takeoff_reperage(p_project_id) -> 'resets' -> (p_ops ->> 'building') ->> 'fingerprint'
    is distinct from p_ops ->> 'fingerprint' then raise exception 'REPERAGE_CONFLICT' using errcode = '40001'; end if;
  if p_ops -> 'verticals' = '[]'::jsonb then return; end if;
  -- Each vertical by its name, at the generation just written: the riser's may have been created by it. Read in what the
  -- writer returns: the table would check the right again for each vertical of each op.
  perform public.confirm_takeoff_detected_verticals(p_project_id, p_ops || pg_catalog.jsonb_build_object(
    'register_revision', seen + 1,
    'verticals', (select pg_catalog.jsonb_agg(ops.op || pg_catalog.jsonb_build_object('vertical',
        (select pg_catalog.jsonb_build_object('id', v.own ->> 'id', 'revision', seen + 1)
          from pg_catalog.jsonb_array_elements(saved -> 'verticals') as v(own)
          where v.own ->> 'nature' = ops.op ->> 'nature' and v.own ->> 'number' = ops.op ->> 'number'))
        order by ops.place)
      from pg_catalog.jsonb_array_elements(p_ops -> 'verticals') with ordinality as ops(op, place))));
end;
$$;
revoke all on function public.confirm_takeoff_risers(uuid, jsonb, jsonb, jsonb) from public, anon, service_role;
grant execute on function public.confirm_takeoff_risers(uuid, jsonb, jsonb, jsonb) to authenticated;
