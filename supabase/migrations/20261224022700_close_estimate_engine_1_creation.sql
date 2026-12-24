-- No estimate version can be created on engine 1 any more. The versions that exist on it stay as they are: readable,
-- archivable, deletable with their affaire, and restorable by a database restore (run as postgres). No row is written,
-- no table or column is dropped, and nothing is converted to engine 3.
begin;
set local lock_timeout = '2s';

-- 1. Every insert names its engine: an omitted one fails on the column's NOT NULL instead of becoming engine 1.
alter table public.estimate_versions alter column calc_engine_version drop default;

-- 2. The insertion guard. Both writers name their engine, so a contract no longer rewrites it: it only allows it.
--    Engine 1 is left to a contract-less postgres (a restore, a fixture), as engine 3 already is outside its writers.
-- 3. The duplication (the takeoff's version copy and the variants go through it) refuses a source on another engine,
--    once the caller's right to the version is checked. What only served the historical copy goes.
do $migration$
declare
  target regprocedure;
  definition text;
  edit record;
begin
  target := 'public.enforce_estimate_calc_engine_on_insert()'::regprocedure;
  definition := pg_catalog.pg_get_functiondef(target);
  for edit in select * from (values
    (1, $old$    and insert_contract not in ('canonical_v3', 'duplicate_source', 'duplicate_source_v3', 'legacy_v1')
$old$, $new$    and insert_contract not in ('canonical_v3', 'duplicate_source_v3')
$new$),
    (1, $old$  if insert_contract in ('canonical_v3', 'duplicate_source_v3') then
    new.calc_engine_version := 3;
  elsif insert_contract = 'legacy_v1' then
    new.calc_engine_version := 1;
  end if;
$old$, $new$  if new.calc_engine_version = 1
    and (current_user <> 'postgres' or insert_contract <> '')
  then
    raise exception using errcode = '55000', message = 'ESTIMATE_ENGINE_READ_ONLY';
  end if;
$new$)
  ) as patches(expected, old_text, new_text) loop
    if pg_catalog.cardinality(pg_catalog.string_to_array(definition, edit.old_text)) <> edit.expected + 1 then
      raise exception 'Unexpected estimate insertion guard (%)', pg_catalog.left(edit.old_text, 60);
    end if;
    definition := pg_catalog.replace(definition, edit.old_text, edit.new_text);
  end loop;
  execute definition;

  target := 'public.duplicate_estimate_version_without_product_id(uuid,boolean)'::regprocedure;
  definition := pg_catalog.pg_get_functiondef(target);
  for edit in select * from (values
    (1, $old$  source_is_v3 boolean;
$old$, ''),
    (1, $old$    raise exception 'Estimate version not found or access denied';
  end if;
$old$, $new$    raise exception 'Estimate version not found or access denied';
  end if;

  if source_version.calc_engine_version is distinct from 3 then
    raise exception using errcode = '55000', message = 'ESTIMATE_ENGINE_READ_ONLY';
  end if;
$new$),
    (1, $old$  source_is_v3 := source_version.calc_engine_version = 3;
$old$, ''),
    (1, $old$    case when source_is_v3 then 'duplicate_source_v3' else 'duplicate_source' end,
$old$, $new$    'duplicate_source_v3',
$new$),
    (1, $old$  if source_is_v3 then
    perform pg_catalog.set_config(
      'miaouffrage.estimate_v3_writer',
      new_version_id::text,
      true
    );
  end if;

  if source_is_v3 then
    -- D13$old$, $new$  perform pg_catalog.set_config(
    'miaouffrage.estimate_v3_writer',
    new_version_id::text,
    true
  );

    -- D13$new$),
    (1, $old$    ) as fresh_ids on fresh_ids.id_rank = source_ids.id_rank;
  else
    select coalesce(
      jsonb_object_agg(item.id::text, gen_random_uuid()::text),
      '{}'::jsonb
    )
      into item_id_map
    from public.estimate_items as item
    where item.version_id = duplicate_estimate_version_without_product_id.source_version_id
      and item.tenant_id = source_version.tenant_id;
  end if;
$old$, $new$    ) as fresh_ids on fresh_ids.id_rank = source_ids.id_rank;
$new$),
    (2, $old$case when source_is_v3 and src.item_type='line'$old$, $new$case when src.item_type='line'$new$),
    (1, $old$    case when source_is_v3 then 1 else src.fo_provision end, -- unified factor copied once
$old$, $new$    1, -- unified factor copied once
$new$),
    (1, $old$    case when source_is_v3 then src.product_id end,
$old$, $new$    src.product_id,
$new$),
    (1, $old$  if source_is_v3 then
    perform pg_catalog.set_config(
      'miaouffrage.estimate_v3_writer',
      previous_v3_writer,
      true
    );
  end if;
$old$, $new$  perform pg_catalog.set_config(
    'miaouffrage.estimate_v3_writer',
    previous_v3_writer,
    true
  );
$new$)
  ) as patches(expected, old_text, new_text) loop
    if pg_catalog.cardinality(pg_catalog.string_to_array(definition, edit.old_text)) <> edit.expected + 1 then
      raise exception 'Unexpected estimate duplication (%)', pg_catalog.left(edit.old_text, 60);
    end if;
    definition := pg_catalog.replace(definition, edit.old_text, edit.new_text);
  end loop;
  if pg_catalog.strpos(definition, 'source_is_v3') > 0 then
    raise exception 'Unexpected estimate duplication (an engine 1 branch remains)';
  end if;
  execute definition;

  -- The takeoff's preview answers the refusals it knows by name; any other reads as a failed preview.
  target := 'private.takeoff_send_preview_refusal(text,text,text)'::regprocedure;
  definition := pg_catalog.pg_get_functiondef(target);
  if pg_catalog.cardinality(pg_catalog.string_to_array(definition, $old$'ESTIMATE_AMOUNT_OVERFLOW')$old$)) <> 2 then
    raise exception 'Unexpected takeoff preview refusals';
  end if;
  execute pg_catalog.replace(definition, $old$'ESTIMATE_AMOUNT_OVERFLOW')$old$, $new$'ESTIMATE_AMOUNT_OVERFLOW',
    'ESTIMATE_ENGINE_READ_ONLY')$new$);
end
$migration$;

-- 4. The former creators: no caller, and executable by postgres alone since 20261010010645.
drop function public.instantiate_estimate_from_template(uuid, text, text, date, integer);
drop function public.instantiate_estimate_template_into_project(uuid, uuid, text, date, integer);
drop function public.create_affaire_from_import_lines(uuid, text, text, text, text, text, jsonb);
drop function public.create_estimate_version_from_import_lines(uuid, uuid, text, text, jsonb);

-- 5. The two writers of the « Version zéro », which only wrote into an engine 1 draft. Its tables and rows stay.
drop function public.materialize_estimate_version_zero_draft(uuid, uuid, uuid, jsonb, jsonb, jsonb, jsonb, timestamptz);
drop function public.persist_estimate_v0_generation(uuid, uuid, jsonb, jsonb, jsonb);

commit;
