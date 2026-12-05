-- Engine 1 line <-> section conversion inside the batch commit.
--
-- PATCH /api/estimates/{id}/items converted an engine 1 item with a direct UPDATE: the stored footer, and on a tiered
-- margin (margin_mode = 'tiered') every other line, stayed on the amounts of the draft before the conversion. The
-- line -> section payload also wrote h_mo_majoration = null into a NOT NULL column (migration 028), so the database
-- refused it on every engine 1 draft.
--
-- public.commit_estimate_batch now accepts item_type in an update operation of an engine 1 draft, so the conversion,
-- the projection of the lines and the footer are written in one transaction, and a refused batch writes nothing:
-- - line -> section: only structural keys (parent_id, position, title, aid) may come with it; the line inputs and
--   stored amounts are cleared and the majorations set back to 1, as estimate_items_item_type_payload_check requires
--   of a section, and the new section must fit under the version depth as validate_estimate_item_hierarchy_depth
--   counts it (chapter ancestors only, ouvrage composition limited to three levels); the subtree check of a moved
--   section stays for sections that already were one;
-- - section -> line: only a section without children; the line takes quantity 1, purchase price 0, the version tax
--   rate, K FO 1, 0 h and K MO 1 unless the operation gives them, and the line nature of a created line. Its amounts
--   are 0 until the projection of the same batch writes them (the new line is a written line: it must be projected).
-- Any other engine keeps refusing a type change (engine 3 deletes then recreates the item in one batch); an update that
-- repeats the item's current type stays an ordinary edit on every engine.
-- private.canonical_estimate_batch_operations accepts item_type ('line' or 'section') in an update operation.
-- Same signatures, grants, errors and other checks.
begin;
set local lock_timeout = '2s';

do $migration$
declare
  definition text;
  edit record;
begin
  for edit in select * from (values
    ('private.canonical_estimate_batch_operations(jsonb)'::regprocedure, 1,
      $old$else allowed:=common_keys||line_keys||money_keys||array['assembly_quantity']; end if;$old$,
      $new$else allowed:=common_keys||line_keys||money_keys||array['assembly_quantity','item_type']; end if;$new$),
    ('private.canonical_estimate_batch_operations(jsonb)'::regprocedure, 1,
      $old$if jsonb_typeof(value)<>'string' or key='line_nature' and data->>key not in('supply_only','supply_and_labor','labor_only','pose_only') then$old$,
      $new$if jsonb_typeof(value)<>'string' or key='line_nature' and data->>key not in('supply_only','supply_and_labor','labor_only','pose_only')
          or key='item_type' and data->>key not in('line','section') then$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$if old_item.item_type='section' and data-array['parent_id','position','title','aid']<>'{}'::jsonb then perform private.estimate_batch_error('INVALID_INPUT'); end if;$old$,
      $new$if data ? 'item_type' and (data->>'item_type' not in('line','section') or data->>'item_type' is distinct from old_item.item_type::text
            and coalesce(v.calc_engine_version,1)<>1) then perform private.estimate_batch_error('INVALID_INPUT'); end if;
          if coalesce(data->>'item_type',old_item.item_type::text)='section' and data-array['parent_id','position','title','aid','item_type']<>'{}'::jsonb then perform private.estimate_batch_error('INVALID_INPUT'); end if;
          if old_item.item_type='section' and data->>'item_type'='line' and exists(select 1 from public.estimate_items c
            where c.parent_id=item_id and c.version_id=p_version_id and c.tenant_id=target_tenant) then perform private.estimate_batch_error('INVALID_INPUT'); end if;$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$select * into item from jsonb_populate_record(old_item,data-array['pu_ht_cents','line_total_ht_cents','line_tax_cents','line_total_ttc_cents']);$old$,
      $new$select * into item from jsonb_populate_record(old_item,data-array['pu_ht_cents','line_total_ht_cents','line_tax_cents','line_total_ttc_cents']);
       if item.item_type='section' and old_item.item_type='line' then
         item.line_nature:=null; item.description:=null; item.quantity:=null; item.unit_price_ht_cents:=null; item.tax_rate_bp:=null;
         item.k_fo:=null; item.h_mo:=null; item.k_mo:=null; item.h_mo_atelier:=null;
         item.labor_role_atelier_id:=null; item.h_mo_chantier:=null; item.labor_role_chantier_id:=null;
         item.labor_role_id:=null; item.category_id:=null; item.supply_type_id:=null; item.product_id:=null;
         item.selected_supplier_price_id:=null; item.h_mo_majoration:=1; item.k_mo_atelier:=1; item.k_mo_chantier:=1;
         -- The new section's depth as validate_estimate_item_hierarchy_depth counts it: chapter ancestors only (an
         -- ouvrage section of a kit metier is no chapter), and three levels of ouvrage composition at most. Refused
         -- here by name rather than by the trigger's exception.
         with recursive parents as (
           select p.id,p.parent_id,p.item_type,p.source_metadata,array[p.id] as path,false as cycle
           from public.estimate_items p where p.id=item.parent_id and p.version_id=p_version_id and p.tenant_id=target_tenant
           union all
           select p.id,p.parent_id,p.item_type,p.source_metadata,a.path||p.id,p.id=any(a.path)
           from public.estimate_items p join parents a on p.id=a.parent_id
           where p.version_id=p_version_id and p.tenant_id=target_tenant and not a.cycle
         ) select count(*),count(*) filter(where not coalesce(source_metadata @> '{"kit_metier":true}'::jsonb,false)),
             coalesce(bool_or(cycle or id=item.id or item_type<>'section'),false)
           into parent_depth,depth,hierarchy_invalid from parents;
         if hierarchy_invalid or item.parent_id is not null and parent_depth=0
           or depth+(case when coalesce(item.source_metadata @> '{"kit_metier":true}'::jsonb,false) then 0 else 1 end)>coalesce(v.max_section_depth,3)
           or parent_depth-depth+(case when coalesce(item.source_metadata @> '{"kit_metier":true}'::jsonb,false) then 1 else 0 end)>3
             and parent_depth>3 then
           perform private.estimate_batch_error('INVALID_INPUT');
         end if;
       elsif item.item_type='line' and old_item.item_type='section' then
         item.quantity:=coalesce(item.quantity,1); item.unit_price_ht_cents:=coalesce(item.unit_price_ht_cents,0);
         item.tax_rate_bp:=coalesce(item.tax_rate_bp,v.tax_rate_bp,2000); item.k_fo:=coalesce(item.k_fo,1);
         item.h_mo:=coalesce(item.h_mo,0); item.k_mo:=coalesce(item.k_mo,1);
       end if;$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$if op->>'op'='update' and item.item_type='section' and item.parent_id is distinct from old_item.parent_id then$old$,
      $new$if op->>'op'='update' and item.item_type='section' and old_item.item_type='section' and item.parent_id is distinct from old_item.parent_id then$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$if op->>'op'='create' then item.line_nature:=$old$,
      $new$if op->>'op'='create' or old_item.item_type='section' then item.line_nature:=$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$update public.estimate_items set parent_id=item.parent_id,$old$,
      $new$update public.estimate_items set item_type=item.item_type,parent_id=item.parent_id,$new$),
    ('public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$,status_reason=item.status_reason where id=item.id and version_id=p_version_id;$old$,
      $new$,status_reason=item.status_reason,
            pu_ht_cents=case when item.item_type='section' then null when old_item.item_type='section' then 0 else pu_ht_cents end,
            line_total_ht_cents=case when item.item_type='section' then null when old_item.item_type='section' then 0 else line_total_ht_cents end,
            line_tax_cents=case when item.item_type='section' then null when old_item.item_type='section' then 0 else line_tax_cents end,
            line_total_ttc_cents=case when item.item_type='section' then null when old_item.item_type='section' then 0 else line_total_ttc_cents end
            where id=item.id and version_id=p_version_id;$new$)
  ) as patches(target, expected, old_text, new_text) loop
    definition := pg_get_functiondef(edit.target);
    if cardinality(string_to_array(definition, edit.old_text)) <> edit.expected + 1 then
      raise exception 'Unexpected shared estimate function: % (%)', edit.target, left(edit.old_text, 60);
    end if;
    execute replace(definition, edit.old_text, edit.new_text);
  end loop;
end
$migration$;

commit;
