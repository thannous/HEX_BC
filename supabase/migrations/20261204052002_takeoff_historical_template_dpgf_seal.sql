-- TI-741. A new evaluator supplies a DPGF generation for historical template
-- lists too. Reuse the same seal check when that evaluation supplies one.
begin;
set local lock_timeout = '5s';

do $$
declare
  definition text := pg_catalog.pg_get_functiondef(
    'private.assert_takeoff_launch_order(public.takeoff_launch_requests,jsonb)'::regprocedure);
  previous constant text := $anchor$and sealed.sources ->> 'templateScope' in ('personal', 'company') then$anchor$;
  revised constant text := $replacement$and (sealed.sources ->> 'templateScope' in ('personal', 'company')
      or (p_manifest #> '{order}') ? 'dpgf_generation') then$replacement$;
begin
  if definition is null or (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, previous, '')))
    <> pg_catalog.length(previous) then
    raise exception 'Unexpected template DPGF generation check at takeoff seal';
  end if;
  execute pg_catalog.replace(definition, previous, revised);
end;
$$;

commit;
