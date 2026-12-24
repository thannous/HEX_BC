-- The CCTP requirements read a line's unit where its calculation engine stores it (issue 1744). They read `description`,
-- where engine 1 keeps it; engine 3 keeps it in `unit_code`, and there `description` is free text that may be empty.
-- No row is rewritten. Each function is declared whole: the CCTP recipe compares the database with the declarations.
begin;
set local lock_timeout = '5s';

-- Copied from 20261011233527; only the unit changes, and « stable » with it. A line set aside shows its status first
-- (« inclus », « hors lot »…), as engine 1 wrote it over the unit: the grid of engine 3 leaves the unit code beside it, and
-- « 4 ml » would pass for a priced line. The words are those that normalize_unit reads back. Else the symbol of the unit
-- code, else the text of engine 1. Engines 1 and 2 only hold priced lines.
create or replace function private.source_coverage_line_fact(i public.estimate_items) returns jsonb language sql stable set search_path='' as $$
select jsonb_build_object('itemId',i.id,'title',i.title,'unit',coalesce(
    case i.pricing_status when 'included' then 'inclus' when 'for_memory' then 'pour mémoire' when 'not_priced' then 'non chiffré'
      when 'out_of_scope' then 'hors lot' when 'not_applicable' then 'sans objet' end,
    (select symbol from public.measurement_units where code=i.unit_code),
    (select nullif(btrim(private.estimate_supplier_line_unit(calc_engine_version,i.unit_code,i.description)),'') from public.estimate_versions where id=i.version_id)),
  'quantity',case when i.quantity::text not in('NaN','Infinity','-Infinity') then i.quantity end,'hours',case when i.h_mo::text not in('NaN','Infinity','-Infinity') then i.h_mo end,
  'nature',i.line_nature,'productId',i.product_id,'parentId',i.parent_id)
$$;

-- Copied from 20261012215942; only the completeness of the line and the comparison of the applied unit and hours change.
create or replace function private.source_coverage_target(l private.estimate_source_coverage_links,version uuid,project uuid,tenant uuid,scope jsonb,linked_items uuid[] default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare i public.estimate_items%rowtype; s public.estimate_generated_ouvrage_work_snapshots%rowtype;
 a public.estimate_generated_ouvrage_applications%rowtype; e public.affaire_register_entries%rowtype; comp jsonb;
 state text:='available'; why text; fact jsonb; lot uuid:=(scope->>'dpgfLotId')::uuid; found_parent boolean; mapping jsonb; expected_nature public.estimate_line_nature; engine smallint;
begin
  if l.kind='register' then
    select * into e from public.affaire_register_entries where id=l.register_entry_id;
    if not found then state:='missing'; why:='Entrée du registre supprimée';
    elsif e.tenant_id<>tenant or e.project_id<>project then state:='forbidden'; why:='Entrée du registre hors périmètre';
    else
      fact:=jsonb_build_object('kind','register','registerEntryId',e.id,'entryKind',e.kind,'text',e.text,'status',e.status,'scopeType',e.scope_type,'scopeId',e.scope_id,'scopeRef',e.scope_ref,'scopeLabel',e.scope_label,'active',e.is_active,'updatedAt',e.updated_at);
      if not e.is_active or(e.version_id is not null and e.version_id<>version) or(e.scope_type='lot' and e.scope_id is distinct from lot)
        or(e.scope_type='line' and not(e.scope_id=any(coalesce(linked_items,array(select item_id from private.estimate_source_coverage_links where requirement_id=l.requirement_id and kind in('line','component'))))))
        or(e.scope_type='exception' and nullif(btrim(e.scope_ref),'') is null)
      then state:='incompatible'; why:='Portée du registre incompatible ou entrée inactive'; end if;
    end if;
  else
    select * into i from public.estimate_items where id=l.item_id;
    if not found then state:='missing'; why:='Ligne supprimée';
    elsif i.tenant_id<>tenant or i.version_id<>version then state:='forbidden'; why:='Ligne hors version';
    elsif i.item_type<>'line' then state:='incompatible'; why:='Une section ne traite pas une prestation';
    else
      fact:=private.source_coverage_line_fact(i)||jsonb_build_object('kind','line');
      -- A priced line needs its quantity and its unit. A line set aside has its status in place of a unit, and the DPGF
      -- import stores it with a quantity of 0 when the cell is blank (« Essais — compris »).
      if(i.pricing_status='priced' and(i.quantity is null or i.quantity<=0)) or i.quantity::text in('NaN','Infinity','-Infinity') or fact->>'unit' is null or nullif(btrim(i.title),'') is null then state:='incompatible'; why:='Données techniques de ligne incomplètes'; end if;
      if lot is not null then
        with recursive parents as(select id,parent_id from public.estimate_items where id=i.parent_id and version_id=version union all select x.id,x.parent_id from public.estimate_items x join parents p on x.id=p.parent_id where x.version_id=version)
          select exists(select 1 from parents where id=lot) into found_parent;
        if not found_parent then state:='incompatible'; why:='La ligne ne relève pas du contexte DPGF déclaré'; end if;
      end if;
      if l.kind='component' then
        select * into s from public.estimate_generated_ouvrage_work_snapshots where id=l.snapshot_id;
        if not found then state:='missing'; why:='Instantané appliqué supprimé'; fact:=null;
        else
          select * into a from public.estimate_generated_ouvrage_applications where id=l.application_id;
          if not found then state:='missing'; why:='Application supprimée'; fact:=null;
          elsif s.tenant_id<>tenant or s.project_id<>project or s.target_version_id<>version or a.tenant_id<>tenant or a.target_version_id<>version
            or s.estimate_item_id<>i.id or a.estimate_item_id<>i.id or a.draft_id<>s.draft_id or a.candidate_id<>s.parent_work_id
            or not exists(select 1 from public.estimate_generated_ouvrage_candidates where id=a.candidate_id and draft_id=a.draft_id and target_version_id=version and project_id=project and tenant_id=tenant and resolution_status='inserted')
            or not exists(select 1 from public.estimate_generated_ouvrage_drafts where id=a.draft_id and target_version_id=version and project_id=project and tenant_id=tenant and status in('applied','partially_applied'))
          then state:='incompatible'; why:='Application et instantané ne désignent pas ce parent'; fact:=null;
          else
            select calc_engine_version into engine from public.estimate_versions where id=i.version_id;
            mapping:=coalesce(s.metadata->'estimate_item_mapping',a.applied_payload->'estimate_item_mapping','{}');
            expected_nature:=case when coalesce((mapping->>'hMo')::numeric,0)>0 or mapping->>'laborRoleId' is not null
              then case when coalesce((mapping->>'unitPriceHtCents')::numeric,1)>0 then 'supply_and_labor' else 'labor_only' end else 'supply_only' end;
            select value into comp from jsonb_array_elements(s.components) where value->>'componentId'=l.component_id;
            if comp is null then state:='missing'; why:='Composant appliqué absent'; fact:=null;
            elsif comp->>'status'='rejected' then state:='incompatible'; why:='Composant écarté dans la composition historique'; fact:=null;
            elsif jsonb_typeof(comp->'quantity') is distinct from 'number' or (comp->>'quantity')::numeric not between 0 and 1.7976931348623157e308 or nullif(btrim(comp->>'unit'),'') is null or nullif(btrim(comp->>'designation'),'') is null or nullif(comp->>'costType','') is null then state:='incompatible'; why:='Composition technique incomplète'; fact:=null;
            else
              fact:=jsonb_build_object('kind','component','itemId',i.id,'applicationId',a.id,'snapshotId',s.id,'componentId',l.component_id,'title',comp->>'designation','unit',comp->>'unit','quantity',comp->'quantity','componentType',comp->>'costType','parent',private.source_coverage_line_fact(i));
              if a.applied_payload->>'designation' is distinct from i.title
                -- Engine 3 holds what applying the composition wrote: the applied unit resolved to a code or a status,
                -- and its hours per unit, 0 without a quantity (estimate_v3_complete_entry_for_writer, commit_generated_ouvrages).
                or(engine is distinct from 3 and a.applied_payload->>'unit' is distinct from i.description)
                or(engine=3 and(select(n.unit_code,coalesce(n.pricing_status,'priced'))is distinct from(i.unit_code,i.pricing_status) from private.normalize_unit(a.applied_payload->>'unit')n))
                or a.applied_payload->'quantity' is distinct from to_jsonb(i.quantity)
                or(engine is distinct from 3 and coalesce(s.metadata->'estimate_item_mapping'->'hMo',a.applied_payload->'estimate_item_mapping'->'hMo') is distinct from to_jsonb(i.h_mo))
                or(engine=3 and case when i.quantity=0 then 0 else round((coalesce(s.metadata->'estimate_item_mapping'->>'hMo',a.applied_payload->'estimate_item_mapping'->>'hMo'))::numeric/i.quantity,4) end is distinct from i.h_mo_per_unit)
                or i.line_nature is distinct from expected_nature or i.product_id is not null or i.supply_type_id is not null
                or i.labor_role_id is distinct from (mapping->>'laborRoleId')::uuid
                or coalesce(i.h_mo_atelier,0)<>0 or coalesce(i.h_mo_chantier,0)<>0
                or i.labor_role_atelier_id is not null or i.labor_role_chantier_id is not null
              then state:='incompatible'; why:='Le parent technique diffère de la composition appliquée'; end if;
            end if;
          end if;
        end if;
      end if;
    end if;
  end if;
  return jsonb_build_object('linkId',l.id,'state',state,'fact',fact,'reason',why);
exception when invalid_text_representation or numeric_value_out_of_range or invalid_parameter_value then
  return jsonb_build_object('linkId',l.id,'state','incompatible','fact',null,'reason','Données techniques de la cible illisibles');
end $$;

-- Copied from 20261011233527; only `unit_code` and `pricing_status` are added, the two things the unit cell of an engine 3
-- line sets. Nothing stores this projection: the trigger compares a row before and after one write, so a longer
-- projection invalidates no recorded decision by itself.
create or replace function private.source_coverage_technical_row(table_name text,row_value jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare keys text[]; result jsonb; mapping jsonb;
begin
  if row_value is null then return null; end if;
  case table_name
  when 'estimate_items' then keys:=array['id','tenant_id','version_id','item_type','parent_id','title','description','quantity','h_mo','h_mo_atelier','h_mo_chantier','labor_role_id','labor_role_atelier_id','labor_role_chantier_id','product_id','supply_type_id','line_nature','unit_code','pricing_status'];
  when 'affaire_register_entries' then keys:=array['id','tenant_id','project_id','version_id','kind','text','status','scope_type','scope_id','is_active'];
  when 'estimate_source_coverage_dimensions' then keys:=array['id','tenant_id','project_id','kind','extent_note','extent_revision','archived'];
  when 'estimate_generated_ouvrage_candidates' then keys:=array['id','tenant_id','project_id','target_version_id','draft_id','resolution_status'];
  when 'estimate_generated_ouvrage_drafts' then keys:=array['id','tenant_id','project_id','target_version_id','status'];
  when 'estimate_generated_ouvrage_applications' then keys:=array['id','tenant_id','draft_id','candidate_id','target_version_id','estimate_item_id'];
  when 'estimate_generated_ouvrage_work_snapshots' then keys:=array['id','tenant_id','project_id','draft_id','parent_work_id','target_version_id','estimate_item_id'];
  else perform private.source_coverage_error('INVALID_INPUT'); end case;
  select coalesce(jsonb_object_agg(k,row_value->k),'{}') into result from unnest(keys)k;
  -- For an exception, its free reference/description IS its technical scope.
  -- A display-label correction on a project/lot/line is not a scope change.
  if table_name='affaire_register_entries' and row_value->>'scope_type'='exception' then
    result:=result||jsonb_build_object('scopeRef',row_value->'scope_ref','scopeLabel',row_value->'scope_label');
  end if;
  if table_name='estimate_generated_ouvrage_applications' then
    result:=result||jsonb_build_object('applied',jsonb_build_object('designation',row_value->'applied_payload'->'designation','unit',row_value->'applied_payload'->'unit','quantity',row_value->'applied_payload'->'quantity','lot_id',row_value->'applied_payload'->'lot_id'));
    mapping:=row_value->'applied_payload'->'estimate_item_mapping';
  elsif table_name='estimate_generated_ouvrage_work_snapshots' then
    result:=result||jsonb_build_object('applied',jsonb_build_object('designation',row_value->'metadata'->'applied_values'->'designation','unit',row_value->'metadata'->'applied_values'->'unit','quantity',row_value->'metadata'->'applied_values'->'quantity','lot_id',row_value->'metadata'->'applied_values'->'lot_id'),'components',(select coalesce(jsonb_agg(jsonb_build_object('id',c->'componentId','title',c->'designation','unit',c->'unit','quantity',c->'quantity','type',c->'costType','loss',c->'lossCoeffBp','yieldValue',c->'yieldValue','yieldUnit',c->'yieldUnit') order by c->>'componentId'),'[]') from jsonb_array_elements(row_value->'components')c));
    mapping:=row_value->'metadata'->'estimate_item_mapping';
  end if;
  if mapping is not null then result:=result||jsonb_build_object('mapping',jsonb_build_object('hours',mapping->'hMo','laborRole',mapping->'laborRoleId','mode',mapping->'mode')); end if;
  return result;
end $$;

-- Copied from 20261011233527; only the check of the recorded unit is added.
create or replace function private.source_coverage_requirement_dto(req uuid,detail boolean default false) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare q private.estimate_source_coverage_requirements%rowtype; r private.estimate_source_reviews%rowtype; d jsonb; f jsonb; validity text:='unreviewed'; reasons jsonb:='[]'; result jsonb;
begin
  select * into q from private.estimate_source_coverage_requirements where id=req; if not found then return null; end if;
  select * into r from private.estimate_source_reviews where id=q.review_id;
  select decision into d from private.estimate_source_coverage_events where id=q.last_decision_id;
  f:=private.source_coverage_facts(q.id);
  if d is not null then
    validity:='current';
    if (d->>'requirementRevision')::bigint<>q.revision then reasons:=reasons||'"Exigence modifiée depuis la décision"'::jsonb; end if;
    if (d->>'technicalRevision')::bigint<>q.technical_revision
      -- Before this migration, an engine 3 decision recorded the description as the unit, and a change of the unit or of
      -- the status raised no technical revision. It stays valid only if what it recorded names what the line shows now.
      or exists(select 1 from jsonb_array_elements(d->'facts'->'targets')reviewed join jsonb_array_elements(f->'targets')present on present->'linkId'=reviewed->'linkId'
        cross join lateral(select coalesce(reviewed->'fact'->'parent',reviewed->'fact')->>'unit' as was,coalesce(present->'fact'->'parent',present->'fact')->>'unit' as is_now)unit
        where jsonb_typeof(reviewed->'fact')='object' and jsonb_typeof(present->'fact')='object'
          and unit.was is distinct from unit.is_now and private.normalize_unit(unit.was) is distinct from private.normalize_unit(unit.is_now))
    then reasons:=reasons||'"Dépendance technique modifiée depuis la décision"'::jsonb; end if;
    if (d->>'referenceRevision')::bigint<>r.revision or (d->>'copyId')::uuid is distinct from r.active_copy_id then reasons:=reasons||'"Référence de revue remplacée"'::jsonb; end if;
    if exists(select 1 from jsonb_array_elements(f->'targets')x where x->>'state'<>'available') then reasons:=reasons||'"Prestation liée indisponible ou incompatible"'::jsonb; end if;
    if not private.source_coverage_scope_available(q,r) then reasons:=reasons||'"Périmètre archivé ou indisponible"'::jsonb; end if;
    if jsonb_array_length(reasons)>0 then validity:='needs_review'; end if;
  end if;
  result:=jsonb_build_object('id',q.id,'revision',q.revision,'technicalRevision',q.technical_revision,'prescription',q.prescription,'expectedService',q.expected_service,'scope',q.scope,'completeness',q.completeness,'completenessReason',q.completeness_reason,'archived',q.archived,'treatment',coalesce(d->>'treatment','unresolved'),'validity',validity,'reasons',reasons,'lastDecision',case when detail then d else d-'facts' end);
  if detail then result:=result||jsonb_build_object('citations',f->'citations','links',f->'links','targets',f->'targets'); end if;
  return result;
end $$;

revoke all on function private.source_coverage_line_fact(public.estimate_items),
  private.source_coverage_target(private.estimate_source_coverage_links,uuid,uuid,uuid,jsonb,uuid[]),
  private.source_coverage_technical_row(text,jsonb),private.source_coverage_requirement_dto(uuid,boolean)
  from public,anon,authenticated,service_role;
commit;
