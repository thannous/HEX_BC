-- New estimates and settings use the current calculation engine. Keep historical
-- versions and their issued amounts as stored. Prevent application access and
-- refuse deletion of a retired version, including by cascading project deletes.
begin;
set local lock_timeout = '2s';

do $migration$
declare
  definition text := pg_catalog.pg_get_functiondef(
    'public.persist_estimate_creation_atomic(uuid,uuid,uuid,jsonb,jsonb,jsonb,uuid)'::regprocedure);
  edit record;
begin
  for edit in select * from (values
      (1, $old$  policy_engine smallint;
  creates_v3 boolean;
$old$, $new$$new$),
      (1, $old$    or coalesce(
      (p_version_payload->>'calc_engine_version')::smallint,
      2
    ) not in (1, 2, 3)
$old$, $new$$new$),
      (1, $old$  -- Lot 2, sub-lot 2.5 (D3): the engine is decided by the tenant policy, never by the
  -- client, which only states the engine its projections expect (absent = 2).
$old$, $new$  if p_version_payload->>'calc_engine_version' is distinct from '3' then
    raise exception using errcode = '40001', message = 'ESTIMATE_CALC_POLICY_CONTEXT_CHANGED';
  end if;

  -- Coefficients and rates are still read under the tenant settings lock.
$new$),
      (1, $old$  policy_engine := coalesce(policy_row.new_estimate_calc_engine, 3);
  if coalesce((p_version_payload->>'calc_engine_version')::smallint, 2) <> policy_engine then
    raise exception using
      errcode = '40001',
      message = 'ESTIMATE_CALC_POLICY_CONTEXT_CHANGED';
  end if;
  creates_v3 := policy_engine = 3;

  if not creates_v3
    and exists (
      select 1
      from jsonb_each(p_version_payload) entry
      where entry.key in (
          'sale_coefficient_fo', 'sale_coefficient_mo', 'gross_ht_cents',
          'discount_applied_cents', 'commercial_rounding_cents'
        )
        and entry.value <> 'null'::jsonb
    )
  then
    raise exception using
      errcode = '22023',
      message = 'ESTIMATE_VERSION_PAYLOAD_INVALID';
  end if;

$old$, $new$
$new$),
      (1, $old$  if creates_v3 and ($old$, $new$  if ($new$),
      (1, $old$case when creates_v3 then 'canonical_v3' else 'canonical_v2' end$old$, $new$'canonical_v3'$new$),
      (1, $old$    policy_engine,$old$, $new$    3,$new$),
      (2, $old$    case when creates_v3 then coalesce(
$old$, $new$    coalesce(
$new$),
      (2, $old$    ) end,
$old$, $new$    ),
$new$),
      (1, $old$    case when creates_v3 then (p_version_payload->>'gross_ht_cents')::integer end,
    case when creates_v3 then (p_version_payload->>'discount_applied_cents')::integer end,
    case when creates_v3 then (p_version_payload->>'commercial_rounding_cents')::integer end$old$, $new$    (p_version_payload->>'gross_ht_cents')::integer,
    (p_version_payload->>'discount_applied_cents')::integer,
    (p_version_payload->>'commercial_rounding_cents')::integer$new$),
      (1, $old$  if creates_v3 then
    perform pg_catalog.set_config(
      'miaouffrage.estimate_v3_writer',
      version_row.id::text,
      true
    );
  end if;
$old$, $new$  perform pg_catalog.set_config(
    'miaouffrage.estimate_v3_writer',
    version_row.id::text,
    true
  );
$new$),
      (1, $old$  if creates_v3 then
    perform public.estimate_v3_assert_draft_for_writer(version_row.id);
    perform pg_catalog.set_config(
      'miaouffrage.estimate_v3_writer',
      previous_v3_writer,
      true
    );
  end if;
$old$, $new$  perform public.estimate_v3_assert_draft_for_writer(version_row.id);
  perform pg_catalog.set_config(
    'miaouffrage.estimate_v3_writer',
    previous_v3_writer,
    true
  );
$new$)
  ) as patches(expected, old_text, new_text) loop
    if pg_catalog.cardinality(pg_catalog.string_to_array(definition, edit.old_text)) <> edit.expected + 1 then
      raise exception 'Unexpected estimate creation writer';
    end if;
    definition := pg_catalog.replace(definition, edit.old_text, edit.new_text);
  end loop;
  execute definition;
end
$migration$;

do $migration$
declare
  policy_writer text := pg_catalog.pg_get_functiondef(
    'public.set_tenant_calc_policy(uuid,smallint,numeric,numeric,integer[],text,uuid)'::regprocedure);
  defaults_writer text := pg_catalog.pg_get_functiondef(
    'public.set_tenant_calc_defaults(uuid,numeric,numeric,integer[],text)'::regprocedure);
  former_policy text := 'p_new_estimate_calc_engine not in (2, 3)';
  former_default text := 'coalesce(current_engine, 3::smallint)';
  read_engine text := $old$  select policy.new_estimate_calc_engine
    into current_engine
  from public.tenant_calc_policies policy
  where policy.tenant_id = p_tenant_id
  for update;

$old$;
begin
  if pg_catalog.cardinality(pg_catalog.string_to_array(policy_writer, former_policy)) <> 2
    or pg_catalog.cardinality(pg_catalog.string_to_array(defaults_writer, former_default)) <> 2
    or pg_catalog.cardinality(pg_catalog.string_to_array(defaults_writer, read_engine)) <> 2
    or pg_catalog.cardinality(pg_catalog.string_to_array(defaults_writer, '  current_engine smallint;' || chr(10))) <> 2 then
    raise exception 'Unexpected estimate calculation settings writers';
  end if;
  execute pg_catalog.replace(policy_writer, former_policy, 'p_new_estimate_calc_engine is distinct from 3');
  defaults_writer := pg_catalog.replace(defaults_writer, read_engine, '');
  defaults_writer := pg_catalog.replace(defaults_writer, '  current_engine smallint;' || chr(10), '');
  execute pg_catalog.replace(defaults_writer, former_default, '3::smallint');
end
$migration$;

do $migration$
declare
  definition text;
  edit record;
begin
  for edit in select * from (values
    ('public.invalidate_estimate_v2_snapshot_context()'::regprocedure, 3,
      'where private.calc_engine_freezes_snapshot(version.calc_engine_version)',
      'where version.calc_engine_version = 3'),
    ('public.create_estimate_template_from_version(uuid,text,text)'::regprocedure, 1,
      'where version.id = p_source_version_id',
      'where version.id = p_source_version_id and version.calc_engine_version in (1, 3)'),
    ('public.read_estimate_version_items(uuid,uuid)'::regprocedure, 1,
      'and item.version_id = p_version_id',
      $new$and item.version_id = p_version_id
    and (select exists (
      select 1 from public.estimate_versions version
      where version.id = p_version_id and version.tenant_id = p_tenant_id
        and version.calc_engine_version in (1, 3)
    ))$new$),
    ('public.read_takeoff_risk_alerts(uuid,uuid,uuid)'::regprocedure, 1,
      'and alert.version_id = p_version_id',
      $new$and alert.version_id = p_version_id
    and (select exists (
      select 1 from public.estimate_versions version
      where version.id = p_version_id and version.tenant_id = p_tenant_id
        and version.calc_engine_version in (1, 3)
    ))$new$),
    ('public.claim_portal_estimate_decision(uuid,text,inet,text,text,jsonb)'::regprocedure, 1,
      'where v.id=token.version_id and v.tenant_id=token.tenant_id for update of v,t;',
      'where v.id=token.version_id and v.tenant_id=token.tenant_id and v.calc_engine_version in (1,3) for update of v,t;'),
    ('private.takeoff_send_execute(uuid,uuid,public.tenant_role,uuid,jsonb,boolean)'::regprocedure, 2,
      'where version.project_id = job.project_id and version.tenant_id = p_tenant',
      'where version.project_id = job.project_id and version.tenant_id = p_tenant and version.calc_engine_version in (1, 3)'),
    ('private.takeoff_send_execute(uuid,uuid,public.tenant_role,uuid,jsonb,boolean)'::regprocedure, 1,
      'where version.id = target_version and version.tenant_id = p_tenant and version.project_id = job.project_id',
      'where version.id = target_version and version.tenant_id = p_tenant and version.project_id = job.project_id and version.calc_engine_version in (1, 3)'),
    ('private.apply_takeoff_item_send_plan(uuid,uuid,boolean,jsonb,uuid,jsonb,boolean)'::regprocedure, 1,
      'and version.tenant_id = tenant) then',
      'and version.tenant_id = tenant and version.calc_engine_version in (1, 3)) then')
  ) as patches(target, expected, old_text, new_text) loop
    definition := pg_catalog.pg_get_functiondef(edit.target);
    if pg_catalog.cardinality(pg_catalog.string_to_array(definition, edit.old_text)) <> edit.expected + 1 then
      raise exception 'Unexpected estimate retirement target: %', edit.target;
    end if;
    execute pg_catalog.replace(definition, edit.old_text, edit.new_text);
  end loop;
end
$migration$;

-- These service procedures performed the retired calculation. The active
-- document contract and its engine-3 writer have their own procedures.
drop function public.freeze_estimate_v2_document_snapshot(uuid,uuid,timestamptz,bigint,uuid,uuid,jsonb,jsonb,jsonb);
drop function public.freeze_estimate_v2_snapshot(uuid,uuid,timestamptz,bigint,uuid,text,jsonb,jsonb,jsonb);
drop function public.freeze_estimate_v2_snapshot_without_explicit_rounding(uuid,uuid,timestamptz,bigint,uuid,text,jsonb,jsonb,jsonb);

create or replace function private.calc_engine_freezes_snapshot(p_calc_engine_version smallint)
returns boolean language sql immutable security invoker set search_path = ''
as $$ select coalesce(p_calc_engine_version = 3, false); $$;

comment on function private.calc_engine_freezes_snapshot(smallint) is
  'Engine 3 freezes calculation snapshots.';

alter function public.invalidate_estimate_v2_snapshot_context() rename to invalidate_estimate_snapshot_context;
alter function public.require_fresh_v2_snapshot_for_publication() rename to require_fresh_snapshot_for_publication;
alter function public.guard_estimate_v2_snapshot_columns() rename to guard_estimate_snapshot_columns;
alter function public.guard_estimate_project_v2_owner_change() rename to guard_estimate_project_snapshot_owner_change;
alter function public.guard_labor_role_v2_owner_change() rename to guard_labor_role_snapshot_owner_change;
alter trigger aad_require_fresh_v2_snapshot_for_publication on public.estimate_versions rename to aad_require_fresh_snapshot_for_publication;
alter trigger aaz_guard_estimate_project_v2_owner_change on public.estimate_projects rename to aaz_guard_estimate_project_snapshot_owner_change;
alter trigger aaz_guard_estimate_v2_snapshot_columns on public.estimate_items rename to aaz_guard_estimate_snapshot_columns;
alter trigger aaz_guard_labor_role_v2_owner_change on public.labor_roles rename to aaz_guard_labor_role_snapshot_owner_change;
alter trigger invalidate_estimate_v2_snapshot_from_margin_tiers on public.margin_tiers rename to invalidate_estimate_snapshot_from_margin_tiers;
alter trigger invalidate_estimate_v2_snapshot_from_labor_roles on public.labor_roles rename to invalidate_estimate_snapshot_from_labor_roles;
alter trigger invalidate_estimate_v2_snapshot_from_feature_flags on public.feature_flags rename to invalidate_estimate_snapshot_from_feature_flags;

alter table public.tenant_calc_policies
  alter column new_estimate_calc_engine set default 3,
  add constraint tenant_calc_policy_current_engine check (new_estimate_calc_engine = 3) not valid;

alter table public.estimate_versions
  alter column calc_engine_version set default 1,
  add constraint estimate_version_supported_engine check (calc_engine_version in (1, 3)) not valid;

create policy estimate_version_supported_engine
  on public.estimate_versions as restrictive for all to authenticated
  using (calc_engine_version in (1, 3))
  with check (calc_engine_version in (1, 3));

create function private.preserve_retired_estimate_version()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception using errcode = '55000', message = 'ESTIMATE_ENGINE_RETIRED';
end;
$$;

revoke all on function private.preserve_retired_estimate_version() from public, anon, authenticated, service_role;
create trigger preserve_retired_estimate_version
  before update or delete on public.estimate_versions for each row
  when (old.calc_engine_version = 2)
  execute function private.preserve_retired_estimate_version();

comment on table public.tenant_calc_policies is
  'Tenant-specific sale coefficients and allowable VAT rates for new estimates. All new estimates use engine 3.';

commit;
