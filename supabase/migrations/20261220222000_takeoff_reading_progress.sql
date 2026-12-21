-- Transient, non-authoritative stage of the current attempt. No plan, credentials, lease or provider text.
begin;

alter table public.takeoff_jobs add column reading_progress jsonb;

create function private.guard_takeoff_reading_progress() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.status <> 'processing'
      or new.processing_lease_token is distinct from old.processing_lease_token then
    new.reading_progress := null;
  elsif new.reading_progress is distinct from old.reading_progress then
    if current_user <> 'service_role' or new.processing_lease_token is null
       or new.processing_lease_expires_at is null or new.processing_lease_expires_at <= pg_catalog.clock_timestamp() then
      raise insufficient_privilege using message = 'Live takeoff lease required';
    end if;
    if (pg_catalog.jsonb_typeof(new.reading_progress) = 'object'
        and new.reading_progress - 'stage' - 'part' - 'total' = '{}'::jsonb
        and new.reading_progress->>'stage' in ('preparing', 'measuring', 'checking', 'consolidating')
        and (not (new.reading_progress ?| array['part','total'])
          or (new.reading_progress->>'part' ~ '^[1-9][0-9]{0,5}$'
            and new.reading_progress->>'total' ~ '^[1-9][0-9]{0,5}$'
            and (new.reading_progress->>'part')::int <= (new.reading_progress->>'total')::int))) is not true then
      raise check_violation using message = 'Invalid takeoff progress';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_takeoff_reading_progress() from public, anon, authenticated;
create trigger guard_takeoff_reading_progress
before insert or update of status, processing_lease_token, reading_progress on public.takeoff_jobs
for each row execute function private.guard_takeoff_reading_progress();

commit;
