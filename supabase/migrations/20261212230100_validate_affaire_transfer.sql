-- The UPDATE already compares the previous owner. Validate and lock the
-- recipient in the same transaction so a concurrent role change cannot
-- invalidate the earlier selection. Do not copy any privileges or source rows.
create function private.check_affaire_transfer_recipient()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  perform 1 from public.tenant_memberships m
    where m.tenant_id = new.tenant_id and m.user_id = new.user_id
      and m.role in ('admin','engineer')
    for share;
  if not found then
    raise exception using errcode = '23503', message = 'AFFAIRE_RECIPIENT_UNAVAILABLE';
  end if;
  return new;
end;
$$;
revoke all on function private.check_affaire_transfer_recipient() from public, anon, authenticated;
create trigger validate_affaire_transfer_recipient
  before update of user_id on public.estimate_projects
  for each row when (old.user_id is distinct from new.user_id and current_user = 'authenticated')
  execute function private.check_affaire_transfer_recipient();
