-- Lot 2 M2 (migration …_takeoff_send_receipts.sql), what the member confirms is what is written: the preview is a dry
-- run of the very command (rolled back), the confirmation carries its outcome and is refused when the command would write
-- anything else; a request keeps the meaning it was staged with; the mapping rules and the destination's takeoffs are
-- read again under the locks; the receipt names every line created, changed or removed and the real target of each part;
-- a replay checks the caller's current rights and the confirmed fingerprint; plan A then plan B add up on both engines.
-- Fix round 2 (red on 2ad71cfb): an expired lease of another member refused the preview (11); a preview left its staged
-- command behind and a refused one raised instead of answering (12); a free unit of an engine 2 line was shown as a
-- pricing status (13).
-- Closing round (red on 9ed38ced): a first draft took the policy's sale coefficients read at the confirmation, outside
-- what was compared (14); a preview answered database text and kept its command on a mismatched fingerprint, an expired
-- command or a rejected replay (15); an engine 2 addition compared no unit (16); « no unit » was a prefix of the unit (17).
-- Isolation justified: the rolled-back run, the comparison under the locks, the staging, the receipt and the replay are
-- database contracts no journey can force deterministically. Written before the change: red on 986aea27 (no dry run, no
-- outcome, no stamp of the mapping rules nor of the linked takeoffs, the staging overwritten, accumulation on engine 3
-- only). All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('ab240000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.fx(n), 'takeoff-outcome-' || n || '@example.test', '{}'::jsonb from generate_series(1, 6) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'ab240000-%';
insert into public.tenants(id, name, slug) values
  (pg_temp.fx(10), 'Takeoff outcome', 'takeoff-outcome-test'),
  (pg_temp.fx(12), 'Takeoff outcome engine 1', 'takeoff-outcome-engine-1-test');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.fx(10), pg_temp.fx(1), 'engineer', true, '2020-01-01'),
  (pg_temp.fx(10), pg_temp.fx(2), 'engineer', true, '2020-01-01'),
  (pg_temp.fx(10), pg_temp.fx(4), 'admin', true, '2020-01-01'),
  (pg_temp.fx(12), pg_temp.fx(6), 'engineer', true, '2020-01-01');

create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.fx(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.fx(n))::text, true);
$$;
create function pg_temp.sign_out() returns void language sql as $$
  select set_config('request.jwt.claim.sub', '', true);
  select set_config('request.jwt.claims', '', true);
$$;

-- One affaire per case; each takeoff reads its own plan (or, for the page re-read, the plan of an earlier takeoff) and is
-- admitted from its own preparation revision, as M1 admits it. `hash` is the attested content of the plan.
create function pg_temp.affaire(p_project integer, p_tenant integer, p_owner integer, p_name text) returns void language sql as $$
  select pg_temp.sign_out();
  insert into public.estimate_projects(id, tenant_id, user_id, name)
  values (pg_temp.fx(p_project), pg_temp.fx(p_tenant), pg_temp.fx(p_owner), p_name);
$$;
create function pg_temp.plan(p_set integer, p_file integer, p_project integer, p_tenant integer) returns void language sql as $$
  insert into public.plan_sets(id, tenant_id, project_id, name) values (pg_temp.fx(p_set), pg_temp.fx(p_tenant), pg_temp.fx(p_project),
    'Plans fictifs ' || p_set);
  insert into public.plan_files(id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
  values (pg_temp.fx(p_file), pg_temp.fx(p_tenant), pg_temp.fx(p_set), 'plan-' || p_file || '.pdf',
    concat_ws('/', pg_temp.fx(p_tenant), pg_temp.fx(p_set), pg_temp.fx(p_file), 'plan-' || p_file || '.pdf'), 'application/pdf', 8, 1);
$$;
create function pg_temp.hash(p_file integer) returns text language sql immutable as $$
  select encode(sha256(convert_to('plan fictif ' || p_file, 'UTF8')), 'hex')
$$;
-- The affaire's preparation, confirmed on this plan at this revision (one row per affaire, revised in place).
create function pg_temp.prepare(p_project integer, p_tenant integer, p_owner integer, p_file integer, p_revision integer)
returns void language plpgsql as $$
declare
  draft jsonb := (select jsonb_build_object('schema_version', 1,
    'destination', '{"kind":"analysis_only","estimate_version_id":null}'::jsonb,
    'processing', '{"level":"C","provider":"chatgpt"}'::jsonb,
    'sources', jsonb_build_array(jsonb_build_object('document_id', f.id, 'kind', 'plan', 'active', true, 'confirmed', true,
      'plan_set_id', f.plan_set_id, 'file_path', f.file_path, 'page_count', f.page_count, 'source_updated_at', f.updated_at,
      'content_hash', pg_temp.hash(p_file))))
    from public.plan_files f where f.id = pg_temp.fx(p_file));
  snapshot jsonb := jsonb_build_object('schema_version', 1, 'preparation_revision', p_revision, 'confirmed_by', pg_temp.fx(p_owner),
    'confirmed_at', '2026-11-20T00:00:00Z', 'readiness', '{"can_launch":true}'::jsonb, 'preparation', draft);
begin
  insert into public.takeoff_preparations(tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by, updated_by)
  values (pg_temp.fx(p_tenant), pg_temp.fx(p_project), p_revision, draft, snapshot, '2026-11-20T00:00:00Z', pg_temp.fx(p_owner),
    pg_temp.fx(p_owner))
  on conflict (tenant_id, project_id) do update set revision = excluded.revision, draft = excluded.draft,
    confirmed_snapshot = excluded.confirmed_snapshot;
end;
$$;
-- An analysis launched before the automatic start was activated, outside any request: no writer creates one any more, so it is
-- seeded without its triggers.
create function pg_temp.admit(p_job integer, p_project integer, p_set integer, p_tenant integer, p_owner integer) returns void
language plpgsql as $$
begin
  set local session_replication_role = replica;
  insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, level, status, created_by, execution_provider, execution_host_id,
    processing_strategy, preparation_snapshot)
  select pg_temp.fx(p_job), pg_temp.fx(p_tenant), pg_temp.fx(p_project), pg_temp.fx(p_set), 'C', 'completed', pg_temp.fx(p_owner),
    'chatgpt_local', 'urn:uuid:ab240000-0000-4000-8000-000000000090', 'sync', confirmed_snapshot
  from public.takeoff_preparations where project_id = pg_temp.fx(p_project);
  set local session_replication_role = origin;
  insert into public.takeoff_results(id, tenant_id, job_id) values (pg_temp.fx(p_job + 100), pg_temp.fx(p_tenant), pg_temp.fx(p_job));
end;
$$;
create function pg_temp.measure(p_item integer, p_job integer, p_tenant integer, p_file integer, p_designation text, p_quantity numeric,
  p_unit text, p_extra jsonb default '{}') returns void language sql as $$
  insert into public.takeoff_items(id, tenant_id, job_id, result_id, designation, quantity, unit, evidence, source_file_name,
    source_page, confidence, metadata, created_at)
  values (pg_temp.fx(p_item), pg_temp.fx(p_tenant), pg_temp.fx(p_job), pg_temp.fx(p_job + 100), p_designation, p_quantity, p_unit,
    'Repère page 1', 'plan-' || p_file || '.pdf', 1, 0.95,
    jsonb_build_object('source_document', jsonb_build_object('kind', 'plan_file', 'plan_file_id', pg_temp.fx(p_file))) || p_extra,
    '2026-11-20T10:00:00Z'::timestamptz + make_interval(secs => p_item));
$$;

-- The commands, built as send-server.ts builds them: a dry run first (its outcome is what the member sees), then the
-- send that carries that outcome. Staged by the service, sent by the member's session by request identity only.
create function pg_temp.command(p_job integer, p_destination jsonb, p_section jsonb, p_accumulations jsonb default '[]',
  p_page_decisions jsonb default '[]', p_mapping jsonb default null) returns jsonb language sql as $$
  select jsonb_build_object('format_version', 1, 'mode', 'dry_run', 'request_id', gen_random_uuid(), 'job_id', j.id,
    'fingerprint', repeat('f', 64),
    'client', jsonb_build_object('fingerprint', repeat('f', 64), 'destination', p_destination - 'version_payload',
      'section', p_section - 'id', 'page_decisions', p_page_decisions, 'override', false),
    'destination', p_destination, 'section', p_section,
    'expected', jsonb_build_object(
      'versions', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'status', v.status, 'updated_at', v.updated_at)
        order by v.id), '[]'::jsonb) from public.estimate_versions v where v.project_id = j.project_id),
      'job_stamp', public.takeoff_rule_job_stamp(j.tenant_id, j.project_id, j.id),
      'peers_stamp', case p_destination ->> 'kind'
        when 'existing_draft' then public.takeoff_send_peers_stamp(j.tenant_id, (p_destination ->> 'version_id')::uuid)
        when 'version_copy' then public.takeoff_send_peers_stamp(j.tenant_id, (p_destination ->> 'source_version_id')::uuid) end,
      'mapping_stamp', public.takeoff_mapping_rules_stamp(j.tenant_id)),
    'mapping_plan', coalesce(p_mapping, (select jsonb_agg(jsonb_build_object('item_id', i.id, 'source_order', i.rank - 1,
        'rule_id', null, 'action', 'none', 'designation', btrim(i.designation), 'unit_price_cents', null, 'category_id', null,
        'assembly_id', null) order by i.rank)
      from (select item.*, row_number() over (order by item.created_at, item.id) as rank
        from public.takeoff_items item where item.job_id = j.id) as i)),
    'page_decisions', p_page_decisions, 'rule_results', '[]'::jsonb, 'rule_transforms', '[]'::jsonb,
    'accumulations', p_accumulations, 'override', null, 'price_rules_ignored', '[]'::jsonb, 'expected_outcome', null)
  from public.takeoff_jobs j where j.id = pg_temp.fx(p_job)
$$;
create function pg_temp.first_draft(p_version integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('kind', 'first_draft', 'version_payload', jsonb_build_object(
    'id', pg_temp.fx(p_version), 'title', null, 'date_devis', '2026-11-21', 'validite_jours', 30, 'margin_multiplier', 1,
    'margin_mode', 'fixed', 'currency', 'EUR', 'margin_bp', 0, 'discount_bp', 0, 'discount_amount_cents', null,
    'discount_mode', 'simple', 'discount_steps', '[]'::jsonb, 'global_coefficient', 1, 'tax_rate_bp', 2000,
    'rounding_mode', 'none', 'rounding_step_cents', 1, 'max_section_depth', 3, 'contractor_role', 'principal',
    'calc_engine_version', 3, 'total_ht_cents', 0, 'total_tax_cents', 0, 'total_ttc_cents', 0,
    'gross_ht_cents', 0, 'discount_applied_cents', 0, 'commercial_rounding_cents', 0))
$$;
create function pg_temp.legacy_draft(p_version integer, p_project integer) returns void language sql as $$
  insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version)
  select pg_temp.fx(p_version), project.tenant_id, project.id, 1, 'draft', 1
  from public.estimate_projects project where project.id = pg_temp.fx(p_project);

  insert into public.draft_locks(version_id, user_id, tenant_id, expires_at, session_id)
  select pg_temp.fx(p_version), project.user_id, project.tenant_id, now() + interval '30 minutes', gen_random_uuid()
  from public.estimate_projects project where project.id = pg_temp.fx(p_project);
$$;
create function pg_temp.new_section(p_id integer, p_title text default 'Métré — plans fictifs') returns jsonb language sql immutable as $$
  select jsonb_build_object('kind', 'new', 'id', pg_temp.fx(p_id), 'title', p_title)
$$;
create function pg_temp.draft(p_version integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('kind', 'existing_draft', 'version_id', pg_temp.fx(p_version))
$$;
create function pg_temp.existing_section(p_id integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('kind', 'existing', 'id', pg_temp.fx(p_id))
$$;
create temp table commands (name text primary key, body jsonb) on commit drop;
grant all on commands to authenticated;
create function pg_temp.request(p_body jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('request_id', p_body -> 'request_id', 'job_id', p_body -> 'job_id', 'fingerprint', p_body -> 'fingerprint')
$$;
-- Stages as the service for the signed-in member, then sends as that member.
create function pg_temp.stage_body(p_body jsonb) returns void language plpgsql as $$
declare
  caller text := current_user;
  actor uuid := (select auth.uid());
begin
  set local role service_role;
  perform public.stage_takeoff_send(actor, p_body);
  execute format('set local role %I', caller);
end;
$$;
create function pg_temp.run(p_body jsonb) returns jsonb language plpgsql as $$
begin
  perform pg_temp.stage_body(p_body);
  return public.send_takeoff_job(pg_temp.request(p_body));
end;
$$;
-- The preview's outcome: a dry run of the command under a fresh identity.
create function pg_temp.dry(p_name text) returns jsonb language plpgsql as $$
declare
  answer jsonb := pg_temp.run((select body from commands where name = p_name) || jsonb_build_object('request_id', gen_random_uuid()));
begin
  if answer ->> 'dry_run' is distinct from 'true' or answer ? 'error' then
    raise exception 'not a preview: %', answer;
  end if;
  return answer -> 'outcome';
end;
$$;
-- The confirmation of what the dry run showed: the same command, sent with that outcome.
create function pg_temp.confirm(p_name text, p_outcome jsonb default null) returns jsonb language plpgsql as $$
declare
  shown jsonb := coalesce(p_outcome, pg_temp.dry(p_name));
begin
  update commands set body = body || jsonb_build_object('mode', 'send', 'expected_outcome', shown) where name = p_name;
  return pg_temp.run((select body from commands where name = p_name));
end;
$$;
create function pg_temp.lines(p_version integer) returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_array(i.title, trim_scale(i.quantity), i.unit_code, i.unit_price_ht_cents)
    order by i.title collate "C", i.quantity), '[]'::jsonb)
  from public.estimate_items i where i.version_id = pg_temp.fx(p_version) and i.item_type = 'line'
$$;

-- Affaire 20: a tube of 12.5 m, two lengths of 2.4 m of one PER tube and three valves on plan 50.
select pg_temp.affaire(20, 10, 1, 'Affaire aux longueurs');
select pg_temp.plan(40, 50, 20, 10);
select pg_temp.prepare(20, 10, 1, 50, 1);
select pg_temp.admit(61, 20, 40, 10, 1);
select pg_temp.measure(81, 61, 10, 50, 'Tube cuivre', 12.5, 'm');
select pg_temp.measure(82, 61, 10, 50, 'Tube PER', 2.4, 'm');
select pg_temp.measure(83, 61, 10, 50, 'Tube PER', 2.4, 'm');
select pg_temp.measure(84, 61, 10, 50, 'Vanne', 3, 'u');

-- 1. The preview is the command run and rolled back: it shows the lines as the writer leaves them (the length rounded up
-- once, two equal lengths grouped into one line), and writes nothing.
insert into commands values ('lengths', pg_temp.command(61, pg_temp.first_draft(100), pg_temp.new_section(110)));
select pg_temp.sign_in(1);
set local role authenticated;
create temp table shown as select pg_temp.dry('lengths') as outcome;
reset role;
select results_eq($$select line ->> 'change', line ->> 'title', line ->> 'unit', (line ->> 'quantity')::numeric,
    jsonb_array_length(line -> 'takeoff_item_ids'), line ->> 'section'
  from shown cross join jsonb_array_elements(outcome -> 'lines') as line order by line ->> 'title'$$,
  $$values ('created'::text, 'Tube cuivre'::text, 'ml'::text, 13::numeric, 1, 'new'::text),
    ('created', 'Tube PER', 'ml', 5, 2, 'new'), ('created', 'Vanne', 'u', 3, 1, 'new')$$,
  'the preview shows 13 m for 12.5 m, one PER line of 5 m for two lengths of 2.4 m, and the valves');
select results_eq($$select part ->> 'takeoff_item_id', part ->> 'target' from shown cross join jsonb_array_elements(outcome -> 'parts') as part
  order by 1$$, $$values (pg_temp.fx(81)::text, 'new_line'::text), (pg_temp.fx(82)::text, 'new_line'),
    (pg_temp.fx(83)::text, 'new_line'), (pg_temp.fx(84)::text, 'new_line')$$, 'each takeoff line names where it goes');
select is((select jsonb_build_array((select count(*) from public.estimate_versions where project_id = pg_temp.fx(20)),
    (select count(*) from public.takeoff_send_receipts where job_id = pg_temp.fx(61)),
    (select estimate_version_id from public.takeoff_jobs where id = pg_temp.fx(61)),
    (select count(*) from public.takeoff_page_decisions where job_id = pg_temp.fx(61)))),
  '[0, 0, null, 0]'::jsonb, 'the dry run leaves no version, receipt, attachment nor decision');

-- 2. What the member confirms is what is written: an outcome that shows 12.5 m (the source measure) is refused, and nothing
-- is written; the outcome of the dry run is sent as shown.
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.confirm('lengths', jsonb_set((select outcome from shown), '{lines,0,quantity}', '12.5'))$$,
  '40001', 'TAKEOFF_SEND_PREVIEW_STALE', 'a confirmation of other quantities than the command would write is refused');
reset role;
select is((select count(*) from public.estimate_versions where project_id = pg_temp.fx(20)), 0::bigint, 'nothing was written');

-- 3. A request keeps the meaning it was staged with: a second submission of the same request with another page decision
-- (another hash) is refused, and the first staged command stays as it was.
insert into commands values ('staged-once', pg_temp.command(61, pg_temp.first_draft(100), pg_temp.new_section(110)));
select pg_temp.sign_in(1);
set local role authenticated;
select lives_ok($$select pg_temp.stage_body((select body from commands where name = 'staged-once'))$$, 'the first submission is staged');
select throws_ok($$select pg_temp.stage_body(jsonb_set((select body from commands where name = 'staged-once'), '{client,page_decisions}',
    '[{"decision":"keep_both","reason_code":"other_zone"}]'))$$,
  '40001', 'TAKEOFF_SEND_REQUEST_CONFLICT', 'the same request with another choice is refused at staging');
reset role;
select is((select command -> 'client' -> 'page_decisions' from private.takeoff_send_commands
  where request_id = ((select body from commands where name = 'staged-once') ->> 'request_id')::uuid), '[]'::jsonb,
  'the first staged command is unchanged');

-- 4. A staged command does not outlive the mapping rules that produced it: an administrator turns the rule that kept the
-- valves into « skip » after the preview, and the confirmation is refused.
insert into public.takeoff_mapping_rules(id, tenant_id, name, match_pattern, match_type, action, action_params, priority)
values (pg_temp.fx(90), pg_temp.fx(10), 'Vannes renommées', 'Vanne', 'exact', 'rename', '{"designation":"Vanne d''arrêt"}', 10);
insert into commands values ('rules', pg_temp.command(61, pg_temp.first_draft(100), pg_temp.new_section(110)));
select pg_temp.sign_in(1);
set local role authenticated;
create temp table rules_shown as select pg_temp.dry('rules') as outcome;
reset role;
update public.takeoff_mapping_rules set action = 'skip', action_params = '{}' where id = pg_temp.fx(90);
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.confirm('rules', (select outcome from rules_shown))$$, '40001', 'TAKEOFF_SEND_PREVIEW_STALE',
  'a mapping rule changed since the preview refuses the send');
reset role;
delete from public.takeoff_mapping_rules where id = pg_temp.fx(90);

-- 5. Sent as shown: the lines as the dry run showed them, the receipt holds that outcome and the plan's attested hash.
select pg_temp.sign_in(1);
set local role authenticated;
create temp table sent as select pg_temp.confirm('lengths', (select outcome from shown)) as receipt;
reset role;
select is(pg_temp.lines(100), '[["Tube PER", 5, "ml", 0], ["Tube cuivre", 13, "ml", 0], ["Vanne", 3, "u", 0]]'::jsonb,
  'the estimate holds the quantities the member saw');
select is((select result -> 'outcome' from public.takeoff_send_receipts where job_id = pg_temp.fx(61)),
  (select outcome from shown), 'the receipt holds the outcome that was confirmed');
select is((select part #>> '{source,plan_content_hash}' from public.takeoff_send_receipts receipt
    cross join jsonb_array_elements(receipt.write_plan -> 'parts') as part
  where receipt.job_id = pg_temp.fx(61) and part ->> 'takeoff_item_id' = pg_temp.fx(81)::text),
  pg_temp.hash(50), 'each part names the content its plan was attested with');

-- 6. A replay checks the caller's current rights and the fingerprint it was confirmed with.
select pg_temp.sign_in(1);
set local role authenticated;
select is((select pg_temp.run((select body from commands where name = 'lengths')) ->> 'replayed'), 'true', 'the same request replays');
select throws_ok($$select public.send_takeoff_job(jsonb_set(pg_temp.request((select body from commands where name = 'lengths')),
  '{fingerprint}', to_jsonb(repeat('e', 64))))$$, '40001', 'TAKEOFF_SEND_REQUEST_CONFLICT',
  'another fingerprint for the same request is a conflict, staged row or not');
reset role;
delete from private.takeoff_send_commands where request_id = ((select body from commands where name = 'lengths') ->> 'request_id')::uuid;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select public.send_takeoff_job(jsonb_set(pg_temp.request((select body from commands where name = 'lengths')),
  '{fingerprint}', to_jsonb(repeat('e', 64))))$$, '40001', 'TAKEOFF_SEND_REQUEST_CONFLICT',
  'and once the staged row is gone, another fingerprint still gets no receipt');
reset role;
-- The affaire passes to another engineer: its first owner no longer reads the takeoff, nor its receipt by a replay.
update public.estimate_projects set user_id = pg_temp.fx(2) where id = pg_temp.fx(20);
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select public.send_takeoff_job(pg_temp.request((select body from commands where name = 'lengths')))$$,
  '42501', 'TAKEOFF_SEND_RECEIPT_NOT_READABLE', 'a member who lost access to the affaire gets no receipt');
reset role;
update public.estimate_projects set user_id = pg_temp.fx(1) where id = pg_temp.fx(20);

-- 7. Plan A then plan B on engine 3, with a price the estimator typed: 3 then 2 give one line of 5 at the same price.
select pg_temp.affaire(23, 10, 1, 'Affaire A puis B');
select pg_temp.plan(43, 53, 23, 10);
select pg_temp.plan(44, 54, 23, 10);
select pg_temp.prepare(23, 10, 1, 53, 1);
select pg_temp.admit(68, 23, 43, 10, 1);
select pg_temp.measure(85, 68, 10, 53, 'Lavabo', 3, 'u');
select pg_temp.prepare(23, 10, 1, 54, 2);
select pg_temp.admit(69, 23, 44, 10, 1);
select pg_temp.measure(86, 69, 10, 54, 'Lavabo', 2, 'u');
insert into commands values ('a3', pg_temp.command(68, pg_temp.first_draft(130), pg_temp.new_section(131)));
select pg_temp.sign_in(1);
set local role authenticated;
select lives_ok($$select pg_temp.confirm('a3')$$, 'A sends its 3 washbasins to a first draft of engine 3');
reset role;
select set_config('miaouffrage.estimate_v3_writer', pg_temp.fx(130)::text, true);
update public.estimate_items set unit_price_ht_cents = 4500 where version_id = pg_temp.fx(130) and item_type = 'line';
select public.estimate_v3_complete_entry_for_writer(pg_temp.fx(130),
  array(select id from public.estimate_items where version_id = pg_temp.fx(130) and item_type = 'line'));
select set_config('miaouffrage.estimate_v3_writer', '', true);
insert into public.draft_locks(version_id, user_id, tenant_id, expires_at, session_id)
values (pg_temp.fx(130), pg_temp.fx(1), pg_temp.fx(10), now() + interval '30 minutes', gen_random_uuid());
insert into commands select 'b3', pg_temp.command(69, pg_temp.draft(130), pg_temp.existing_section(131),
  (select jsonb_build_array(jsonb_build_object('takeoff_item_id', pg_temp.fx(86), 'estimate_item_id', line.id,
    'expected_updated_at', line.updated_at, 'expected_quantity', line.quantity))
   from public.estimate_items line where line.version_id = pg_temp.fx(130) and line.item_type = 'line'));
select pg_temp.sign_in(1);
set local role authenticated;
create temp table b3_shown as select pg_temp.dry('b3') as outcome;
select lives_ok($$select pg_temp.confirm('b3', (select outcome from b3_shown))$$, 'B adds its 2 to that line');
reset role;
select results_eq($$select line ->> 'change', (line ->> 'quantity_before')::numeric, (line ->> 'quantity')::numeric,
    (line ->> 'unit_price_ht_cents')::integer from b3_shown cross join jsonb_array_elements(outcome -> 'lines') as line$$,
  $$values ('changed'::text, 3::numeric, 5::numeric, 4500)$$, 'the preview of B shows the line going from 3 to 5 at its price');
select is(pg_temp.lines(130), '[["Lavabo", 5, "u", 4500]]'::jsonb, 'one line of 5 on engine 3, its price unchanged');
select results_eq($$select part #>> '{target,kind}', part ->> 'estimate_item_id', part #>> '{target,quantity_before}'
  from public.takeoff_send_receipts receipt cross join jsonb_array_elements(receipt.write_plan -> 'parts') as part
  where receipt.job_id = pg_temp.fx(69)$$,
  $$select 'existing_line'::text, id::text, '3'::text from public.estimate_items where version_id = pg_temp.fx(130) and item_type = 'line'$$,
  'the receipt names the earlier line as the target of B''s part');

-- 8. The same on an existing engine 1 draft: one line of 5, its price unchanged.
select pg_temp.affaire(22, 12, 6, 'Affaire moteur 1');
select pg_temp.plan(45, 55, 22, 12);
select pg_temp.plan(46, 56, 22, 12);
select pg_temp.prepare(22, 12, 6, 55, 1);
select pg_temp.admit(66, 22, 45, 12, 6);
select pg_temp.measure(87, 66, 12, 55, 'Lavabo', 3, 'u');
select pg_temp.prepare(22, 12, 6, 56, 2);
select pg_temp.admit(67, 22, 46, 12, 6);
select pg_temp.measure(88, 67, 12, 56, 'Lavabo', 2, 'u');
select pg_temp.legacy_draft(120, 22);
insert into commands values ('a2', pg_temp.command(66, pg_temp.draft(120), pg_temp.new_section(121)));
select pg_temp.sign_in(6);
set local role authenticated;
select lives_ok($$select pg_temp.confirm('a2')$$, 'A sends its 3 washbasins to an existing engine 1 draft');
reset role;
select is((select calc_engine_version::integer from public.estimate_versions where id = pg_temp.fx(120)), 1, 'the draft is of engine 1');
update public.estimate_items set unit_price_ht_cents = 4500 where version_id = pg_temp.fx(120) and item_type = 'line';
-- The line as a save of the day before left it: the send runs later, in its own transaction (here they share the test's,
-- whose now() would otherwise hide that the engine 1 writer recalculates every line of the version, and dates it anew).
set local session_replication_role = replica;
update public.estimate_items set updated_at = '2026-11-20T08:00:00Z' where version_id = pg_temp.fx(120) and item_type = 'line';
set local session_replication_role = origin;
-- Each send is its own transaction in the application; here they share the test's, so the engine 1 writer's work tables go.
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids, pg_temp._takeoff_apply_matches,
  pg_temp._takeoff_apply_unmatched;
insert into commands select 'b2', pg_temp.command(67, pg_temp.draft(120), pg_temp.existing_section(121),
  (select jsonb_build_array(jsonb_build_object('takeoff_item_id', pg_temp.fx(88), 'estimate_item_id', line.id,
    'expected_updated_at', line.updated_at, 'expected_quantity', line.quantity))
   from public.estimate_items line where line.version_id = pg_temp.fx(120) and line.item_type = 'line'));
select pg_temp.sign_in(6);
set local role authenticated;
select lives_ok($$select pg_temp.confirm('b2')$$, 'B adds its 2 to that line on engine 1');
reset role;
-- An engine 1 line keeps its unit in its description.
select is(pg_temp.lines(120), '[["Lavabo", 5, null, 4500]]'::jsonb, 'one line of 5 on engine 1, its price unchanged');
select is((select source_metadata #> '{takeoff_contributions,item_ids}' from public.estimate_items
  where version_id = pg_temp.fx(120) and item_type = 'line'), jsonb_build_array(pg_temp.fx(87), pg_temp.fx(88)),
  'the line names both takeoff lines');

-- 9. A page measured again: the member replaces it, pairs the new measure with the earlier line of section S1 and removes
-- the earlier valve, moved meanwhile to section S2. The receipt names the changed line, the removed one and both sections.
select pg_temp.affaire(24, 10, 1, 'Affaire page remesurée');
select pg_temp.plan(47, 57, 24, 10);
select pg_temp.prepare(24, 10, 1, 57, 1);
select pg_temp.admit(70, 24, 47, 10, 1);
select pg_temp.measure(91, 70, 10, 57, 'Réseau EF', 8, 'm');
select pg_temp.measure(92, 70, 10, 57, 'Vanne', 2, 'u');
insert into commands values ('earlier', pg_temp.command(70, pg_temp.first_draft(140), pg_temp.new_section(141, 'S1')));
select pg_temp.sign_in(1);
set local role authenticated;
select lives_ok($$select pg_temp.confirm('earlier')$$, 'the earlier takeoff of the page is sent');
reset role;
select set_config('miaouffrage.estimate_v3_writer', pg_temp.fx(140)::text, true);
insert into public.estimate_items(id, tenant_id, version_id, item_type, position, title)
values (pg_temp.fx(142), pg_temp.fx(10), pg_temp.fx(140), 'section', 2, 'S2');
update public.estimate_items set parent_id = pg_temp.fx(142), position = 1
where version_id = pg_temp.fx(140) and item_type = 'line' and title = 'Vanne';
select public.estimate_v3_complete_entry_for_writer(pg_temp.fx(140),
  array(select id from public.estimate_items where version_id = pg_temp.fx(140) and item_type = 'line'));
select set_config('miaouffrage.estimate_v3_writer', '', true);
select pg_temp.prepare(24, 10, 1, 57, 2);
select pg_temp.admit(71, 24, 47, 10, 1);
select pg_temp.measure(93, 71, 10, 57, 'Réseau EF', 9, 'm');
insert into public.draft_locks(version_id, user_id, tenant_id, expires_at, session_id)
values (pg_temp.fx(140), pg_temp.fx(1), pg_temp.fx(10), now() + interval '30 minutes', gen_random_uuid());
create function pg_temp.line_of(p_version integer, p_title text) returns public.estimate_items language sql as $$
  select item from public.estimate_items item where item.version_id = pg_temp.fx(p_version) and item.item_type = 'line'
    and item.title = p_title
$$;
insert into commands select 'remeasured', pg_temp.command(71, pg_temp.draft(140), pg_temp.existing_section(141),
  p_page_decisions => jsonb_build_array(jsonb_build_object(
    'document', jsonb_build_object('plan_file_id', pg_temp.fx(57), 'content_hash', pg_temp.hash(57), 'logical_document_id', null,
      'file_name', 'plan-57.pdf'),
    'source_page', 1, 'earlier_job_ids', jsonb_build_array(pg_temp.fx(70)), 'decision', 'replace', 'reason_code', null, 'note', null,
    'lines', jsonb_build_array(
      jsonb_build_object('estimate_item_id', (pg_temp.line_of(140, 'Réseau EF')).id,
        'expected_updated_at', (pg_temp.line_of(140, 'Réseau EF')).updated_at, 'action', 'update', 'take', null,
        'item_ids', jsonb_build_array(pg_temp.fx(91))),
      jsonb_build_object('estimate_item_id', (pg_temp.line_of(140, 'Vanne')).id,
        'expected_updated_at', (pg_temp.line_of(140, 'Vanne')).updated_at, 'action', 'remove', 'take', null,
        'item_ids', jsonb_build_array(pg_temp.fx(92)))),
    'pairs', jsonb_build_array(jsonb_build_object('takeoff_item_id', pg_temp.fx(93),
      'estimate_item_id', (pg_temp.line_of(140, 'Réseau EF')).id)))));
create temp table earlier_lines as
select id, title, parent_id from public.estimate_items where version_id = pg_temp.fx(140) and item_type = 'line';
select pg_temp.sign_in(1);
set local role authenticated;
create temp table remeasured_shown as select pg_temp.dry('remeasured') as outcome;
select lives_ok($$select pg_temp.confirm('remeasured', (select outcome from remeasured_shown))$$,
  'the page is replaced as decided');
reset role;
select results_eq($$select line ->> 'change', line ->> 'title', line ->> 'section', (line ->> 'quantity')::numeric
  from remeasured_shown cross join jsonb_array_elements(outcome -> 'lines') as line order by 1, 2$$,
  $$values ('changed'::text, 'Réseau EF'::text, 'item:' || pg_temp.fx(141), 9::numeric),
    ('removed', 'Vanne', 'item:' || pg_temp.fx(142), 2)$$,
  'the preview showed the changed line and the removed one, each in its own section');
select is(pg_temp.lines(140), '[["Réseau EF", 9, "ml", 0]]'::jsonb, 'the page is counted once');
select results_eq($$select receipt.result -> 'lines_changed', receipt.result -> 'lines_removed' -> 0 ->> 'id',
    receipt.result -> 'lines_removed' -> 0 ->> 'section_id',
    (select jsonb_agg(value order by value) from jsonb_array_elements_text(receipt.result -> 'sections_changed'))
  from public.takeoff_send_receipts receipt where receipt.job_id = pg_temp.fx(71)$$,
  $$select jsonb_build_array((select id from earlier_lines where title = 'Réseau EF')),
    (select id::text from earlier_lines where title = 'Vanne'), pg_temp.fx(142)::text,
    (select jsonb_agg(value order by value) from jsonb_array_elements_text(jsonb_build_array(pg_temp.fx(141), pg_temp.fx(142))))$$,
  'the receipt names the changed line, the removed line with its section, and both sections');
select results_eq($$select part ->> 'takeoff_item_id', part #>> '{target,kind}', part ->> 'section_id'
  from public.takeoff_send_receipts receipt cross join jsonb_array_elements(receipt.write_plan -> 'parts') as part
  where receipt.job_id = pg_temp.fx(71)$$,
  $$values (pg_temp.fx(93)::text, 'existing_line'::text, pg_temp.fx(141)::text)$$,
  'the part names its real target: the earlier line of S1');

-- 10. The takeoffs a destination's lines come from are its peers: a copy carried over takeoff A, still attached to V1.
-- An edit of A changes what a send to that copy is compared with.
select is((select count(*) from public.takeoff_version_links), 0::bigint, 'no carried-over takeoff yet');
select pg_temp.sign_in(1);
set local role authenticated;
create temp table carried as select public.duplicate_estimate_version(pg_temp.fx(140), false) as copy_id;
reset role;
select ok((select count(*) > 0 from public.takeoff_version_links where target_version_id = (select copy_id from carried)),
  'the copy carries the takeoffs of its source over');
create temp table peers_before as
select public.takeoff_send_peers_stamp(pg_temp.fx(10), (select copy_id from carried)) as stamp;
-- A's line as an edit leaves it (written past the guards that freeze an applied takeoff: only its stamp matters here).
set local session_replication_role = replica;
update public.takeoff_items set updated_at = updated_at + interval '1 second' where id = pg_temp.fx(93);
set local session_replication_role = origin;
select isnt(public.takeoff_send_peers_stamp(pg_temp.fx(10), (select copy_id from carried)), (select stamp from peers_before),
  'an edit of a carried-over takeoff changes the stamp a send to the copy is checked against');

-- A call of the command as the member's session makes it, its refusal kept as an answer (a preview answers its refusals,
-- a send raises them).
create function pg_temp.answer(p_body jsonb) returns jsonb language plpgsql as $$
begin
  return pg_temp.run(p_body);
exception when others then
  return jsonb_build_object('raised', sqlerrm);
end;
$$;
-- A takeoff of one more washbasin on a third plan of affaire 23, to be previewed to its draft V1 (130).
select pg_temp.plan(48, 58, 23, 10);
select pg_temp.prepare(23, 10, 1, 58, 3);
select pg_temp.admit(72, 23, 48, 10, 1);
select pg_temp.measure(94, 72, 10, 58, 'Lavabo', 1, 'u');
insert into commands values ('to-130', pg_temp.command(72, pg_temp.draft(130), pg_temp.existing_section(131)));

-- 11. An expired lease of another member does not refuse the preview: it is cleaned up, as the editor's acquisition
-- cleans expired leases first.
delete from public.draft_locks where version_id = pg_temp.fx(130);
insert into public.draft_locks(version_id, user_id, tenant_id, expires_at, session_id)
values (pg_temp.fx(130), pg_temp.fx(2), pg_temp.fx(10), now() - interval '1 minute', gen_random_uuid());
select pg_temp.sign_in(1);
set local role authenticated;
create temp table expired_answer as
select pg_temp.answer((select body from commands where name = 'to-130') || jsonb_build_object('request_id', pg_temp.fx(150))) as body;
reset role;
select is((select coalesce(body ->> 'raised', body ->> 'error') from expired_answer), null,
  'a draft whose only lease expired is previewed');
select results_eq($$select line ->> 'change', line ->> 'title', (line ->> 'quantity')::numeric
  from expired_answer cross join jsonb_array_elements(body #> '{outcome,lines}') as line$$,
  $$values ('created'::text, 'Lavabo'::text, 1::numeric)$$, 'and shows its outcome');
select is((select count(*) from public.draft_locks where version_id = pg_temp.fx(130)), 1::bigint,
  'the preview changed nothing: the expired lease is cleaned up by the editor''s next acquisition, not by a preview');

-- 12. A preview leaves nothing: its staged command goes in the transaction that answers it, whether it shows an outcome
-- or a refusal; a refusal is an answer, not a database error.
delete from public.draft_locks where version_id = pg_temp.fx(130);
select pg_temp.sign_in(1);
set local role authenticated;
create temp table left_answer as
select pg_temp.answer((select body from commands where name = 'to-130') || jsonb_build_object('request_id', pg_temp.fx(151))) as body;
reset role;
select is((select body #>> '{outcome,lines,0,title}' from left_answer), 'Lavabo', 'the preview shows its outcome');
select is((select count(*) from private.takeoff_send_commands where request_id = pg_temp.fx(151)), 0::bigint,
  'and leaves no staged command');
insert into public.draft_locks(version_id, user_id, tenant_id, expires_at, session_id)
values (pg_temp.fx(130), pg_temp.fx(2), pg_temp.fx(10), now() + interval '30 minutes', gen_random_uuid());
select pg_temp.sign_in(1);
set local role authenticated;
create temp table refused_answer as
select pg_temp.answer((select body from commands where name = 'to-130') || jsonb_build_object('request_id', pg_temp.fx(152))) as body;
reset role;
select results_eq($$select body ->> 'dry_run', body -> 'error', body ->> 'raised' from refused_answer$$,
  $$values ('true'::text, '{"code": "TAKEOFF_SEND_DRAFT_LOCKED", "reason": null}'::jsonb, null::text)$$,
  'a draft open by another member is refused by an answer of the preview: its code, nothing else');
select is((select count(*) from private.takeoff_send_commands where request_id = pg_temp.fx(152)), 0::bigint,
  'the refused preview leaves no staged command either');
delete from public.draft_locks where version_id = pg_temp.fx(130);

-- 13. On engine 1 a line keeps its unit in its description: a free unit (sand in bags) is shown as stored.
select pg_temp.plan(49, 59, 22, 12);
select pg_temp.prepare(22, 12, 6, 59, 3);
select pg_temp.admit(73, 22, 49, 12, 6);
select pg_temp.measure(95, 73, 12, 59, 'Sable', 3, 'sac');
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids, pg_temp._takeoff_apply_matches,
  pg_temp._takeoff_apply_unmatched;
insert into commands values ('sand', pg_temp.command(73, pg_temp.draft(120), pg_temp.existing_section(121)));
select pg_temp.sign_in(6);
set local role authenticated;
create temp table sand_shown as select pg_temp.dry('sand') as outcome;
select lives_ok($$select pg_temp.confirm('sand', (select outcome from sand_shown))$$, 'the bags of sand are sent to the engine 1 draft');
reset role;
select results_eq($$select line ->> 'title', line ->> 'unit' from sand_shown cross join jsonb_array_elements(outcome -> 'lines') as line$$,
  $$values ('Sable'::text, 'sac'::text)$$, 'the preview shows the free unit of the line');
select is((select description from public.estimate_items where version_id = pg_temp.fx(120) and title = 'Sable'),
  (select line ->> 'unit' from sand_shown cross join jsonb_array_elements(outcome -> 'lines') as line),
  'what is shown is what the line stores');

-- 14. A first draft is created with the settings its preview showed, those the creation takes from the tenant's policy
-- included: the sale coefficients of engine 3, which the payload leaves to the policy (as « Créer un devis » does). The
-- policy changed between the preview and the confirmation refuses it, and nothing is written.
select pg_temp.affaire(26, 10, 1, 'Affaire aux coefficients');
select pg_temp.plan(37, 36, 26, 10);
select pg_temp.prepare(26, 10, 1, 36, 1);
select pg_temp.admit(74, 26, 37, 10, 1);
select pg_temp.measure(96, 74, 10, 36, 'Lavabo', 2, 'u');
insert into commands values ('coefficients', pg_temp.command(74, pg_temp.first_draft(160), pg_temp.new_section(161)));
select pg_temp.sign_in(1);
set local role authenticated;
create temp table coefficients_shown as select pg_temp.dry('coefficients') as outcome;
reset role;
select is((select (outcome #>> '{version,sale_coefficient_fo}')::numeric from coefficients_shown), 1.3::numeric,
  'the preview shows the supplies coefficient the draft would be created with (the default, without a policy)');
insert into public.tenant_calc_policies(tenant_id, new_estimate_calc_engine, default_sale_coefficient_fo, default_sale_coefficient_mo,
  change_reason) values (pg_temp.fx(10), 3, 1.6, 1.2, 'Coefficient de fournitures relevé (fictif)');
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.confirm('coefficients', (select outcome from coefficients_shown))$$, '40001',
  'TAKEOFF_SEND_PREVIEW_STALE', 'a policy changed since the preview refuses the confirmation');
reset role;
select is(jsonb_build_array((select count(*) from public.estimate_versions where project_id = pg_temp.fx(26)),
    (select estimate_version_id from public.takeoff_jobs where id = pg_temp.fx(74))), '[0, null]'::jsonb,
  'nothing is written: no draft at 1.6, the takeoff still to send');
delete from public.tenant_calc_policies where tenant_id = pg_temp.fx(10);

-- 15. A preview answers the send's named refusals by their code, nothing else, and its command goes in every answer: a
-- mismatched fingerprint, an expired command, a request that has a receipt. Any other error aborts the call.
create function pg_temp.call(p_request jsonb) returns jsonb language plpgsql as $$
begin
  return public.send_takeoff_job(p_request);
exception when others then
  return jsonb_build_object('raised', sqlerrm);
end;
$$;
create function pg_temp.staged_rows(p_request uuid) returns bigint language sql as $$
  select count(*) from private.takeoff_send_commands where request_id = p_request
$$;
-- A line the destination refuses with a check of its own, its row in the message (a fixture's trigger).
create function pg_temp.refuse_line() returns trigger language plpgsql as $$
begin
  raise exception using errcode = '23514', message = 'new row for relation "estimate_items" violates check constraint "fixture_check"',
    detail = 'Failing row contains (texte privé fictif).';
end;
$$;
create trigger fixture_refuse_line before insert on public.estimate_items for each row
  when (new.version_id = 'ab240000-0000-4000-8000-000000000130'::uuid) execute function pg_temp.refuse_line();
select pg_temp.sign_in(1);
set local role authenticated;
create temp table checked_answer as
select pg_temp.answer((select body from commands where name = 'to-130') || jsonb_build_object('request_id', pg_temp.fx(153))) as body;
reset role;
drop trigger fixture_refuse_line on public.estimate_items;
select is((select body ->> 'raised' from checked_answer), 'new row for relation "estimate_items" violates check constraint "fixture_check"',
  'an error that is none of the send''s named refusals aborts the preview''s call');
select is((select body -> 'error' from checked_answer), null, 'it is not turned into an answer');
-- A mismatched fingerprint.
select pg_temp.sign_in(1);
set local role authenticated;
select pg_temp.stage_body((select body from commands where name = 'to-130') || jsonb_build_object('request_id', pg_temp.fx(154)));
create temp table mismatched_answer as select pg_temp.call(jsonb_build_object('request_id', pg_temp.fx(154), 'job_id', pg_temp.fx(72),
  'fingerprint', repeat('e', 64))) as body;
reset role;
select results_eq($$select body -> 'error', (select pg_temp.staged_rows(pg_temp.fx(154))) from mismatched_answer$$,
  $$values ('{"code": "TAKEOFF_SEND_PREVIEW_STALE", "reason": "command_not_staged"}'::jsonb, 0::bigint)$$,
  'a preview called with another fingerprint is answered, and its command goes');
-- An expired command.
select pg_temp.sign_in(1);
set local role authenticated;
select pg_temp.stage_body((select body from commands where name = 'to-130') || jsonb_build_object('request_id', pg_temp.fx(155)));
reset role;
update private.takeoff_send_commands set expires_at = statement_timestamp() - interval '1 minute' where request_id = pg_temp.fx(155);
select pg_temp.sign_in(1);
set local role authenticated;
create temp table expired_command_answer as select pg_temp.call(jsonb_build_object('request_id', pg_temp.fx(155),
  'job_id', pg_temp.fx(72), 'fingerprint', repeat('f', 64))) as body;
reset role;
select results_eq($$select body -> 'error', (select pg_temp.staged_rows(pg_temp.fx(155))) from expired_command_answer$$,
  $$values ('{"code": "TAKEOFF_SEND_PREVIEW_STALE", "reason": "command_not_staged"}'::jsonb, 0::bigint)$$,
  'a preview whose command expired is answered, and its command goes');
-- A request that has a receipt (section 5's), staged again as a preview.
insert into commands select 'replayed-preview', pg_temp.command(61, pg_temp.first_draft(100), pg_temp.new_section(110))
  || jsonb_build_object('request_id', (select body -> 'request_id' from commands where name = 'lengths'), 'fingerprint', repeat('a', 64),
    'client', jsonb_build_object('fingerprint', repeat('a', 64), 'preview', true));
select pg_temp.sign_in(1);
set local role authenticated;
select pg_temp.stage_body((select body from commands where name = 'replayed-preview'));
create temp table replayed_answer as select pg_temp.call(jsonb_build_object(
  'request_id', (select body -> 'request_id' from commands where name = 'lengths'), 'job_id', pg_temp.fx(61),
  'fingerprint', repeat('a', 64))) as body;
reset role;
select results_eq($$select body -> 'error', (select pg_temp.staged_rows(((select body ->> 'request_id' from commands
    where name = 'lengths'))::uuid)) from replayed_answer$$,
  $$values ('{"code": "TAKEOFF_SEND_REQUEST_CONFLICT", "reason": null}'::jsonb, 0::bigint)$$,
  'a preview under a request that has a receipt is answered, and its command goes');

-- 16. On engine 1 a takeoff line adds to an earlier line of the same unit only, the unit as the outcome shows it (the
-- description): two kilograms of sand never add to the three bags.
select pg_temp.plan(35, 34, 22, 12);
select pg_temp.prepare(22, 12, 6, 34, 4);
select pg_temp.admit(75, 22, 35, 12, 6);
select pg_temp.measure(97, 75, 12, 34, 'Sable', 2, 'kg');
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids, pg_temp._takeoff_apply_matches,
  pg_temp._takeoff_apply_unmatched;
insert into commands select 'kilograms', pg_temp.command(75, pg_temp.draft(120), pg_temp.existing_section(121),
  (select jsonb_build_array(jsonb_build_object('takeoff_item_id', pg_temp.fx(97), 'estimate_item_id', line.id,
    'expected_updated_at', line.updated_at, 'expected_quantity', line.quantity))
   from public.estimate_items line where line.version_id = pg_temp.fx(120) and line.title = 'Sable'));
select pg_temp.sign_in(6);
set local role authenticated;
create temp table kilograms_answer as
select pg_temp.answer((select body from commands where name = 'kilograms') || jsonb_build_object('request_id', pg_temp.fx(156))) as body;
reset role;
select is((select body -> 'error' from kilograms_answer), '{"code": "TAKEOFF_SEND_PREVIEW_STALE", "reason": "accumulation_changed"}'::jsonb,
  'an addition of kilograms to a line in bags is refused');

-- 17. « No unit » is a field of its own: a free unit written « status:lot » is a unit, shown and compared as such.
select pg_temp.plan(33, 32, 22, 12);
select pg_temp.prepare(22, 12, 6, 32, 5);
select pg_temp.admit(76, 22, 33, 12, 6);
select pg_temp.measure(98, 76, 12, 32, 'Gravier', 1, 'status:lot');
insert into commands values ('literal', pg_temp.command(76, pg_temp.draft(120), pg_temp.existing_section(121)));
select pg_temp.sign_in(6);
set local role authenticated;
create temp table literal_shown as select pg_temp.dry('literal') as outcome;
reset role;
select results_eq($$select line ->> 'title', line ->> 'unit', line ? 'unitless_status', line ->> 'unitless_status'
  from literal_shown cross join jsonb_array_elements(outcome -> 'lines') as line$$,
  $$values ('Gravier'::text, 'status:lot'::text, true, null::text)$$, 'the free unit is the line''s unit, and the line has one');
select is(private.takeoff_send_line_unit(3::smallint, null, 'Texte libre'), null::text,
  'an engine 3 line without a unit code has no unit, whatever its description says');


-- Two readings of the same page on an existing draft. If the job were lost with the
-- source, a send without a page decision could count three washbasins as six.
select pg_temp.affaire(950, 12, 6, 'Copie de la page');
select pg_temp.plan(951, 952, 950, 12);
select pg_temp.prepare(950, 12, 6, 952, 1);
select pg_temp.admit(953, 950, 951, 12, 6);
select pg_temp.measure(954, 953, 12, 952, 'Lavabo', 3, 'u');
select pg_temp.prepare(950, 12, 6, 952, 2);
select pg_temp.admit(955, 950, 951, 12, 6);
select pg_temp.measure(956, 955, 12, 952, 'Lavabo', 3, 'u');
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids,
  pg_temp._takeoff_apply_matches, pg_temp._takeoff_apply_unmatched;
insert into commands values ('source-to-copy', pg_temp.command(953, pg_temp.first_draft(957), pg_temp.new_section(958)));
select pg_temp.sign_in(6);
set local role authenticated;
select pg_temp.confirm('source-to-copy');
set constraints all immediate;
set constraints all deferred;
create temp table page_copy as select public.duplicate_estimate_version(pg_temp.fx(957), false) as id;
savepoint before_source_removal;
select throws_like($$delete from public.estimate_versions where id = pg_temp.fx(957)$$,
  '%ESTIMATE_DRAFT_TAKEOFF_IN_USE%', 'the original draft stays while its copy holds the measured lines');
reset role;
select is((select (private.takeoff_page_contributions(id, pg_temp.fx(955)) ->> 'other_takeoff_line_count')::int from page_copy),
  1, 'the second reading still sees the three washbasins already held on its page');
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids,
  pg_temp._takeoff_apply_matches, pg_temp._takeoff_apply_unmatched;
insert into public.draft_locks(version_id, user_id, tenant_id, expires_at, session_id)
select id, pg_temp.fx(6), pg_temp.fx(12), now() + interval '30 minutes', gen_random_uuid() from page_copy;
insert into commands select 'same-page-copy', pg_temp.command(955, jsonb_build_object('kind','existing_draft','version_id',id),
  pg_temp.new_section(959)) from page_copy;
set local role authenticated;
create temp table repeated_page_preview as
select pg_temp.run(body || jsonb_build_object('request_id', gen_random_uuid())) as preview
from commands where name = 'same-page-copy';
select is((select preview #>> '{error,code}' from repeated_page_preview), 'TAKEOFF_PAGE_ALREADY_APPLIED',
  'the second send tells the owner that the page is already in the estimate');
select pg_temp.confirm('same-page-copy', preview->'outcome')
from repeated_page_preview where preview ? 'outcome';
reset role;
select results_eq($$select count(*),sum(quantity) from public.estimate_items
  where version_id = (select id from page_copy) and item_type = 'line'$$,
  $$values (1::bigint,3::numeric)$$,'the copy holds exactly three washbasins');


rollback to before_source_removal;
reset role;

-- The last send owns the direct FK. The real page reader still sees each earlier
-- measurement in the accumulation's contributions.
select pg_temp.plan(969,970,950,12);
select pg_temp.prepare(950,12,6,970,3);
select pg_temp.admit(971,950,969,12,6);
select pg_temp.measure(972,971,12,970,'Lavabo',2,'u');
insert into public.draft_locks(version_id,user_id,tenant_id,expires_at,session_id)
select id, pg_temp.fx(6),pg_temp.fx(12),now()+interval '30 minutes',gen_random_uuid() from page_copy;
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids, pg_temp._takeoff_apply_matches, pg_temp._takeoff_apply_unmatched;
insert into commands select 'consolidate', pg_temp.command(971,jsonb_build_object('kind','existing_draft','version_id',l.version_id),
jsonb_build_object('kind','existing','id',l.parent_id),jsonb_build_array(jsonb_build_object('takeoff_item_id',pg_temp.fx(972),'estimate_item_id',l.id,
'expected_updated_at',l.updated_at,'expected_quantity',l.quantity))) from public.estimate_items l where l.version_id=(select id from page_copy) and l.item_type='line';
select pg_temp.sign_in(6);
set local role authenticated;
select pg_temp.confirm('consolidate');
reset role;
select is((select quantity from public.estimate_items where version_id=(select id from page_copy) and item_type='line'),5::numeric,'B accumulated two into the three from A');
select results_eq($$select source_job_id,source_metadata #> '{takeoff_contributions,item_ids}' from public.estimate_items where version_id=(select id from page_copy) and item_type='line'$$,
$$select pg_temp.fx(971),jsonb_build_array(pg_temp.fx(954),pg_temp.fx(972))$$,'stored column names B and both takeoff items are recorded');
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids, pg_temp._takeoff_apply_matches, pg_temp._takeoff_apply_unmatched;
insert into commands select 'before-A', pg_temp.command(955,jsonb_build_object('kind','existing_draft','version_id',id),pg_temp.new_section(978)) from page_copy;
set local role authenticated;
select is((select pg_temp.run(body || jsonb_build_object('request_id',gen_random_uuid())) #>> '{error,code}' from commands where name='before-A'),'TAKEOFF_PAGE_ALREADY_APPLIED','A is protected before removal');
select throws_like($$delete from public.estimate_versions where id=pg_temp.fx(957)$$,'%ESTIMATE_DRAFT_TAKEOFF_IN_USE%','a retained contribution from A protects its source');
reset role;
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids, pg_temp._takeoff_apply_matches, pg_temp._takeoff_apply_unmatched;
insert into commands select 'after-A', pg_temp.command(955,jsonb_build_object('kind','existing_draft','version_id',id),pg_temp.new_section(979)) from page_copy;
set local role authenticated;
create temp table after_a as select pg_temp.run(body || jsonb_build_object('request_id',gen_random_uuid())) as result from commands where name='after-A';
select is((select result #>> '{error,code}' from after_a),'TAKEOFF_PAGE_ALREADY_APPLIED','A is still protected after trying to delete it');
select pg_temp.confirm('after-A',result->'outcome') from after_a where result ? 'outcome';
reset role;
select is((select sum(quantity) from public.estimate_items where version_id=(select id from page_copy) and item_type='line'),5::numeric,'the accumulated line and page reread total five');

rollback to before_source_removal;
reset role;

-- The copied section can keep its source after all measured children were removed.
select set_config('miaouffrage.estimate_v3_writer',(select id::text from page_copy),true);
set local role authenticated;
update public.estimate_items set source_provider='takeoff',source_job_id=pg_temp.fx(953)
where version_id=(select id from page_copy) and item_type='section';
delete from public.estimate_items where version_id=(select id from page_copy) and item_type='line';
reset role;
select is((select (private.takeoff_page_contributions(id, pg_temp.fx(955))->>'other_takeoff_line_count')::int from page_copy),0,'section carries zero page contributions');
set local role authenticated;
select lives_ok($$delete from public.estimate_versions where id=pg_temp.fx(957)$$, 'section alone permits source deletion');
select set_config('miaouffrage.estimate_v3_writer','',true);

rollback to before_source_removal;
reset role;

-- Unrelated drafts keep their ordinary lines when this source is removed.
select pg_temp.affaire(960,10,1,'Autre entreprise');
insert into public.estimate_versions(id,tenant_id,project_id,version_number,status,calc_engine_version,margin_multiplier,tax_rate_bp)
values(pg_temp.fx(961),pg_temp.fx(10),pg_temp.fx(960),1,'draft',1,1,0);
insert into public.estimate_items(tenant_id,version_id,item_type,position,title)
select tenant_id,id,'section',99,'Lot témoin' from public.estimate_versions where id in (pg_temp.fx(120),pg_temp.fx(961));
insert into public.estimate_items(tenant_id,version_id,parent_id,item_type,position,title,source_job_id,quantity,
  unit_price_ht_cents,tax_rate_bp,k_fo,h_mo,k_mo,pu_ht_cents,line_total_ht_cents,line_tax_cents,line_total_ttc_cents)
select tenant_id,version_id,id,'line',1,'Ligne témoin',null,1,0,0,1,0,1,0,0,0,0
from public.estimate_items where version_id in (pg_temp.fx(120),pg_temp.fx(961)) and item_type='section' and position=99;
select pg_temp.sign_in(6);
set local role authenticated;
delete from public.estimate_versions where id=(select id from page_copy);
with removed as (
  delete from public.estimate_versions where id = pg_temp.fx(957) returning id
)
select is(count(*), 1::bigint, 'the unrelated drafts permit source removal') from removed;
reset role;
select is((select count(*) from public.estimate_items where version_id in (pg_temp.fx(120),pg_temp.fx(961))
  and title='Ligne témoin' and source_job_id is null), 2::bigint, 'both ordinary lines survived the deletion');

rollback to before_source_removal;
reset role;

-- The receiving affaire has an independent analysis of the same plan bytes.
-- Copy the real section and check its page guard on either side of source deletion.
\ir ../fixtures/estimate-section-copy-payload.sql
select pg_temp.affaire(974,12,6,'Other project within same tenant');
select pg_temp.plan(975,976,974,12);
create or replace function pg_temp.hash(p_file integer) returns text language sql immutable as $$
  select encode(sha256(convert_to('plan fictif ' || (case when p_file=976 then 952 else p_file end), 'UTF8')), 'hex') $$;
select pg_temp.prepare(974,12,6,976,1);
select pg_temp.admit(977,974,975,12,6);
select pg_temp.measure(978,977,12,976,'Lavabo',3,'u');
insert into public.estimate_versions(id,tenant_id,project_id,version_number,status,calc_engine_version,margin_multiplier,tax_rate_bp)
values(pg_temp.fx(9740),pg_temp.fx(12),pg_temp.fx(974),1,'draft',1,1,0);
insert into public.draft_locks(version_id,user_id,tenant_id,expires_at,session_id) values
(pg_temp.fx(9740),pg_temp.fx(6),pg_temp.fx(12),now()+interval '30 minutes',pg_temp.fx(9741));
select pg_temp.sign_in(6);
set local role authenticated;
select public.copy_estimate_items_atomic(pg_temp.fx(9740),pg_temp.fx(9741),pg_temp.cp29_copy((select parent_id from public.estimate_items where version_id=pg_temp.fx(957) and item_type='line'),pg_temp.fx(9740),1));
select results_eq($$select quantity, source_job_id from public.estimate_items
  where version_id=pg_temp.fx(9740) and item_type='line'$$,
  $$values (3::numeric,null::uuid)$$, 'the other affaire receives the three washbasins as an ordinary line');
delete from public.estimate_versions where id=(select id from page_copy);
reset role;
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids, pg_temp._takeoff_apply_matches, pg_temp._takeoff_apply_unmatched;
insert into commands values('before-cross',pg_temp.command(977,pg_temp.draft(9740),pg_temp.new_section(9742)));
set local role authenticated;
select ok((select pg_temp.run(body || jsonb_build_object('request_id',gen_random_uuid())) ? 'outcome'
  from commands where name='before-cross'), 'the receiving affaire holds no page before the source is deleted');
delete from public.estimate_versions where id=pg_temp.fx(957);
reset role;
drop table if exists pg_temp._takeoff_apply_source, pg_temp._takeoff_apply_created_ids, pg_temp._takeoff_apply_matches, pg_temp._takeoff_apply_unmatched;
insert into commands values('after-cross',pg_temp.command(977,pg_temp.draft(9740),pg_temp.new_section(9743)));
set local role authenticated;
create temp table cross_after as select pg_temp.run(body || jsonb_build_object('request_id',gen_random_uuid())) as result from commands where name='after-cross';
select ok((select result ? 'outcome' from cross_after),
  'deleting the source leaves the receiving affaire free to send its own analysis');
select pg_temp.confirm('after-cross', result->'outcome') from cross_after where result ? 'outcome';
reset role;
select results_eq($$select source_job_id,quantity from public.estimate_items where version_id=pg_temp.fx(9740)
  and item_type='line' order by source_job_id nulls first$$,
  $$values (null::uuid,3::numeric),(pg_temp.fx(977),3::numeric)$$,
  'the copied quantity stays ordinary and the confirmed quantity belongs to the receiving analysis');

select * from finish();
rollback;
