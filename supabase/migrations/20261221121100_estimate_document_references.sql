begin;

-- Keep the existing immutable offer snapshot and the 5,000 character limit
-- for prose. Only the counted document list gets its own storage budget.
create function private.estimate_offer_limits(value text)
returns text language plpgsql immutable strict set search_path = '' as $$
declare
  lines text[];
  n integer;
begin
  if value not like 'Documents de référence du chiffrage (%' then return value; end if;
  lines := string_to_array(replace(value, E'\r\n', E'\n'), E'\n');
  n := substring(lines[1] from '^Documents de référence du chiffrage \(([1-9][0-9]{0,5})\)$')::integer;
  if n is null or n >= cardinality(lines) then return value; end if;
  for i in 2..n+1 loop
    if lines[i] !~ '^• ([^[:space:]].* · réf|.+ · Indice [^·]{1,64} · Date [0-9]{2}/[0-9]{2}/[0-9]{4} · doc)[.] [0-9a-f]{12}$' then return value; end if;
  end loop;
  if lines[n+2] = '' then n := n+1; end if;
  return array_to_string(lines[n+2:], E'\n');
end;
$$;

-- The constraint is shared by direct writes, new versions and the settings RPC.
alter table public.estimate_versions
  drop constraint estimate_versions_exclusions_length_check,
  add constraint estimate_versions_exclusions_length_check
    check (char_length(exclusions) <= 2000000 and char_length(private.estimate_offer_limits(exclusions)) <= 5000);

-- Remove only the obsolete duplicate size test, preserving the current
-- atomic writer, its permissions, locks, revision checks and calculations.
do $$
declare
  writer text := pg_get_functiondef(
    'public.save_estimate_settings_atomic(uuid,uuid,uuid,timestamptz,bigint,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure);
  old_check text := $old$or p_settings_patch ? 'exclusions' and char_length(p_settings_patch->>'exclusions')>5000$old$;
begin
  if cardinality(string_to_array(writer, old_check)) <> 2 then
    raise exception 'Unexpected estimate settings writer';
  end if;
  execute replace(writer, old_check, '');
end;
$$;

create or replace function private.check_draft_offer_classification()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  limits_text text := private.estimate_offer_limits(coalesce(new.exclusions, ''));
  blocked_line_id uuid;
  reason text;
begin
  select item.id, problem.reason into blocked_line_id, reason
  from public.estimate_items as item
  cross join lateral (select private.offer_line_classification_error(item) as reason) as problem
  where item.tenant_id = new.tenant_id and item.version_id = new.id and item.item_type = 'line'
    and problem.reason is not null
  limit 1;
  if found then
    raise check_violation using message = 'ESTIMATE_OFFER_CLASSIFICATION_REQUIRED',
      detail = jsonb_build_object('item_id', blocked_line_id, 'reason', reason)::text;
  end if;

  if lower(regexp_replace(normalize(limits_text, NFD), '[^[:alnum:]]', '', 'g')) in ('', 'neant')
    and exists (
      select 1 from public.estimate_items as item
      where item.tenant_id = new.tenant_id and item.version_id = new.id and item.item_type = 'line'
        and item.offer_choice->>'kind' in ('reserve', 'provisional_quantity')
    )
  then
    raise check_violation using message = 'ESTIMATE_OFFER_LIMITS_REQUIRED';
  end if;
  return new;
end;
$$;
revoke all on function private.check_draft_offer_classification() from public, anon, authenticated, service_role;

commit;
