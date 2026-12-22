-- Copie d'une version : les effets par ligne (révision, journal, couverture des sources, profondeur) sont rejoués en
-- une passe, comme à la création atomique (20261018013249), au lieu de quatre déclencheurs par ligne.
-- Un devis de 2 031 lignes se copiait en 4 à 5 s, dont plus de la moitié dans ces déclencheurs.
begin;

-- 1. La passe groupée suit la règle de validate_estimate_item_hierarchy_depth (20261112234606) : un ouvrage n'est pas
-- un chapitre. Elle gardait l'ancienne règle et refusait un ouvrage composé posé sous le dernier niveau de chapitre.
-- 2. La copie ouvre le contrat de session pour ses seules lignes, puis rejoue leurs effets dans l'ordre d'insertion.
-- 3. Une version v3 copie déjà le produit de chaque ligne : la réécriture qui suit ne touche plus que les autres.
do $migration$
declare
  definition text;
  edit record;
begin
  for edit in select * from (values
    ('public.estimate_creation_replay_item_effects_for_writer(uuid,uuid[])'::regprocedure,
      $old$      select item.id, item.parent_id, item.item_type, entry.ordinality
$old$,
      $new$      select item.id, item.parent_id, item.item_type, entry.ordinality,
        item.item_type = 'section' and coalesce(item.source_metadata @> '{"kit_metier":true}'::jsonb, false) as is_ouvrage
$new$),
    ('public.estimate_creation_replay_item_effects_for_writer(uuid,uuid[])'::regprocedure,
      $old$      select replayed.id as origin_id, parent.id, parent.parent_id, parent.item_type, 1 as depth
      from replayed
      join lateral (
        select i.id, i.parent_id, i.item_type, i.version_id
$old$,
      $new$      select replayed.id as origin_id, parent.id, parent.parent_id, parent.item_type, parent.is_ouvrage, 1 as depth
      from replayed
      join lateral (
        select i.id, i.parent_id, i.item_type, i.version_id,
          coalesce(i.source_metadata @> '{"kit_metier":true}'::jsonb, false) as is_ouvrage
$new$),
    ('public.estimate_creation_replay_item_effects_for_writer(uuid,uuid[])'::regprocedure,
      $old$      select parent_chain.origin_id, parent.id, parent.parent_id, parent.item_type, parent_chain.depth + 1
      from parent_chain
      join lateral (
        select i.id, i.parent_id, i.item_type, i.version_id
$old$,
      $new$      select parent_chain.origin_id, parent.id, parent.parent_id, parent.item_type, parent.is_ouvrage, parent_chain.depth + 1
      from parent_chain
      join lateral (
        select i.id, i.parent_id, i.item_type, i.version_id,
          coalesce(i.source_metadata @> '{"kit_metier":true}'::jsonb, false) as is_ouvrage
$new$),
    -- Au-delà des chapitres permis et de quatre ouvrages, la chaîne est refusée quelle que soit sa longueur.
    ('public.estimate_creation_replay_item_effects_for_writer(uuid,uuid[])'::regprocedure,
      $old$      -- 8. (review of #59) Bounded by the version depth too: a batch on an existing version creates items under
      -- stored ancestors, whose chain is longer than the items created.
      where parent_chain.depth <= greatest(item_count, target_max_depth)
$old$,
      $new$      -- Bounded by the longest chain a version accepts: its chapter levels and four ouvrages. One more is refused below.
      where parent_chain.depth <= target_max_depth + 4
$new$),
    ('public.estimate_creation_replay_item_effects_for_writer(uuid,uuid[])'::regprocedure,
      $old$      replayed.item_type,
      coalesce(max(parent_chain.depth), 0) as parent_depth,
$old$,
      $new$      replayed.item_type,
      replayed.is_ouvrage,
      coalesce(max(parent_chain.depth), 0) as parent_depth,
      count(parent_chain.id) filter (where not parent_chain.is_ouvrage) as chapter_depth,
$new$),
    ('public.estimate_creation_replay_item_effects_for_writer(uuid,uuid[])'::regprocedure,
      $old$    group by replayed.ordinality, replayed.parent_id, replayed.item_type
$old$,
      $new$    group by replayed.ordinality, replayed.parent_id, replayed.item_type, replayed.is_ouvrage
$new$),
    ('public.estimate_creation_replay_item_effects_for_writer(uuid,uuid[])'::regprocedure,
      $old$        raise exception 'parent_id invalide pour estimate_items';
      end if;

      if depth_row.parent_has_invalid_type then
$old$,
      $new$        raise exception 'parent_id invalide pour estimate_items';
      end if;

      if depth_row.parent_depth - depth_row.chapter_depth + depth_row.is_ouvrage::integer > 3
        and depth_row.parent_depth > (case when depth_row.item_type = 'section' then 3 else 4 end)
      then
        raise exception 'Un ouvrage est limité à trois niveaux de composition.';
      end if;

      if depth_row.parent_has_invalid_type then
$new$),
    ('public.estimate_creation_replay_item_effects_for_writer(uuid,uuid[])'::regprocedure,
      $old$      if depth_row.parent_depth + 1 > target_max_depth then
$old$,
      $new$      if depth_row.chapter_depth + (not depth_row.is_ouvrage)::integer > target_max_depth then
$new$),
    ('public.estimate_creation_replay_item_effects_for_writer(uuid,uuid[])'::regprocedure,
      $old$    elsif depth_row.parent_depth > target_max_depth then
$old$,
      $new$    elsif depth_row.chapter_depth > target_max_depth then
$new$),
    ('public.duplicate_estimate_version_without_product_id(uuid,boolean)'::regprocedure,
      $old$      and item.tenant_id = source_version.tenant_id;
  end if;

  with recursive source_item_hierarchy as (
$old$,
      $new$      and item.tenant_id = source_version.tenant_id;
  end if;

  perform pg_catalog.set_config('miaouffrage.estimate_creation_atomic', new_version_id::text, true);

  with recursive source_item_hierarchy as (
$new$),
    ('public.duplicate_estimate_version_without_product_id(uuid,boolean)'::regprocedure,
      $old$  order by hierarchy.depth asc, src.position asc, src.id asc;

$old$,
      $new$  order by hierarchy.depth asc, src.position asc, src.id asc;

  -- Une passe pour toutes les lignes, dans le même ordre ; elle referme aussi le contrat de session.
  perform public.estimate_creation_replay_item_effects_for_writer(new_version_id, (
    with recursive source_item_hierarchy as (
      select root.id, root.position, 0 as depth
      from public.estimate_items root
      where root.version_id = duplicate_estimate_version_without_product_id.source_version_id
        and root.parent_id is null

      union all

      select child.id, child.position, parent.depth + 1
      from public.estimate_items child
      join source_item_hierarchy parent on parent.id = child.parent_id
      where child.version_id = duplicate_estimate_version_without_product_id.source_version_id
    )
    select array_agg((item_id_map->>hierarchy.id::text)::uuid order by hierarchy.depth, hierarchy.position, hierarchy.id)
    from source_item_hierarchy hierarchy
  ));

$new$),
    ('public.duplicate_estimate_version(uuid,boolean)'::regprocedure,
      $old$    and source.product_id is not null;
$old$,
      $new$    and source.product_id is not null
    and target.product_id is distinct from source.product_id;
$new$)
  ) as patches(target, old_text, new_text) loop
    definition := pg_get_functiondef(edit.target);
    if cardinality(string_to_array(definition, edit.old_text)) <> 2 then
      raise exception 'Unexpected shared estimate function: % (%)', edit.target, left(edit.old_text, 60);
    end if;
    execute replace(definition, edit.old_text, edit.new_text);
  end loop;
end
$migration$;

commit;
