-- A single pointer per project. Neither analysis nor reprioritizing a CCTP writes it.
alter table private.affaire_intake_contracts
  add column request_document_id uuid references public.affaire_intake_documents(id) on delete set null;

create function public.read_intake_request_document(p_project_id uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select d.id from private.affaire_intake_contracts c
  join public.affaire_intake_documents d on d.id=c.request_document_id and d.project_id=c.project_id
  where c.project_id=p_project_id and d.upload_status='uploaded'
    and d.deleted_at is null and d.deletion_token is null
$$;
revoke all on function public.read_intake_request_document(uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_intake_request_document(uuid) to service_role;

-- Server action checks the member's policy first. Lock the same project as
-- publication, then compare the choice displayed before replacing or clearing it.
create function public.set_intake_request_document(p_project_id uuid, p_tenant_id uuid, p_actor_id uuid,
  p_expected_id uuid default null, p_document_id uuid default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.estimate_projects where id=p_project_id and tenant_id=p_tenant_id for update nowait;
  if not found or not public.intake_payer_can_write(p_actor_id,p_tenant_id,p_project_id) then return false; end if;
  perform 1 from public.affaire_briefs where project_id=p_project_id for update nowait;
  perform private.lock_affaire_intake_analysis(p_project_id);
  perform 1 from public.affaire_intake_documents where project_id=p_project_id
    and id in (p_expected_id,p_document_id) order by id for share nowait;
  if public.read_intake_request_document(p_project_id) is distinct from p_expected_id then return false; end if;
  if p_document_id is not null and not exists (
    select 1 from public.affaire_intake_documents where id=p_document_id and project_id=p_project_id
      and tenant_id=p_tenant_id and upload_status='uploaded' and deleted_at is null and deletion_token is null
  ) then return false; end if;
  if p_document_id is not distinct from p_expected_id then return true; end if;
  if exists (select 1 from public.affaire_intake_uploads where project_id=p_project_id
    and status in ('launch_queued','launch_processing','queued','processing')) then return false; end if;
  perform 1 from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id
    where m.user_id=p_actor_id for share of m,t nowait;
  if not public.intake_payer_can_write(p_actor_id,p_tenant_id,p_project_id) then return false; end if;
  insert into private.affaire_intake_contracts(project_id,requires_validated_documents,request_document_id)
    values(p_project_id,true,p_document_id)
    on conflict(project_id) do update set requires_validated_documents=true, request_document_id=excluded.request_document_id;
  return true;
exception when lock_not_available then return false;
end;
$$;
revoke all on function public.set_intake_request_document(uuid,uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.set_intake_request_document(uuid,uuid,uuid,uuid,uuid) to service_role;

CREATE OR REPLACE FUNCTION public.read_affaire_intake_brief_inputs(p_project_id uuid, p_lock_inputs boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare decisions jsonb; base jsonb; inputs jsonb; pricing public.affaire_pricing_notes%rowtype;
begin
  if not private.intake_current_brief_enforced(p_project_id) then
    return private.read_affaire_intake_brief_inputs(p_project_id,p_lock_inputs);
  end if;
  if p_lock_inputs then
    perform 1 from public.affaire_briefs where project_id=p_project_id for share nowait;
  end if;
  base:=private.read_affaire_intake_brief_inputs(p_project_id,p_lock_inputs);
  if p_lock_inputs then
    perform 1 from storage.objects o join public.plan_files f on o.bucket_id='plan-files' and o.name=f.file_path
      join public.plan_sets s on s.id=f.plan_set_id where s.project_id=p_project_id order by o.id for share of o nowait;
    -- A managed Storage upgrade could replace the table and its custom triggers.
    -- Never certify an active dossier without the original-restoration fence.
    if not exists(select 1 from pg_catalog.pg_trigger where tgrelid='storage.objects'::regclass
      and tgname='lock_intake_plan_original' and tgfoid=to_regprocedure('private.lock_intake_plan_original()')
      and tgenabled in ('O','A')) then
      raise exception 'INTAKE_STORAGE_GUARD_UNAVAILABLE' using errcode='55000';
    end if;
  end if;
  inputs:=(base-'revision'-'brief_updated_at') || jsonb_strip_nulls(jsonb_build_object(
    'request_document_id',public.read_intake_request_document(p_project_id),
    'available_plans',private.intake_available_plans(p_project_id,(select tenant_id from public.estimate_projects where id=p_project_id)),
    'plan_decisions',(select nullif(count(*),0) from public.affaire_intake_events e where e.project_id=p_project_id
      and e.event_type='brief.updated' and e.reason='plans.marked_received')));
  if p_lock_inputs then
    perform 1 from public.affaire_pricing_notes where project_id=p_project_id for share nowait;
  end if;
  select n.* into pricing from public.affaire_pricing_notes n
    join public.estimate_projects p on (p.tenant_id,p.id)=(n.tenant_id,n.project_id)
    where n.project_id=p_project_id;
  if pricing.body ~ '[^[:space:]]' then
    inputs:=inputs || jsonb_build_object('pricing_notes',pricing.body,'pricing_notes_revision',pricing.revision);
  end if;
  if p_lock_inputs then
    perform 1 from public.affaire_register_entries
      where project_id=p_project_id and scope_type='project' and version_id is null
      order by id for share nowait;
  end if;
  decisions:=private.brief_decision_inputs(p_project_id);
  if decisions is not null then
    inputs:=inputs || jsonb_build_object('register_decisions',decisions);
  end if;
  return inputs || jsonb_build_object('revision',encode(sha256(convert_to(inputs::text,'UTF8')),'hex'),'brief_updated_at',base->'brief_updated_at');
exception when lock_not_available then
  raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode='40001';
end;
$function$;

REVOKE ALL ON FUNCTION public.read_affaire_intake_brief_inputs(uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_affaire_intake_brief_inputs(uuid,boolean) TO service_role;
