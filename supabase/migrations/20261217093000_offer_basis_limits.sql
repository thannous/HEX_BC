begin;

create or replace function private.check_draft_offer_classification()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  limits_text text := replace(coalesce(new.exclusions, ''), E'\r\n', E'\n');
  lines text[];
  amount integer;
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

  -- Same prefix as splitBasis. A list of document names cannot satisfy a reservation.
  lines := string_to_array(limits_text, E'\n');
  amount := substring(lines[1] from '^Documents de référence du chiffrage [(]([1-9][0-9]{0,3})[)]$')::integer;
  if amount is not null and cardinality(lines) >= amount + 1
    and not exists (select from unnest(lines[2:amount+1]) entry where entry !~ '^• [^[:space:]].* · réf[.] [0-9a-f]{12}$')
  then
    limits_text := array_to_string(lines[amount+2:cardinality(lines)], E'\n');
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
