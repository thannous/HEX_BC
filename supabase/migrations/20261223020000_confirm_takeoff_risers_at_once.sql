-- A riser confirmed on the plan is written whole, in one transaction: its tronçons, then its marks, against the rubric
-- and the levels the screen read. Whatever is refused leaves nothing behind. The marks come second: every level they
-- join is counted by then, and confirm_takeoff_detected_verticals makes no tronçon of its own. Security invoker: the two
-- writers check the right, the affaire and every reference themselves.
create function public.confirm_takeoff_risers(p_project_id uuid, p_ops jsonb, p_shafts jsonb, p_verticals jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  seen integer := (p_ops ->> 'register_revision')::integer;
  saved jsonb;
begin
  saved := public.save_takeoff_vertical_register(p_project_id, seen, (p_ops ->> 'stack_revision')::integer, p_shafts, p_verticals);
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
