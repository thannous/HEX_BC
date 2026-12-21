-- A failed independent reading locks only its measured line. Keep the original
-- evidence, amounts and rule inputs. No historical line is changed.
create function private.takeoff_hold_interrupted_control() returns trigger
language plpgsql set search_path = '' as $$
declare
  hold constant text := 'Contrôle indépendant à reprendre sur cet ouvrage.';
begin
  if tg_op = 'INSERT' then
    if new.metadata ? 'interrupted_control' then
      new.is_excluded := true;
      new.exclusion_reason := hold;
      new.metadata := new.metadata - 'arrival_review';
    end if;
    return new;
  end if;
  if not (old.metadata ? 'interrupted_control') then
    return new;
  end if;
  -- The normal review RPC has already validated the actor, entry and timestamp.
  -- A bulk inclusion, verification or automatic choice is never a human recount.
  if (new.is_verified and (old.is_excluded or new.is_excluded)) or (not new.is_excluded and (
    new.quantity_entered_by is null or new.quantity_entry_category is null or new.quantity_entry_category = 'hypothesis'
    or char_length(regexp_replace(coalesce(new.quantity_entry_note, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g')) < 10
    or ((old.is_excluded or row(new.quantity, new.unit, new.source_page, new.designation)
         is distinct from row(old.quantity, old.unit, old.source_page, old.designation))
      and (new.quantity_entered_by is distinct from auth.uid() or new.quantity_entered_at is not distinct from old.quantity_entered_at))
  )) then
    raise exception 'TAKEOFF_CONTROL_REQUIRED' using errcode = '22023';
  end if;
  if old.exclusion_reason = hold and new.is_excluded and new.exclusion_reason is distinct from hold
      and (auth.uid() is null or char_length(regexp_replace(coalesce(new.exclusion_reason, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g')) < 10) then
    raise exception 'TAKEOFF_CONTROL_REQUIRED' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function private.takeoff_hold_interrupted_control() from public, anon, authenticated, service_role;

-- Run after the ordinary arrival and hypothesis triggers.
create trigger zz_takeoff_control_hold before insert or update
on public.takeoff_items for each row execute function private.takeoff_hold_interrupted_control();

create index takeoff_items_interrupted_control_idx on public.takeoff_items (tenant_id, id)
where is_excluded and exclusion_reason = 'Contrôle indépendant à reprendre sur cet ouvrage.';

-- Applying a job seals the review. Do not lose the ability to decide the
-- last held line or send an unverified correction, including via an override.
create function private.takeoff_check_control_before_seal() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (
    select 1 from public.takeoff_items i
    where i.tenant_id = old.tenant_id and i.job_id = old.id and i.metadata ? 'interrupted_control'
      and ((i.is_excluded and i.exclusion_reason = 'Contrôle indépendant à reprendre sur cet ouvrage.')
        or (not i.is_excluded and not i.is_verified))
  ) then
    raise exception 'TAKEOFF_CONTROL_PENDING' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function private.takeoff_check_control_before_seal() from public, anon, authenticated, service_role;
create trigger takeoff_control_before_seal before update of status on public.takeoff_jobs
for each row when (new.status = 'applied' and old.status is distinct from new.status)
execute function private.takeoff_check_control_before_seal();

-- A missing list answer belongs to one item on one logical plan. The same
-- item on two plans can therefore have two independent decisions. Return only
-- current, undecided answers, even beyond the activity history window.
create index takeoff_item_answers_interrupted_idx on public.takeoff_item_answers (tenant_id, id)
where outcome = 'uncertain' and reasons @> '[{"by":"worker","code":"AMBIGUOUS_INDICATION"}]'::jsonb;

create view public.takeoff_poste_holds with (security_invoker = true) as
select p.tenant_id, p.user_id, p.id as project_id, p.name, a.id, a.item_id, a.job_id,
       a.plan_logical_id, l.label as designation,
       case when a.reasons @> '[{"by":"worker","code":"AMBIGUOUS_INDICATION","text":"Lecture partielle de cet ouvrage."}]'::jsonb
            then 'Lecture partielle de cet ouvrage.' else 'Aucune réponse exploitable pour cet ouvrage.' end as reason
from public.takeoff_item_answers a
join public.estimate_projects p on p.tenant_id = a.tenant_id and p.id = a.project_id
join public.takeoff_jobs j on j.id = a.job_id and j.tenant_id = p.tenant_id and j.project_id = p.id
join public.takeoff_list_revision_entries l on l.item_id = a.item_id and l.revision_id = (
  select r.id from public.takeoff_list_revisions r
  where r.tenant_id = a.tenant_id and r.project_id = a.project_id order by r.revision desc limit 1
)
where not p.is_archived and j.status = 'completed' and a.outcome = 'uncertain'
  and a.reasons @> '[{"by":"worker","code":"AMBIGUOUS_INDICATION"}]'::jsonb
  and (a.reasons @> '[{"by":"worker","code":"AMBIGUOUS_INDICATION","text":"Lecture partielle de cet ouvrage."}]'::jsonb
    or a.reasons @> '[{"by":"worker","code":"AMBIGUOUS_INDICATION","text":"Aucune réponse exploitable pour cet ouvrage."}]'::jsonb)
  and not exists (select 1 from public.takeoff_item_answers n where n.replaces_answer_id = a.id)
  and not exists (select 1 from public.takeoff_item_answer_decisions d where d.answer_id = a.id and d.kind <> 'none')
  and not exists (select 1 from public.takeoff_item_entries e
    where e.tenant_id = a.tenant_id and e.project_id = a.project_id and e.item_id = a.item_id
    and (e.plan_logical_id = a.plan_logical_id or e.plan_logical_id is null));
revoke all on public.takeoff_poste_holds from public, anon, authenticated, service_role;
grant select on public.takeoff_poste_holds to authenticated;
