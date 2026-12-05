-- Engine 1 drafts with a tiered margin (margin_mode = 'tiered') take their multiplier from the cost of the whole
-- draft. Writing one line can move every other line to another tier. public.commit_estimate_batch,
-- public.atomic_create_estimate_item and public.commit_generated_ouvrages accepted a projection for the written lines only, so an untouched line kept its
-- old-tier amounts while the version total followed the new tier: the stored lines no longer added up to the stored
-- footer (TesterArmy SET-C01). The settings save, the assembly calculation and the takeoff recalculation of an engine 1
-- version already write every line at the applied tier.
--
-- On an engine 1 tiered draft, these writers now also accept a projection for other existing lines of the version
-- (the application sends those whose amounts change). Every written line must still be projected, every projected id
-- must be a line of the version, and the new line of a creation keeps its own amounts. Fixed-margin engine 1 drafts and
-- engine 3 keep their checks unchanged. Same signatures, grants, errors and other checks.
begin;
set local lock_timeout = '2s';

do $migration$
declare
  definition text;
  edit record;
begin
  for edit in select * from (values
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$and item_type='line' and (private.calc_engine_freezes_snapshot(v.calc_engine_version) or id=any(affected_ids));$old$,
      $new$and item_type='line' and (private.calc_engine_freezes_snapshot(v.calc_engine_version) or id=any(affected_ids)
      or (v.calc_engine_version=1 and v.margin_mode='tiered' and id=any(supplied_ids)));$new$),
    ('public.atomic_create_estimate_item(uuid,jsonb,jsonb,jsonb,timestamptz,uuid,jsonb)'::regprocedure, 1,
      $old$    if p_item_updates<>'[]'::jsonb then raise exception using errcode='22023',message='ESTIMATE_CREATE_PROJECTION_MISMATCH'; end if;
$old$,
      $new$    if p_item_updates<>'[]'::jsonb and version_row.margin_mode is distinct from 'tiered' then
      raise exception using errcode='22023',message='ESTIMATE_CREATE_PROJECTION_MISMATCH';
    end if;
    if exists(select 1 from jsonb_array_elements(p_item_updates) u where jsonb_typeof(u)<>'object'
      or not(u ?& array['id','pu_ht_cents','line_total_ht_cents','line_tax_cents','line_total_ttc_cents'])
      or u-array['id','pu_ht_cents','line_total_ht_cents','line_tax_cents','line_total_ttc_cents']<>'{}'::jsonb
      or jsonb_typeof(u->'id')<>'string') then
      raise exception using errcode='22023',message='ESTIMATE_CREATE_PROJECTION_MISMATCH';
    end if;
    if exists(select 1 from jsonb_array_elements(p_item_updates) u cross join lateral jsonb_each(u-'id') x
      where jsonb_typeof(x.value)<>'number' or x.value::text !~ '^[0-9]+$' or x.value::text::numeric>2147483647) then
      raise exception using errcode='22023',message='ESTIMATE_CREATE_PROJECTION_MISMATCH';
    end if;
    select coalesce(array_agg((u->>'id')::uuid order by (u->>'id')::uuid),'{}'::uuid[]) into projected_ids from jsonb_array_elements(p_item_updates) u;
    if cardinality(projected_ids)<>(select count(distinct p.id) from unnest(projected_ids) p(id))
      or exists(select 1 from unnest(projected_ids) p(id) where p.id=item_row.id or not exists(select 1 from public.estimate_items i
        where i.id=p.id and i.version_id=p_version_id and i.tenant_id=target_tenant and i.item_type='line')) then
      raise exception using errcode='22023',message='ESTIMATE_CREATE_PROJECTION_MISMATCH';
    end if;
$new$),
    ('public.commit_generated_ouvrages(uuid,uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$and item_type='line' and id=any(created_item_ids);$old$,
      $new$and item_type='line' and (id=any(created_item_ids)
    or (v.calc_engine_version=1 and v.margin_mode='tiered' and id=any(supplied_ids)));$new$)
  ) as patches(target, expected, old_text, new_text) loop
    definition := pg_get_functiondef(edit.target);
    if cardinality(string_to_array(definition, edit.old_text)) <> edit.expected + 1 then
      raise exception 'Unexpected shared estimate function: %', edit.target;
    end if;
    execute replace(definition, edit.old_text, edit.new_text);
  end loop;
end
$migration$;

commit;
