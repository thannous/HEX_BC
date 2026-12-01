-- TI-688: expand the audit's arrays once and match entries by line id before validating them.
-- The applied-state trigger still owns the locked job and consumes the same stored audit format.
begin;

create function private.takeoff_apply_override_lines_match(
  p_metadata jsonb,
  p_tenant_id uuid,
  p_blocked_ids uuid[]
)
returns boolean
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  blocked_ids jsonb := p_metadata -> 'blocked_item_ids';
  recorded_states jsonb := p_metadata -> 'blocked_items_state';
  forced_items jsonb := p_metadata -> 'forced_items';
  justifications jsonb := p_metadata -> 'forced_justifications';
  blocked_count integer := cardinality(p_blocked_ids);
  matched boolean;
begin
  if jsonb_typeof(blocked_ids) is distinct from 'array'
    or jsonb_typeof(recorded_states) is distinct from 'array'
    or jsonb_typeof(forced_items) is distinct from 'array' then
    return false;
  end if;
  if jsonb_array_length(blocked_ids) <> blocked_count
    or jsonb_array_length(recorded_states) <> blocked_count
    or jsonb_array_length(forced_items) <> blocked_count then
    return false;
  end if;
  -- The trigger collects UUIDs in order. Canonical UUID strings sort the same way in the C collation.
  if (select array_agg(entry.id order by entry.id collate "C")
      from jsonb_array_elements_text(blocked_ids) as entry(id)) is distinct from p_blocked_ids::text[] then
    return false;
  end if;

  with blocked as materialized (
    select item.id::text as id, item as row
    from public.takeoff_items as item
    where item.tenant_id = p_tenant_id and item.id = any(p_blocked_ids)
  ), states as materialized (
    select blocked.id, blocked.row, state.value
    from jsonb_array_elements(recorded_states) as state(value)
    join blocked on blocked.id = state.value ->> 'item_id'
  ), reasons as materialized (
    select blocked.id, blocked.row, forced.value
    from jsonb_array_elements(forced_items) as forced(value)
    join blocked on blocked.id = forced.value ->> 'item_id'
  )
  select (select count(distinct states.id) from states
      where public.takeoff_apply_override_state_holds(states.value, states.row)) = blocked_count
    and (select count(distinct reasons.id) from reasons
      where private.takeoff_apply_forced_item_valid(reasons.value, reasons.row, justifications)) = blocked_count
    into matched;
  return matched;
end;
$$;

revoke all on function private.takeoff_apply_override_lines_match(jsonb, uuid, uuid[])
  from public, anon, authenticated, service_role;

create or replace function public.enforce_takeoff_apply_security()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  caller_id uuid := (select auth.uid());
  configured_threshold text;
  low_confidence_threshold numeric;
  blocked_ids uuid[] := '{}'::uuid[];
  blocked_items_count integer := 0;
  has_valid_override boolean := false;
  override_audit_id uuid;
  -- Lot 4: a job read against the affaire's list.
  item_list_job boolean;
begin
  if new.status = 'applied' and old.status is distinct from new.status then
    -- Lot 4: under the service role, the send by item names its acting member in the door of this transaction, which
    -- only it writes; any other caller without a session is refused as before.
    if caller_id is null then
      select checked.actor_id into caller_id from private.takeoff_item_send_checks as checked
      where checked.job_id = new.id and checked.xact = pg_catalog.pg_current_xact_id();
    end if;
    if caller_id is null then
      raise exception 'TAKEOFF_APPLY_AUTH_REQUIRED' using errcode = 'P0001';
    end if;

    perform pg_advisory_xact_lock(
      hashtextextended('takeoff-job:' || new.id::text, 0)
    );

    if not exists (
      select 1
      from public.draft_locks dl
      where dl.version_id = new.estimate_version_id
        and dl.tenant_id = new.tenant_id
        and dl.user_id = caller_id
        and dl.expires_at > clock_timestamp()
    ) then
      raise exception 'TAKEOFF_APPLY_LOCK_REQUIRED' using errcode = 'P0001';
    end if;

    select ff.value
      into configured_threshold
    from public.feature_flags ff
    where ff.tenant_id = new.tenant_id
      and ff.flag_key = 'TAKEOFF_LOW_CONFIDENCE_THRESHOLD'
      and ff.enabled = true
    limit 1;

    -- TI-677: read as the TS guard reads it (parseLowConfidenceThreshold), so both block the same lines and an
    -- admin override's audit carries this exact value.
    low_confidence_threshold := public.takeoff_low_confidence_threshold(configured_threshold);

    -- Lot 4: a job read against the list enters the estimate by its send by item, whose parts name the rows it brought
    -- (each verified by its acceptance); the rows of the items it left out never enter it and are not judged here.
    item_list_job := exists (select 1 from public.takeoff_launch_requests as request_row
      where request_row.id = new.launch_request_id and request_row.item_list_revision_id is not null);
    -- Lot 4: a version fed item by item (a live target of a send by item) receives no other takeoff. Today's writers do
    -- not read the pages and the parts of a send by item: they would count a page twice, or compose a DPGF line it fed
    -- without them. Every path that applies a takeoff job to a version passes here (today's send of a grouped analysis,
    -- of one plan or outside a request, the application of a job launched on a version, its DPGF composition): it is
    -- refused, nothing written. A target counts with or without its line: a writer that deleted the fed lines first in
    -- this transaction (« Remplacer la section ») left their targets without a line but with their live parts, and the
    -- refusal rolls the deletion back. A version no send by item fed is judged exactly as before.
    if not item_list_job and exists (select 1 from public.takeoff_item_send_targets as target
        where target.version_id = new.estimate_version_id and (target.estimate_item_id is not null
          or exists (select 1 from public.takeoff_item_send_parts as part where part.target_id = target.id and part.state = 'live'))) then
      raise exception 'TAKEOFF_APPLY_ITEM_SEND_VERSION' using errcode = 'P0001',
        detail = pg_catalog.jsonb_build_object('reason', 'item_send_version')::text;
    end if;

    select coalesce(array_agg(ti.id order by ti.id), '{}'::uuid[])
      into blocked_ids
    from public.takeoff_items ti
    where ti.job_id = new.id
      and ti.tenant_id = new.tenant_id
      and ti.is_excluded = false
      and (not item_list_job or ti.id in (select sent.id from public.takeoff_item_send_parts as part
        cross join lateral pg_catalog.unnest(part.takeoff_item_ids) as sent(id)
        where part.job_id = new.id and part.tenant_id = new.tenant_id and part.state = 'live'))
      and (
        (
          new.level = 'C'
          and (
            (
              ti.is_verified = false
              and (
                false -- TI-681: confidence recommends review, never blocks application.
              )
            )
            or nullif(btrim(ti.evidence), '') is null
            or ti.source_page is null
            or ti.source_page < 1
          )
        )
        or public.takeoff_item_rule_blocked(ti.rule_results, ti.rules_stale, ti.is_verified)
      );
    blocked_items_count := cardinality(blocked_ids);

    if blocked_items_count > 0 then
      if (select public.has_tenant_role(
        new.tenant_id,
        array['admin'::public.tenant_role]
      )) then
        select al.id
          into override_audit_id
        from public.audit_logs al
        where al.action = 'takeoff.apply.override'
          and al.table_name = 'takeoff_jobs'
          and al.record_id = new.id
          and al.estimate_version_id = new.estimate_version_id
          and al.tenant_id = new.tenant_id
          and al.user_id = caller_id
          and al.created_at >= statement_timestamp() - interval '15 minutes'
          and al.created_at <= statement_timestamp() + interval '5 seconds'
          and al.after_data ->> 'action' = 'takeoff.apply.override'
          and al.after_data ->> 'job_id' = new.id::text
          and al.after_data ->> 'tenant_id' = new.tenant_id::text
          and al.after_data ->> 'user_id' = caller_id::text
          and coalesce(
            al.after_data -> 'metadata' ->> 'blocked_items_count',
            ''
          ) ~ '^[0-9]+$'
          and (
            al.after_data -> 'metadata' ->> 'blocked_items_count'
          )::integer = blocked_items_count
          and coalesce(
            al.after_data -> 'metadata' ->> 'threshold',
            ''
          ) ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$'
          and (
            al.after_data -> 'metadata' ->> 'threshold'
          )::numeric = low_confidence_threshold
          -- TI-686 D10 (H7, H10): no job-level justification any more (an audit that keeps one is the former format,
          -- refused); each justification stored once, of 10 to 500 characters once its blanks are trimmed (the TS
          -- noteText rule).
          and not (al.after_data -> 'metadata' ? 'justification')
          and jsonb_typeof(al.after_data -> 'metadata' -> 'forced_justifications') = 'array'
          and jsonb_array_length(
            case when jsonb_typeof(al.after_data -> 'metadata' -> 'forced_justifications') = 'array'
              then al.after_data -> 'metadata' -> 'forced_justifications' else '[]'::jsonb end
          ) > 0
          and not exists (
            select 1
            from jsonb_array_elements(
              case when jsonb_typeof(al.after_data -> 'metadata' -> 'forced_justifications') = 'array'
                then al.after_data -> 'metadata' -> 'forced_justifications' else '[]'::jsonb end
            ) as justification(value)
            where jsonb_typeof(justification.value) is distinct from 'string'
              or char_length(regexp_replace(justification.value #>> '{}', '^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$', '', 'g'))
                not between 10 and 500
          )
          and private.takeoff_apply_override_lines_match(
            al.after_data -> 'metadata', new.tenant_id, blocked_ids
          )
          and not exists (
            select 1
            from public.takeoff_apply_override_consumptions consumed
            where consumed.audit_log_id = al.id
          )
        order by al.created_at desc, al.id desc
        limit 1;

        has_valid_override := override_audit_id is not null;
      end if;

      if not has_valid_override then
        raise exception 'TAKEOFF_APPLY_GUARD_FAILED' using errcode = 'P0001';
      end if;

      insert into public.takeoff_apply_override_consumptions (
        audit_log_id,
        tenant_id,
        job_id,
        estimate_version_id,
        user_id
      )
      values (
        override_audit_id,
        new.tenant_id,
        new.id,
        new.estimate_version_id,
        caller_id
      );
    end if;
  end if;

  return new;
end;
$$;
revoke all on function public.enforce_takeoff_apply_security()
  from public, anon, authenticated, service_role;

commit;
