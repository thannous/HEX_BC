-- Writes on the radar's alerts and evidences (supabase/migrations/20261224092000_radar_scope_triggers_read_once.sql).
-- Their insert trigger reads the row's estimate as its owner, their update trigger only when the row changes estimate,
-- affaire or company. Every member must get what they got when both read under the member's rights for each row: this
-- file runs each insert, update and delete with today's triggers, then with those former ones, and compares the outcome,
-- the message and the rows left. A hidden estimate must stay indistinguishable from one that does not exist on insert,
-- and an update must never place a row in the radar of an affaire the member may not open.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

\ir ../fixtures/copy-items-estimate.sql

-- Besides the fixture's owner (01, engineer), admin (02), engineer (03), viewer (04) and outsider (05): a director (06)
-- and a platform admin who is not a member (07). The company of the owner is the current one of its members.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('29300000-0000-4000-8000-00000000000' || n)::uuid, 'authenticated',
  'authenticated', 'copy-items-' || n || '@example.test', crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
from generate_series(6, 7) n;
insert into public.tenant_memberships (tenant_id, user_id, role)
values (current_setting('test.tenant_id')::uuid, '29300000-0000-4000-8000-000000000006', 'director');
select set_config('test.other_tenant_id', (select tenant_id::text from public.tenant_memberships
  where user_id = '29300000-0000-4000-8000-000000000005' limit 1), true);
update public.tenant_memberships set is_default = false
where user_id in ('29300000-0000-4000-8000-000000000002', '29300000-0000-4000-8000-000000000003',
  '29300000-0000-4000-8000-000000000004', '29300000-0000-4000-8000-000000000006');
update public.tenant_memberships set is_default = true
where tenant_id = current_setting('test.tenant_id')::uuid
  and user_id in ('29300000-0000-4000-8000-000000000002', '29300000-0000-4000-8000-000000000003',
    '29300000-0000-4000-8000-000000000004', '29300000-0000-4000-8000-000000000006');

-- Five estimates of one line: the owner's (111), a second one its job is linked to (112), a third without a link (113),
-- the one of a colleague's affaire (114, engineer 03) and the one of another company (115, outsider 05).
select count(pg_temp.cp29_version(('29300000-0000-4000-8000-00000000011' || n)::uuid, 1,
  '29300000-0000-4000-8000-000000000001', ('29300000-0000-4000-8000-00000000031' || n)::uuid)) as versions_created
from generate_series(1, 5) n;
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('29300000-0000-4000-8000-000000000014', current_setting('test.tenant_id')::uuid,
   '29300000-0000-4000-8000-000000000003', 'RS affaire of a colleague'),
  ('29300000-0000-4000-8000-000000000015', current_setting('test.other_tenant_id')::uuid,
   '29300000-0000-4000-8000-000000000005', 'RS affaire of another company');
set constraints all immediate;
alter table public.estimate_versions disable trigger user;
alter table public.estimate_items disable trigger user;
update public.estimate_versions set project_id = '29300000-0000-4000-8000-000000000014'
where id = '29300000-0000-4000-8000-000000000114';
update public.estimate_versions set project_id = '29300000-0000-4000-8000-000000000015',
  tenant_id = current_setting('test.other_tenant_id')::uuid
where id = '29300000-0000-4000-8000-000000000115';
update public.estimate_items set tenant_id = current_setting('test.other_tenant_id')::uuid, labor_role_id = null,
  labor_role_atelier_id = null, labor_role_chantier_id = null
where version_id = '29300000-0000-4000-8000-000000000115';
alter table public.estimate_items enable trigger user;
alter table public.estimate_versions enable trigger user;

insert into public.takeoff_jobs (id, tenant_id, estimate_version_id, level, status, source_file_name, created_by)
select ('29300000-0000-4000-8000-00000000050' || n)::uuid, version.tenant_id, version.id, 'B', 'completed',
  'plan-fictif.pdf', project.user_id
from unnest(array[1, 4, 5]) n
join public.estimate_versions version on version.id = ('29300000-0000-4000-8000-00000000011' || n)::uuid
join public.estimate_projects project on project.id = version.project_id;
insert into public.takeoff_version_links (tenant_id, takeoff_job_id, source_version_id, target_version_id)
values (current_setting('test.tenant_id')::uuid, '29300000-0000-4000-8000-000000000501',
  '29300000-0000-4000-8000-000000000111', '29300000-0000-4000-8000-000000000112');

-- One stored alert and one stored evidence on each of the four estimates that have a job.
insert into public.estimate_risk_alerts (tenant_id, project_id, version_id, takeoff_job_id, scope_type, scope_ref,
  scope_label, cause_code, severity, risk_score)
select version.tenant_id, version.project_id, version.id, stored.job, 'lot', 'stored-' || pair.v, 'Lot', 'missing_proof', 'warning', 40
from (values (1, 1), (2, 1), (4, 4), (5, 5)) pair(v, j)
cross join lateral (select ('29300000-0000-4000-8000-00000000050' || pair.j)::uuid as job) stored
join public.estimate_versions version on version.id = ('29300000-0000-4000-8000-00000000011' || pair.v)::uuid;
insert into public.estimate_line_evidences (tenant_id, project_id, version_id, takeoff_job_id, estimate_item_id,
  fingerprint, evidence_type, evidence_kind, label, source_label)
select alert.tenant_id, alert.project_id, alert.version_id, alert.takeoff_job_id, item.id, alert.scope_ref, 'takeoff', 'fact',
  'Preuve', 'Plan'
from public.estimate_risk_alerts alert
join public.estimate_items item on item.version_id = alert.version_id and item.item_type = 'line';

create temporary table rs_actor (label text, actor uuid, platform_admin boolean, role text);
insert into rs_actor values
  ('the owner (engineer)', '29300000-0000-4000-8000-000000000001', false, 'authenticated'),
  ('an admin', '29300000-0000-4000-8000-000000000002', false, 'authenticated'),
  ('an engineer who does not own the affaire', '29300000-0000-4000-8000-000000000003', false, 'authenticated'),
  ('a viewer', '29300000-0000-4000-8000-000000000004', false, 'authenticated'),
  ('a member of another company', '29300000-0000-4000-8000-000000000005', false, 'authenticated'),
  ('a director', '29300000-0000-4000-8000-000000000006', false, 'authenticated'),
  ('the platform admin, outside the company', '29300000-0000-4000-8000-000000000007', true, 'authenticated'),
  ('a request without a user', null, false, 'authenticated'),
  ('an anonymous request', null, false, 'anon'),
  ('the service role', null, false, 'service_role');

-- The estimate and the job a row names, and the company and affaire it claims: those of its estimate, false ones, none.
create temporary table rs_target (label text, version_id uuid, job_id uuid);
insert into rs_target values
  ('its own estimate', '29300000-0000-4000-8000-000000000111', '29300000-0000-4000-8000-000000000501'),
  ('the linked estimate', '29300000-0000-4000-8000-000000000112', '29300000-0000-4000-8000-000000000501'),
  ('an estimate without a link', '29300000-0000-4000-8000-000000000113', '29300000-0000-4000-8000-000000000501'),
  ('a colleague''s estimate', '29300000-0000-4000-8000-000000000114', '29300000-0000-4000-8000-000000000501'),
  ('a colleague''s estimate and job', '29300000-0000-4000-8000-000000000114', '29300000-0000-4000-8000-000000000504'),
  ('the estimate of another company', '29300000-0000-4000-8000-000000000115', '29300000-0000-4000-8000-000000000501'),
  ('the estimate and job of another company', '29300000-0000-4000-8000-000000000115', '29300000-0000-4000-8000-000000000505'),
  ('an unknown estimate', '29300000-0000-4000-8000-000000000119', '29300000-0000-4000-8000-000000000501');
create temporary table rs_claim (label text, tenant_id uuid, project_id uuid);
insert into rs_claim values
  ('the owner''s company and affaire', current_setting('test.tenant_id')::uuid, '29300000-0000-4000-8000-000000000010'),
  ('a colleague''s affaire', current_setting('test.tenant_id')::uuid, '29300000-0000-4000-8000-000000000014'),
  ('another company', current_setting('test.other_tenant_id')::uuid, '29300000-0000-4000-8000-000000000010'),
  ('another company and its affaire', current_setting('test.other_tenant_id')::uuid, '29300000-0000-4000-8000-000000000015'),
  ('unknown ones', '29300000-0000-4000-8000-000000000999', '29300000-0000-4000-8000-000000000998'),
  ('none', null, null);

-- `ordinary_only`: a false company or affaire is refused the same way whatever the company's rights.
create temporary table rs_write (n serial, relation text, operation text, label text, statement text, ordinary_only boolean);
insert into rs_write (relation, operation, label, ordinary_only, statement)
select 'estimate_risk_alerts', 'insert', format('%s, claiming %s', target.label, claim.label), claim.label <> 'none',
  format('insert into public.estimate_risk_alerts (tenant_id, project_id, version_id, takeoff_job_id, scope_type, '
    'scope_ref, scope_label, cause_code, severity, risk_score) values (%L, %L, %L, %L, ''lot'', ''new'', ''Lot'', '
    '''missing_proof'', ''warning'', 40)', claim.tenant_id, claim.project_id, target.version_id, target.job_id)
from rs_target target cross join rs_claim claim;
insert into rs_write (relation, operation, label, ordinary_only, statement)
select 'estimate_line_evidences', 'insert', format('%s, claiming %s', target.label, claim.label), claim.label <> 'none',
  format('insert into public.estimate_line_evidences (tenant_id, project_id, version_id, takeoff_job_id, '
    'estimate_item_id, fingerprint, evidence_type, evidence_kind, label, source_label) values (%L, %L, %L, %L, %L, '
    '''new'', ''takeoff'', ''fact'', ''Preuve'', ''Plan'')', claim.tenant_id, claim.project_id, target.version_id,
    target.job_id, coalesce(
      (select id from public.estimate_items where version_id = target.version_id and item_type = 'line'),
      (select id from public.estimate_items where version_id = '29300000-0000-4000-8000-000000000111' and item_type = 'line')))
from rs_target target cross join rs_claim claim;
-- An upsert on the stored alert or evidence of the estimate: a conflict must not tell that the hidden row exists.
insert into rs_write (relation, operation, label, ordinary_only, statement)
select relation, 'insert', target.label || ', again', false,
  replace(write.statement, '''new''', format('''stored-%s''', right(target.version_id::text, 1))) || ' on conflict do nothing'
from unnest(array['estimate_risk_alerts', 'estimate_line_evidences']) relation
cross join rs_target target
join rs_write write using (relation)
where write.label = target.label || ', claiming none';
-- With a filter, Postgres also asks the select policy for the row written; without one, only the update policy.
insert into rs_write (relation, operation, label, ordinary_only, statement)
select relation, 'update', change.label || filter.label, change.claims,
  format('update public.%I set %s%s', relation, change.assignment, filter.condition)
from unnest(array['estimate_risk_alerts', 'estimate_line_evidences']) relation
cross join lateral (
  select 'the date only' as label, 'updated_at = now()' as assignment, false as claims where relation = 'estimate_risk_alerts'
  union all select 'the reason only', 'invalidation_reason = ''Test''', false where relation = 'estimate_line_evidences'
  union all select 'to ' || target.label, format('version_id = %L, takeoff_job_id = %L', target.version_id, target.job_id), false
    from rs_target target
  union all select 'claiming ' || claim.label, format('tenant_id = %L, project_id = %L', claim.tenant_id, claim.project_id), true
    from rs_claim claim
  union all select format('to %s, claiming %s', target.label, claim.label),
    format('version_id = %L, takeoff_job_id = %L, tenant_id = %L, project_id = %L', target.version_id, target.job_id,
      claim.tenant_id, claim.project_id), true
    from rs_target target cross join rs_claim claim
    where claim.label in ('a colleague''s affaire', 'another company and its affaire')
) change
cross join (values ('', ''), (' (filtered)', ' where version_id is not null')) filter(label, condition);
insert into rs_write (relation, operation, label, ordinary_only, statement)
select relation, 'delete', 'every row' || filter.label, false, format('delete from public.%I%s', relation, filter.condition)
from unnest(array['estimate_risk_alerts', 'estimate_line_evidences']) relation
cross join (values ('', ''), (' (filtered)', ' where version_id is not null')) filter(label, condition);

-- What `p_statement` gives the caller, then the rows it leaves: every write is undone.
create function pg_temp.rs_outcome(p_actor uuid, p_platform_admin boolean, p_role text, p_relation text, p_statement text)
returns text language plpgsql as $$
declare
  changed bigint;
  rows_left text;
  outcome text;
begin
  begin
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', p_role, 'app_metadata',
      case when p_platform_admin then '{"role":"admin"}'::jsonb else '{}'::jsonb end)::text, true);
    perform set_config('role', p_role, true);
    execute p_statement;
    get diagnostics changed = row_count;
    perform set_config('role', 'none', true);
    execute format('select string_agg(distinct format(''%%s/%%s/%%s/%%s'', right(version_id::text, 3), '
      'right(project_id::text, 3), right(takeoff_job_id::text, 3), tenant_id), '' '') from public.%I', p_relation)
      into rows_left;
    raise exception using errcode = 'RS000', message = format('%s changed, left: %s', changed, rows_left);
  exception when others then
    outcome := case when sqlstate = 'RS000' then sqlerrm else sqlstate || ' ' || sqlerrm end;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return outcome;
end
$$;

create temporary table rs_result (triggers text, state text, actor text, n integer, outcome text);
create function pg_temp.rs_run(p_triggers text, p_state text) returns bigint language sql as $$
  with ran as (
    insert into rs_result
    select p_triggers, p_state, actor.label, write.n,
      pg_temp.rs_outcome(actor.actor, actor.platform_admin, actor.role, write.relation, write.statement)
    from rs_actor actor cross join rs_write write
    where p_state = 'ordinary' or not write.ordinary_only
    returning 1
  )
  select count(*) from ran
$$;

-- An ordinary company, then one that withdraws the engineers' and admins' right to open affaires, then an inactive one.
select pg_temp.rs_run('today', 'ordinary') > 0 as ran;
insert into private.tenant_role_revisions (tenant_id, revision, actor_id, roles)
values (current_setting('test.tenant_id')::uuid, 1, '29300000-0000-4000-8000-000000000002',
  '{"engineer":{"open":"none"},"admin":{"open":"own"}}'::jsonb);
select pg_temp.rs_run('today', 'restricted') > 0 as ran;
update public.tenants set is_active = false where id = current_setting('test.tenant_id')::uuid;
select pg_temp.rs_run('today', 'inactive') > 0 as ran;

-- The former triggers: both read the estimate under the member's rights, for every row inserted or updated.
drop trigger set_estimate_risk_alerts_scope on public.estimate_risk_alerts;
drop trigger set_estimate_risk_alerts_scope_on_update on public.estimate_risk_alerts;
drop trigger set_estimate_line_evidences_scope on public.estimate_line_evidences;
drop trigger set_estimate_line_evidences_scope_on_update on public.estimate_line_evidences;
create trigger set_estimate_risk_alerts_scope before insert or update on public.estimate_risk_alerts
  for each row execute function public.assign_estimate_risk_alerts_scope();
create trigger set_estimate_line_evidences_scope before insert or update on public.estimate_line_evidences
  for each row execute function public.assign_estimate_line_evidences_scope();
select ok(not prosecdef, proname || ' reads the estimate under the member''s rights')
from pg_proc where oid in ('public.assign_estimate_risk_alerts_scope()'::regprocedure,
  'public.assign_estimate_line_evidences_scope()'::regprocedure);
select pg_temp.rs_run('former', 'inactive') > 0 as ran;
update public.tenants set is_active = true where id = current_setting('test.tenant_id')::uuid;
select pg_temp.rs_run('former', 'restricted') > 0 as ran;
-- The revisions of a company's rights are kept forever: a second one gives them all back.
insert into private.tenant_role_revisions (tenant_id, revision, actor_id, roles)
values (current_setting('test.tenant_id')::uuid, 2, '29300000-0000-4000-8000-000000000002',
  '{"engineer":{"open":"all"},"admin":{"open":"all"},"director":{"open":"all"},"viewer":{"open":"all"}}'::jsonb);
select pg_temp.rs_run('former', 'ordinary') > 0 as ran;

select is(
  (select string_agg(format('%s / %s: %s -> %s', write.operation, write.label, former.outcome, today.outcome), E'\n'
      order by write.n)
    from rs_result today
    join rs_result former using (state, actor, n)
    join rs_write write using (n)
    where today.triggers = 'today' and former.triggers = 'former'
      -- An anonymous request is refused by the policies instead of by the grants of estimate_versions: same code.
      and case when actor = 'an anonymous request' then left(today.outcome, 5) is distinct from left(former.outcome, 5)
        else today.outcome is distinct from former.outcome end
      and state = states.state and actor = member.label and write.relation = relations.relation),
  null, format('%s, %s company: every write on %s ends as before', member.label, states.state, relations.relation))
from rs_actor member
cross join (values ('ordinary'), ('restricted'), ('inactive')) states(state)
cross join (values ('estimate_risk_alerts'), ('estimate_line_evidences')) relations(relation);
select is((select count(*) from rs_result), (select count(*) * 2 + 4 * count(*) filter (where not ordinary_only)
  from rs_actor cross join rs_write), 'every write was tried with both kinds of triggers');

-- What each member gets today, so that two identical refusals do not pass for a working write.
create function pg_temp.rs_accepts(p_operation text, p_relation text, p_label text) returns text language sql as $$
  select coalesce(string_agg(result.actor, ', ' order by result.actor collate "C"), 'nobody')
  from rs_result result join rs_write write using (n)
  where result.triggers = 'today' and result.state = 'ordinary' and write.operation = p_operation
    and write.relation = p_relation and write.label = p_label
    and result.outcome like '% changed, %' and result.outcome not like '0 changed, %'
$$;
select is(pg_temp.rs_accepts('insert', relation, target || ', claiming ' || claim.label), accepted,
  format('insert into %s, %s, claiming %s', relation, target, claim.label))
from unnest(array['estimate_risk_alerts', 'estimate_line_evidences']) relation
cross join (values
  ('its own estimate', 'an admin, the owner (engineer), the service role'),
  ('the linked estimate', 'an admin, the owner (engineer), the service role'),
  ('an estimate without a link', 'the service role'),
  ('a colleague''s estimate', 'the service role'),
  ('a colleague''s estimate and job', 'an admin, an engineer who does not own the affaire, the service role'),
  ('the estimate of another company', 'the service role'),
  ('the estimate and job of another company', 'a member of another company, the service role'),
  ('an unknown estimate', 'nobody')) expected(target, accepted)
cross join rs_claim claim;
select ok(result.outcome like format('%% %s/010/501/%s%%', '111', current_setting('test.tenant_id')),
  format('the owner''s insert into %s, claiming %s, takes the company and affaire of its estimate', write.relation, claim.label))
from rs_result result join rs_write write using (n)
join rs_claim claim on write.label = 'its own estimate, claiming ' || claim.label
where result.triggers = 'today' and result.state = 'ordinary' and result.actor = 'the owner (engineer)'
  and write.operation = 'insert';

-- An estimate the member may not read gives the answer of an unknown one: nothing tells that it exists.
select is(
  (select count(distinct result.outcome) from rs_result result join rs_write write using (n)
    where result.triggers = 'today' and result.actor = member.label and write.operation = 'insert'
      and write.relation = relations.relation
      and (write.label like 'an unknown estimate, %' or write.label like 'the estimate of another company, %'
        or write.label like 'the estimate and job of another company, %' or write.label like 'a colleague''s estimate%')),
  1::bigint, format('%s: %s gives one answer for a hidden or an unknown estimate', member.label, relations.relation))
from rs_actor member
cross join (values ('estimate_risk_alerts'), ('estimate_line_evidences')) relations(relation)
where member.label in ('the owner (engineer)', 'a viewer', 'a director', 'a request without a user', 'an anonymous request');

select is((select result.outcome like '0 changed, %' from rs_result result join rs_write write using (n)
    where result.triggers = 'today' and result.state = 'ordinary' and result.actor = 'the owner (engineer)'
      and write.relation = relations.relation and write.label = 'its own estimate, again'),
  true, format('the upsert on %s meets the stored row', relations.relation))
from (values ('estimate_risk_alerts'), ('estimate_line_evidences')) relations(relation);

-- An update never copies onto a row the affaire of an estimate the member may not read: only what they claimed is there.
select is(
  (select string_agg(write.label || ': ' || result.outcome, E'\n') from rs_result result join rs_write write using (n)
    where result.triggers = 'today' and result.actor = 'the owner (engineer)' and write.operation = 'update'
      and write.relation = relations.relation and result.outcome ~ '11[45]/01[45]/501'
      and write.label !~ 'claiming (a colleague|another company and its)'),
  null, format('the owner''s rows of %s do not take a colleague''s affaire', relations.relation))
from (values ('estimate_risk_alerts'), ('estimate_line_evidences')) relations(relation);
select is(pg_temp.rs_accepts('delete', relation, 'every row'), 'the service role',
  format('nobody but the service role deletes from %s', relation))
from unnest(array['estimate_risk_alerts', 'estimate_line_evidences']) relation;

select ok(prosecdef and proconfig = array['search_path=""']
    and not has_function_privilege('anon', oid, 'execute') and not has_function_privilege('authenticated', oid, 'execute')
    and not has_function_privilege('service_role', oid, 'execute'),
  'private.assign_radar_row_scope runs as its owner, with an empty search_path, and nobody may call it')
from pg_proc where oid = 'private.assign_radar_row_scope()'::regprocedure;

select * from finish();
rollback;
