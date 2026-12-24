-- Choosing an article or a supplier offer for a line no longer erases the line's supply family.
--
-- When a write newly chooses an article or an offer and leaves the family unchanged, the trigger worked the family out
-- from the free text products.product_type alone, and wrote null when no family had that name. Since 20261127120151 the
-- family of an article is products.supply_type_id, which the trigger never read. The line then lost its automatic K FO,
-- so its sale price, and left its family in the supply cost of the affaire.
--
-- The order is now: the family the article declares, else the one its free text names, else the family the line has.
-- Unchanged: a family changed in the same write is kept, and a line inserted from the kit library without a family stays
-- without one, since the price review before its insertion has shown the K FO of that choice.
--
-- A write that states where its price comes from states its whole supply, so its family is taken as written, none
-- included. That is a complete origin (kind and source_id) of the article or offer it carries, or an explicit null. An
-- undo, or a deleted line created again, sends back the origin the line had and gets exactly the line from before. A new
-- choice either sends the family of its article with its origin, or no origin and leaves both to the trigger.
-- An explicit null now counts on an update too: commit_estimate_batch passes it as it already did for a creation, since
-- the row alone cannot tell a stated null from an origin the write does not mention.
--
-- DELIVERY: apply this migration together with the deployment of the application of the same commit, not at the merge.
-- The application projects the same rule and the database checks its amounts. While one is new and the other old,
-- choosing an article or an offer whose family differs between the two rules is refused with a 400
-- (ESTIMATE_BATCH_PROJECTION_MISMATCH).
--
-- Copied from supabase/current/functions (20261112093830, patched by 20261221050148). No row is rewritten: a line takes
-- the rule the next time an article or offer is chosen.
begin;

create or replace function private.derive_estimate_item_fo_provision()
returns trigger
language plpgsql security definer
set search_path = ''
as $function$
declare
  engine smallint;
  version_status public.estimate_status;
  owner_id uuid;
  manual boolean;
  tenant uuid;
  selected boolean := false;
  changed_origin boolean := false;
  source_product uuid;
  source_id uuid;
  source_kind text;
  transport text;
  product_type text;
  declared_type uuid;
  inferred_type uuid;
  exact_type_count integer;
  requested_selection uuid;
  preserve_absence boolean := false;
  stated boolean := false;
  site boolean := false;
begin
  -- The writers pass a stated null as {} (public.estimate_fo_price_origin_write_input): no catalogue origin is derived.
  if new.fo_price_origin='{}'::jsonb then
    preserve_absence := true;
    new.fo_price_origin := null;
  end if;
  if tg_op = 'UPDATE' and new.k_fo is not distinct from old.k_fo
    and new.k_fo_manual is not distinct from old.k_fo_manual
    and new.fo_provision is not null
    and new.fo_provision is not distinct from old.fo_provision
    and new.supply_type_id is not distinct from old.supply_type_id
    and new.product_id is not distinct from old.product_id
    and new.selected_supplier_price_id is not distinct from old.selected_supplier_price_id
    and new.unit_price_ht_cents is not distinct from old.unit_price_ht_cents
    and new.fo_price_origin is not distinct from old.fo_price_origin
    and coalesce(new.line_nature::text='pose_only',false)=coalesce(old.line_nature::text='pose_only',false) then return new; end if;

  select v.calc_engine_version,v.tenant_id,v.status,p.user_id into engine,tenant,version_status,owner_id from public.estimate_versions v join public.estimate_projects p on p.id=v.project_id and p.tenant_id=v.tenant_id where v.id=new.version_id;
  if new.item_type is distinct from 'line'::public.estimate_item_type or engine is distinct from 3 then
    if new.fo_price_origin is not null or coalesce(new.fo_provision,1) <> 1 then
      raise exception using errcode='0A000',message='ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED';
    end if;
    new.fo_provision := 1;
    return new;
  end if;
  if version_status is distinct from 'draft'::public.estimate_status then
    new.fo_provision := coalesce(new.fo_provision,1);
    return new;
  end if;
  -- Version duplication supplies the coefficient, provenance and saved origin verbatim.
  if tg_op='INSERT' and new.fo_provision is not null then return new; end if;

  -- Unknown legacy provenance is conservatively manual, even when K FO equals one.
  manual := coalesce(new.k_fo_manual,case when tg_op='UPDATE' then true else coalesce(new.k_fo,1) <> 1 end);
  if tg_op='UPDATE' and old.k_fo_manual is null and new.k_fo_manual is null then
    new.k_fo := coalesce(new.k_fo,1)*coalesce(old.fo_provision,1);
  end if;
  if tg_op='UPDATE' then
    if new.k_fo is null then manual := false;
    elsif new.k_fo is distinct from old.k_fo and new.k_fo_manual is null then manual := true; end if;
  end if;

  -- TI-541: a site cost is typed for this quote with its source. It never comes from the catalogue,
  -- so no catalogue row is read for it and it replaces any retained supplier offer.
  site := coalesce(new.fo_price_origin->>'kind'='site',false)
    and (tg_op='INSERT' or new.fo_price_origin is distinct from old.fo_price_origin);
  if site and new.selected_supplier_price_id is not null then
    raise exception using errcode='22023',message='FO_PRICE_SOURCE_INVALID';
  end if;

  if tg_op='INSERT' then
    selected := not preserve_absence and not site and (new.selected_supplier_price_id is not null or new.product_id is not null);
  else
    changed_origin := new.fo_price_origin is distinct from old.fo_price_origin;
    selected := not preserve_absence and not site and ((new.selected_supplier_price_id is not null and new.selected_supplier_price_id is distinct from old.selected_supplier_price_id)
      or (new.product_id is not null and new.product_id is distinct from old.product_id)
      or (changed_origin and new.fo_price_origin is not null));
    -- A catalogue origin falls with its price, its offer or its article. A kept site cost is proven by its offer,
    -- not by the catalogue: it only falls with its price, and survives a detached or deleted article.
    if not selected and not site and (new.unit_price_ht_cents is distinct from old.unit_price_ht_cents
      or coalesce(old.fo_price_origin->>'kind','')<>'site'
        and (new.selected_supplier_price_id is distinct from old.selected_supplier_price_id
          or new.product_id is distinct from old.product_id)) then
      new.fo_price_origin := null;
    end if;
  end if;

  if tg_op='INSERT' and new.fo_price_origin is not null and exists (
    select 1 from public.estimate_items source where source.tenant_id=tenant
      and source.fo_price_origin->>'selection_id'=new.fo_price_origin->>'selection_id'
      and source.fo_price_origin=new.fo_price_origin
      and (new.selected_supplier_price_id is not null and new.fo_price_origin->>'kind'='supplier'
        and new.fo_price_origin->>'source_id'=new.selected_supplier_price_id::text
        or new.selected_supplier_price_id is null and (new.product_id is null
          or new.fo_price_origin->>'kind'='reference' and new.fo_price_origin->>'source_id'=new.product_id::text))
  ) then selected := false; end if;

  if selected then
    requested_selection := (new.fo_price_origin->>'selection_id')::uuid;
    if new.selected_supplier_price_id is not null then
      select s.product_id,s.transport_mode into source_product,transport from public.supplier_pricebook s
        where s.id=new.selected_supplier_price_id and s.tenant_id=tenant for share;
      if source_product is null or new.product_id is not null and new.product_id<>source_product then
        raise exception using errcode='22023',message='FO_PRICE_SOURCE_INVALID';
      end if;
      source_kind := 'supplier'; source_id := new.selected_supplier_price_id;
      select p.product_type,p.supply_type_id into product_type,declared_type from public.products p where p.id=source_product and p.tenant_id=tenant for share;
    else
      source_product := new.product_id; source_kind := 'reference'; source_id := new.product_id;
      select p.product_type,p.supply_type_id,p.reference_transport_mode into product_type,declared_type,transport from public.products p
        where p.id=source_product and p.tenant_id=tenant for share;
      if not found then raise exception using errcode='22023',message='FO_PRICE_SOURCE_INVALID'; end if;
    end if;
    -- A complete origin of this very source states the supply: the family is the one written, none included.
    stated := (tg_op='INSERT' or changed_origin)
      and coalesce(new.fo_price_origin->>'kind'=source_kind and new.fo_price_origin->>'source_id'=source_id::text,false);
    new.fo_price_origin := jsonb_build_object('selection_id',coalesce(requested_selection,source_id),
      'kind',source_kind,'source_id',source_id,'transport_mode',transport);
    if not stated and ((new.supply_type_id is null and not (
        tg_op='INSERT' and new.source_provider is not distinct from 'assembly_library'
        and coalesce(new.source_metadata @> '{"kind":"assembly_library"}'::jsonb,false)))
      or (tg_op='UPDATE' and new.supply_type_id is not distinct from old.supply_type_id)) then
      -- The family the article declares, else the only one its free-text type names, else the family of the line.
      -- Isolant falls back to Calorifuge when no exact tenant type exists.
      select count(*),case when count(*)=1 then min(s.id::text)::uuid else null end into exact_type_count,inferred_type
      from public.supply_types s where s.tenant_id=tenant and (
        regexp_replace(lower(btrim(s.code)),'s$','')=regexp_replace(lower(btrim(product_type)),'s$','')
        or regexp_replace(lower(btrim(s.name)),'s$','')=regexp_replace(lower(btrim(product_type)),'s$',''));
      if exact_type_count=0 and regexp_replace(lower(btrim(product_type)),'s$','')='isolant' then
        select case when count(*)=1 then min(s.id::text)::uuid else null end into inferred_type
          from public.supply_types s where s.tenant_id=tenant and (
            regexp_replace(lower(btrim(s.code)),'s$','')='calorifuge'
            or regexp_replace(lower(btrim(s.name)),'s$','')='calorifuge');
      end if;
      new.supply_type_id := coalesce(declared_type,inferred_type,new.supply_type_id);
    end if;
  end if;

  -- TI-534: K FO is the only supply factor. POSE SEULE has a neutral automatic base,
  -- including a site cost or small supplies; an explicit user override is always retained.
  new.k_fo_manual := manual;
  new.fo_provision := 1;
  if not manual then
    new.k_fo := case when new.line_nature::text='pose_only' then 1
      else private.estimate_kfo_base(tenant,owner_id,new.supply_type_id,new.fo_price_origin) end;
  end if;
  return new;
end;
$function$;

comment on function private.derive_estimate_item_fo_provision() is
  'Engine 3 line trigger. Records where the supply price comes from (fo_price_origin). A write that states its origin, complete for its article or offer or {} for none, keeps the supply family it carries, none included. Otherwise, on a newly chosen article or offer whose write leaves the family unchanged, sets the family: the one the article declares, else the only one its free-text type names, else the one the line has. Sets the automatic K FO of that family (private.estimate_kfo_base) unless it is manual; fo_provision stays 1. Sections and engine 1/2 lines keep fo_provision 1 and refuse an origin (ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED).';
revoke all on function private.derive_estimate_item_fo_provision() from public, anon, authenticated, service_role;

-- The update of a line passes a stated null origin on, as the creations do.
do $migration$
declare
  definition text := pg_get_functiondef(
    'public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure);
  old_text constant text := $old$jsonb_populate_record(old_item,data-array[$old$;
begin
  if cardinality(string_to_array(definition,old_text)) <> 2 then
    raise exception 'Unexpected batch writer';
  end if;
  execute replace(definition,old_text,
    $new$jsonb_populate_record(old_item,public.estimate_fo_price_origin_write_input(data)-array[$new$);
end
$migration$;

commit;
