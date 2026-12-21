begin;
set local lock_timeout = '5s';

-- Existing notes remain internal. Only explicitly entered pricing notes are brief inputs.
create table public.affaire_pricing_notes (
  tenant_id uuid not null,
  project_id uuid not null,
  body text not null check (char_length(body) <= 20000),
  revision uuid not null default gen_random_uuid(),
  primary key (tenant_id, project_id),
  foreign key (tenant_id, project_id) references public.estimate_projects (tenant_id, id) on delete cascade
);
alter table public.affaire_pricing_notes enable row level security;
revoke all on public.affaire_pricing_notes from public, anon, authenticated;
grant select, insert (tenant_id, project_id, body), update (body) on public.affaire_pricing_notes to authenticated;

-- Both paths use the parent project's RLS, including the active role's opening scope.
create policy read_affaire_pricing_notes on public.affaire_pricing_notes for select to authenticated using (
  tenant_id = (select public.current_tenant_id()) and exists (
    select 1 from public.estimate_projects p
    where (p.tenant_id, p.id) = (affaire_pricing_notes.tenant_id, affaire_pricing_notes.project_id)
      and not p.is_archived
  )
);

-- The fiche can be delegated independently of estimate writes. Only the original
-- role defaults apply when the tenant has never configured a policy.
create policy edit_affaire_pricing_notes on public.affaire_pricing_notes for all to authenticated using (
  tenant_id = (select public.current_tenant_id()) and exists (
    select 1 from public.estimate_projects p
    join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = (select auth.uid())
    where (p.tenant_id, p.id) = (affaire_pricing_notes.tenant_id, affaire_pricing_notes.project_id)
      and not p.is_archived
      and case
        when private.affaire_rights(p.tenant_id) is null then
          m.role = 'admin' or (m.role = 'engineer' and p.user_id = m.user_id)
        when private.affaire_rights(p.tenant_id) ->> 'edit' = 'all' then true
        when private.affaire_rights(p.tenant_id) ->> 'edit' = 'own' then p.user_id = m.user_id
        else false
      end
  )
);

create trigger rotate_affaire_pricing_notes_revision before update on public.affaire_pricing_notes
  for each row when (old.body is distinct from new.body)
  execute function private.rotate_affaire_notes_revision();

-- Explicit use of pricing notes opts historical projects into the same manual
-- brief workflow as a new deposit. Never enroll on a read or an empty insert.
create function private.require_brief_for_pricing_notes() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from private.affaire_intake_contracts
    where project_id = new.project_id and requires_validated_documents) then return null; end if;
  -- Same ordering as enter_intake_launch_contract: serialize the transition
  -- from legacy with confirmation before requiring a new manual publication.
  perform 1 from public.affaire_briefs where project_id = new.project_id for update;
  perform private.lock_affaire_intake_analysis(new.project_id);
  insert into private.affaire_intake_contracts (project_id, requires_validated_documents)
  values (new.project_id, true)
  on conflict (project_id) do update set requires_validated_documents = true
    where not affaire_intake_contracts.requires_validated_documents;
  return null;
end;
$$;
revoke all on function private.require_brief_for_pricing_notes() from public, anon, authenticated, service_role;
create trigger require_brief_for_pricing_notes after insert or update of body on public.affaire_pricing_notes
  for each row when (new.body ~ '[^[:space:]]')
  execute function private.require_brief_for_pricing_notes();

-- Keep the existing service-only snapshot and its locks. An absent/empty note
-- must not invalidate an existing receipt. Publications lock the project (new
-- FK references) and the pricing row (edits, including clearing the note).
create or replace function public.read_affaire_intake_brief_inputs(p_project_id uuid,p_lock_inputs boolean default false) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare base jsonb; inputs jsonb; pricing public.affaire_pricing_notes%rowtype;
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
  return inputs || jsonb_build_object('revision',encode(sha256(convert_to(inputs::text,'UTF8')),'hex'),'brief_updated_at',base->'brief_updated_at');
exception when lock_not_available then
  raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode='40001';
end;
$$;
revoke all on function public.read_affaire_intake_brief_inputs(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.read_affaire_intake_brief_inputs(uuid,boolean) to service_role;

-- A worker from before this migration can still echo the new input digest
-- while discarding the new field. Reject such a publication atomically.
create function private.check_pricing_notes_receipt() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.affaire_pricing_notes n
    where (n.tenant_id,n.project_id) = (new.tenant_id,new.project_id)
      and n.body ~ '[^[:space:]]'
      and (new.generation_metadata #>> '{pricing_notes_receipt,revision}' is distinct from n.revision::text
        or jsonb_typeof(new.generation_metadata #> '{pricing_notes_receipt,analyzed}') is distinct from 'boolean')
  ) then
    raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode = '40001';
  end if;
  return null;
end;
$$;
revoke all on function private.check_pricing_notes_receipt() from public, anon, authenticated, service_role;
create trigger check_pricing_notes_receipt after insert or update of last_generated_at on public.affaire_briefs
  for each row when (new.generation_metadata ? 'input_revision')
  execute function private.check_pricing_notes_receipt();

commit;
