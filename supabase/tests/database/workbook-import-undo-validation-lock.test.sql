-- TI-711, lot 8: the database refuses to validate a draft while its import is being undone, on every path, without
-- a deadlock against the undo pages or the import's own article chunks.
--
-- Failure modes:
--   S  a draft of an import whose undo has started and not ended is validated: by public.validate_draft_products,
--      by a direct update of the article (an administrator), or by a server writer without a user; or a statement
--      mixing it with other drafts validates part of them;
--   A  a draft is refused when its undo has ended, when it belongs to another import or to none, or an edit that
--      does not validate it is refused;
--   C  a validation and an undo page deadlock, or the undo deletes a draft a validation committed, or a validation
--      gets through once an undo has started; a row held by an undo with nothing left to do refuses a draft that
--      undo kept; an import chunk in flight blocks a validation of the same import, or the reverse.
--   N  the refusal does not name the import (its id in the detail).
-- Fixtures are committed so independent sessions see them, and removed at the end.
begin;

create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create temp table lock_connection as
select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as conn;
select is(extensions.dblink_connect(session.name, (select conn from lock_connection)), 'OK',
  format('%s connected', session.name))
from (values ('lock_validate'), ('lock_undo'), ('lock_holder')) as session(name);

-- 8001 is the administrator who started every batch. Batches ...0010 to ...0016, articles ...01NN.
select is(extensions.dblink_exec('lock_holder', $setup$
begin;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', 'a7118000-0000-4000-8000-000000008001', 'authenticated',
  'authenticated', 'workbook-undo-lock-admin@example.test', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now(),
  '', '', '', '');
select set_config('undo_lock.tenant_id', tenant_id::text, false)
from public.tenant_memberships where user_id = 'a7118000-0000-4000-8000-000000008001' and is_default;
insert into public.supply_types (id, tenant_id, code, name)
values ('a7118000-0000-4000-8000-000000000020', current_setting('undo_lock.tenant_id')::uuid, 'TI711-L8', 'Tuyauterie fictive');
insert into public.catalogue_import_batches (id, tenant_id, kind, created_by)
select batch.id, current_setting('undo_lock.tenant_id')::uuid, 'workbook_articles', 'a7118000-0000-4000-8000-000000008001'
from (values ('a7118000-0000-4000-8000-000000000010'::uuid), ('a7118000-0000-4000-8000-000000000011'::uuid),
  ('a7118000-0000-4000-8000-000000000012'::uuid), ('a7118000-0000-4000-8000-000000000013'::uuid),
  ('a7118000-0000-4000-8000-000000000014'::uuid), ('a7118000-0000-4000-8000-000000000015'::uuid),
  ('a7118000-0000-4000-8000-000000000016'::uuid), ('a7118000-0000-4000-8000-000000000017'::uuid)) as batch(id);
set local role authenticated;
set local request.jwt.claim.sub = 'a7118000-0000-4000-8000-000000008001';
insert into public.products (id, designation, unit, unit_price_cents, catalogue_status, import_batch_id, product_type,
  material, supply_type_id)
select fixture.id, fixture.designation, 'u', 0, 'draft', fixture.batch_id, 'Tube', 'Inox fictif',
  'a7118000-0000-4000-8000-000000000020'
from (values
  ('a7118000-0000-4000-8000-000000000101'::uuid, 'Tube en annulation 1', 'a7118000-0000-4000-8000-000000000010'::uuid),
  ('a7118000-0000-4000-8000-000000000102'::uuid, 'Tube en annulation 2', 'a7118000-0000-4000-8000-000000000010'::uuid),
  ('a7118000-0000-4000-8000-000000000103'::uuid, 'Tube gardé par une annulation finie', 'a7118000-0000-4000-8000-000000000011'::uuid),
  ('a7118000-0000-4000-8000-000000000104'::uuid, 'Tube d’un autre import', 'a7118000-0000-4000-8000-000000000012'::uuid),
  ('a7118000-0000-4000-8000-000000000105'::uuid, 'Tube sans import', null),
  ('a7118000-0000-4000-8000-000000000106'::uuid, 'Tube course 1a', 'a7118000-0000-4000-8000-000000000013'::uuid),
  ('a7118000-0000-4000-8000-000000000107'::uuid, 'Tube course 1b', 'a7118000-0000-4000-8000-000000000013'::uuid),
  ('a7118000-0000-4000-8000-000000000108'::uuid, 'Tube course 2a', 'a7118000-0000-4000-8000-000000000014'::uuid),
  ('a7118000-0000-4000-8000-000000000109'::uuid, 'Tube course 2b', 'a7118000-0000-4000-8000-000000000014'::uuid),
  ('a7118000-0000-4000-8000-000000000111'::uuid, 'Tube course 3a', 'a7118000-0000-4000-8000-000000000015'::uuid),
  ('a7118000-0000-4000-8000-000000000112'::uuid, 'Tube course 3b', 'a7118000-0000-4000-8000-000000000015'::uuid),
  ('a7118000-0000-4000-8000-000000000117'::uuid, 'Tube course 3c', 'a7118000-0000-4000-8000-000000000015'::uuid),
  ('a7118000-0000-4000-8000-000000000113'::uuid, 'Tube lot 4a', 'a7118000-0000-4000-8000-000000000016'::uuid),
  ('a7118000-0000-4000-8000-000000000114'::uuid, 'Tube lot 4b', 'a7118000-0000-4000-8000-000000000016'::uuid),
  ('a7118000-0000-4000-8000-000000000118'::uuid, 'Tube course 1c', 'a7118000-0000-4000-8000-000000000017'::uuid),
  ('a7118000-0000-4000-8000-000000000119'::uuid, 'Tube course 1d', 'a7118000-0000-4000-8000-000000000017'::uuid),
  ('a7118000-0000-4000-8000-000000000120'::uuid, 'Tube course 1e', 'a7118000-0000-4000-8000-000000000017'::uuid)
) as fixture(id, designation, batch_id);
reset role;
-- Batch ...0010 is being undone; the undo of ...0011 has ended and kept its draft.
update public.catalogue_import_batches set undo_started_at = now()
where id = 'a7118000-0000-4000-8000-000000000010';
update public.catalogue_import_batches
set undo_started_at = now(), undone_at = now(), undone_by = 'a7118000-0000-4000-8000-000000008001'
where id = 'a7118000-0000-4000-8000-000000000011';

-- Holds a validation between the lock of its articles and its UPDATE, so an undo page can take the batch meanwhile.
create function private.pause_undo_validation_lock_test() returns trigger language plpgsql as $pause$
begin
  if current_setting('undo_lock.pause', true) = 'on' then
    perform pg_catalog.pg_advisory_xact_lock(711, 808);
  end if;
  return null;
end;
$pause$;
create trigger pause_undo_validation_lock_test before update on public.products
for each statement execute function private.pause_undo_validation_lock_test();
commit;
$setup$), 'COMMIT', 'lock fixtures committed');

select is(extensions.dblink_exec(session.name, $claims$
set role authenticated;
set request.jwt.claim.sub = 'a7118000-0000-4000-8000-000000008001';
set statement_timeout = '15s'
$claims$), 'SET', format('%s acts as the fixture administrator', session.name))
from (values ('lock_validate'), ('lock_undo')) as session(name);
select is(extensions.dblink_exec('lock_holder', $$set statement_timeout = '15s'$$), 'SET',
  'the holder stays a server session without a user');

create temp table lock_pids as
select session.name, remote.pid
from (values ('lock_validate'), ('lock_undo'), ('lock_holder')) as session(name)
cross join lateral extensions.dblink(session.name, 'select pg_backend_pid()') as remote(pid integer);

create function pg_temp.waits_for(waiter text, blocker text)
returns boolean language plpgsql as $$
declare
  waiting_pid integer := (select pid from lock_pids where name = waiter);
  blocking_pid integer := (select pid from lock_pids where name = blocker);
begin
  for attempt in 1..200 loop
    if blocking_pid = any(pg_catalog.pg_blocking_pids(waiting_pid)) then
      return true;
    end if;
    perform pg_catalog.pg_sleep(0.025);
  end loop;
  return false;
end;
$$;

create function pg_temp.validate_sql(p_ids text[])
returns text language sql immutable as $$
  select format('select public.validate_draft_products(%L::uuid[])', p_ids)
$$;

-- The detail of a refusal, through dblink (which passes the remote detail on).
create function pg_temp.refusal_detail(p_conn text, p_sql text)
returns text language plpgsql as $$
declare
  refusal_detail text;
begin
  perform * from extensions.dblink(p_conn, p_sql) as response(result jsonb);
  return 'accepted';
exception when others then
  get stacked diagnostics refusal_detail = pg_exception_detail;
  return sqlstate || ' ' || coalesce(refusal_detail, '');
end;
$$;

create function pg_temp.statuses(p_ids text[])
returns text language sql as $$
  select string_agg(status, ',' order by id) from extensions.dblink('lock_holder', format(
    'select id, catalogue_status from public.products where id = any(%L::uuid[])', p_ids)) as remote(id uuid, status text)
$$;

-- ---------------------------------------------------------------------------
-- S. Refused while the undo of the draft's import has started and not ended, whatever the path.
-- ---------------------------------------------------------------------------
select throws_ok(
  format('select * from extensions.dblink(%L, %L) as response(result jsonb)', 'lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000101'])),
  '55000', 'CATALOGUE_IMPORT_UNDO_IN_PROGRESS', 'S: validate_draft_products refuses a draft of an import being undone'
);
select throws_ok(
  format('select * from extensions.dblink(%L, %L) as response(result jsonb)', 'lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000101', 'a7118000-0000-4000-8000-000000000102'])),
  '55000', 'CATALOGUE_IMPORT_UNDO_IN_PROGRESS', 'S: the drafts of that import named together (the server''s by-import path) are refused'
);
select throws_ok(
  format('select * from extensions.dblink(%L, %L) as response(result jsonb)', 'lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000104', 'a7118000-0000-4000-8000-000000000101'])),
  '55000', 'CATALOGUE_IMPORT_UNDO_IN_PROGRESS', 'S: a statement mixing it with a draft of another import is refused as a whole'
);
select throws_ok(
  $$select extensions.dblink_exec('lock_validate', 'update public.products set catalogue_status = ''validated''
    where id = ''a7118000-0000-4000-8000-000000000102''')$$,
  '55000', 'CATALOGUE_IMPORT_UNDO_IN_PROGRESS', 'S: a direct update by the administrator is refused'
);
select throws_ok(
  $$select extensions.dblink_exec('lock_holder', 'update public.products set catalogue_status = ''validated''
    where id = ''a7118000-0000-4000-8000-000000000101''')$$,
  '55000', 'CATALOGUE_IMPORT_UNDO_IN_PROGRESS', 'S: a server writer without a user is refused'
);
select is(pg_temp.refusal_detail('lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000104', 'a7118000-0000-4000-8000-000000000101'])),
  '55000 a7118000-0000-4000-8000-000000000010', 'N: the refusal names the import being undone in its detail');
select is(pg_temp.statuses(array['a7118000-0000-4000-8000-000000000101', 'a7118000-0000-4000-8000-000000000102',
  'a7118000-0000-4000-8000-000000000104']), 'draft,draft,draft', 'S: nothing was validated, the other import''s draft included');

-- ---------------------------------------------------------------------------
-- A. Everything else is accepted as before.
-- ---------------------------------------------------------------------------
select is(extensions.dblink_exec('lock_validate', $$update public.products set designation = 'Tube en annulation, renommé'
  where id = 'a7118000-0000-4000-8000-000000000101'$$), 'UPDATE 1', 'A: an edit that does not validate the draft is accepted');
select is((select result from extensions.dblink('lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000103'])) as response(result jsonb)),
  '{"validated": 1, "incomplete": 0, "skipped": 0}'::jsonb, 'A: the draft an ended undo kept is validated');
select is((select result from extensions.dblink('lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000104'])) as response(result jsonb)),
  '{"validated": 1, "incomplete": 0, "skipped": 0}'::jsonb, 'A: a draft of another import is validated');
select is(extensions.dblink_exec('lock_validate', $$update public.products set catalogue_status = 'validated'
  where id = 'a7118000-0000-4000-8000-000000000105'$$), 'UPDATE 1', 'A: a draft of no import is validated directly');

-- The undo of ...0010 ends: it removes the untouched draft and keeps the one with a usual name, which then validates.
select is(extensions.dblink_exec('lock_validate', $$insert into public.product_aliases (product_id, alias, alias_key)
  values ('a7118000-0000-4000-8000-000000000102', 'Tube atelier fictif', 'tube atelier fictif')$$), 'INSERT 0 1',
  'A: the second draft gains a usual name');
select is((select result from extensions.dblink('lock_undo',
    $$select public.undo_catalogue_import_batch('a7118000-0000-4000-8000-000000000010')$$) as response(result jsonb)),
  '{"deleted": 1, "kept": 1, "done": true}'::jsonb, 'A: the undo ends and keeps the named draft');
-- A second undo call has nothing left to do but still holds the batch row until it commits: the kept draft is
-- validated meanwhile, not refused.
select is(extensions.dblink_exec('lock_undo', 'begin'), 'BEGIN', 'A: a second undo call opens a transaction');
select is((select result from extensions.dblink('lock_undo',
    $$select public.undo_catalogue_import_batch('a7118000-0000-4000-8000-000000000010')$$) as response(result jsonb)),
  '{"deleted": 0, "kept": 0, "done": true}'::jsonb, 'A: the second undo call holds the row of the undone batch');
select is((select result from extensions.dblink('lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000102'])) as response(result jsonb)),
  '{"validated": 1, "incomplete": 0, "skipped": 0}'::jsonb,
  'A: once the undo has ended, what it kept is validated, even while an undo call holds the batch row');
select is(extensions.dblink_exec('lock_undo', 'commit'), 'COMMIT', 'A: the second undo call commits');

-- ---------------------------------------------------------------------------
-- C1. Articles first, then the batch: the validation holds its articles, an undo page takes the batch and waits for
-- them. The validation never waits for the batch (that would deadlock).
--   C1a. First page, not committed: the undo has not started for anyone else. The validation is accepted, as if it
--        had committed before the page; the page then keeps the draft it validated.
--   C1b. A later page, the undo started: the validation is refused at once, and the page removes the draft.
-- ---------------------------------------------------------------------------
create function pg_temp.paused_validation_meets_undo(p_draft text, p_batch text)
returns boolean language plpgsql as $$
begin
  perform extensions.dblink_exec('lock_holder',
    'begin; do $lock$ begin perform pg_catalog.pg_advisory_xact_lock(711, 808); end; $lock$;');
  perform extensions.dblink_exec('lock_validate', 'set undo_lock.pause = on');
  perform extensions.dblink_send_query('lock_validate', pg_temp.validate_sql(array[p_draft]));
  if not pg_temp.waits_for('lock_validate', 'lock_holder') then return false; end if;
  perform extensions.dblink_send_query('lock_undo', format('select public.undo_catalogue_import_batch(%L)', p_batch));
  if not pg_temp.waits_for('lock_undo', 'lock_validate') then return false; end if;
  perform extensions.dblink_exec('lock_holder', 'commit');
  return true;
end;
$$;

select ok(pg_temp.paused_validation_meets_undo('a7118000-0000-4000-8000-000000000106', 'a7118000-0000-4000-8000-000000000013'),
  'C1a: the validation holds its draft and pauses; a first undo page holds the batch and waits for that draft');
select is((select result from extensions.dblink_get_result('lock_validate') as response(result jsonb)),
  '{"validated": 1, "incomplete": 0, "skipped": 0}'::jsonb, 'C1a: the validation does not wait for the batch and is accepted');
select count(*) from extensions.dblink_get_result('lock_validate') as response(result jsonb);
select is((select result from extensions.dblink_get_result('lock_undo') as response(result jsonb)),
  '{"deleted": 1, "kept": 1, "done": true}'::jsonb, 'C1a: the undo page keeps the validated draft and removes the other');
select count(*) from extensions.dblink_get_result('lock_undo') as response(result jsonb);
select is(pg_temp.statuses(array['a7118000-0000-4000-8000-000000000106', 'a7118000-0000-4000-8000-000000000107']),
  'validated', 'C1a: the validated draft survives the undo');

select is((select result from extensions.dblink('lock_undo',
    $$select public.undo_catalogue_import_batch('a7118000-0000-4000-8000-000000000017', 1)$$) as response(result jsonb)),
  '{"deleted": 1, "kept": 0, "done": false}'::jsonb, 'C1b: a first undo page commits: the undo has started');
select ok(pg_temp.paused_validation_meets_undo('a7118000-0000-4000-8000-000000000119', 'a7118000-0000-4000-8000-000000000017'),
  'C1b: the validation holds its draft and pauses; the next undo page holds the batch and waits for that draft');
select throws_ok(
  $$select * from extensions.dblink_get_result('lock_validate') as response(result jsonb)$$,
  '55000', 'CATALOGUE_IMPORT_UNDO_IN_PROGRESS', 'C1b: the validation is refused at once, not deadlocked'
);
select count(*) from extensions.dblink_get_result('lock_validate', false) as response(result jsonb);
select is((select result from extensions.dblink_get_result('lock_undo') as response(result jsonb)),
  '{"deleted": 2, "kept": 0, "done": true}'::jsonb, 'C1b: the undo page goes on and removes both remaining drafts');
select count(*) from extensions.dblink_get_result('lock_undo') as response(result jsonb);
select is(extensions.dblink_exec('lock_validate', 'reset undo_lock.pause'), 'RESET', 'C1: the pause is disarmed');

-- ---------------------------------------------------------------------------
-- C2. Validation first: the undo page waits for its share of the batch, then keeps what it validated.
-- ---------------------------------------------------------------------------
select is(extensions.dblink_exec('lock_validate', 'begin'), 'BEGIN', 'C2: the validation opens a transaction');
select is((select result from extensions.dblink('lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000108'])) as response(result jsonb)),
  '{"validated": 1, "incomplete": 0, "skipped": 0}'::jsonb, 'C2: one draft is validated, not yet committed');
select is(extensions.dblink_send_query('lock_undo',
  $$select public.undo_catalogue_import_batch('a7118000-0000-4000-8000-000000000014')$$), 1, 'C2: an undo page starts');
select ok(pg_temp.waits_for('lock_undo', 'lock_validate'), 'C2: the undo page waits for the validation');
select is(extensions.dblink_exec('lock_validate', 'commit'), 'COMMIT', 'C2: the validation commits');
select is((select result from extensions.dblink_get_result('lock_undo') as response(result jsonb)),
  '{"deleted": 1, "kept": 1, "done": true}'::jsonb, 'C2: the undo keeps the validated article and removes the other');
select count(*) from extensions.dblink_get_result('lock_undo') as response(result jsonb);
select is(pg_temp.statuses(array['a7118000-0000-4000-8000-000000000108', 'a7118000-0000-4000-8000-000000000109']),
  'validated', 'C2: the validated article survives the undo');

-- ---------------------------------------------------------------------------
-- C3. The first page of an undo runs, not committed (the row says it has not started yet): a validation of a draft
-- outside that page is accepted, as if it had committed before the page, and the undo keeps it. Once the page has
-- committed, validations are refused until the undo ends.
-- ---------------------------------------------------------------------------
select is(extensions.dblink_exec('lock_undo', 'begin'), 'BEGIN', 'C3: the undo opens a transaction');
select is((select result from extensions.dblink('lock_undo',
    $$select public.undo_catalogue_import_batch('a7118000-0000-4000-8000-000000000015', 1)$$) as response(result jsonb)),
  '{"deleted": 1, "kept": 0, "done": false}'::jsonb, 'C3: a first page of one article runs, not yet committed');
select is((select result from extensions.dblink('lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000112'])) as response(result jsonb)),
  '{"validated": 1, "incomplete": 0, "skipped": 0}'::jsonb, 'C3: a validation during that page does not wait and is accepted');
select is(extensions.dblink_exec('lock_undo', 'commit'), 'COMMIT', 'C3: the first page commits');
select throws_ok(
  format('select * from extensions.dblink(%L, %L) as response(result jsonb)', 'lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000117'])),
  '55000', 'CATALOGUE_IMPORT_UNDO_IN_PROGRESS', 'C3: between two pages, a validation is refused'
);
select is((select result from extensions.dblink('lock_undo',
    $$select public.undo_catalogue_import_batch('a7118000-0000-4000-8000-000000000015')$$) as response(result jsonb)),
  '{"deleted": 1, "kept": 1, "done": true}'::jsonb, 'C3: the last page keeps the draft validated during the first and removes the other');

-- ---------------------------------------------------------------------------
-- C4. An article chunk of the import in flight and a validation of the same import share the batch: neither waits.
-- ---------------------------------------------------------------------------
select is(extensions.dblink_exec('lock_holder', $chunk$
begin;
set local role authenticated;
set local request.jwt.claim.sub = 'a7118000-0000-4000-8000-000000008001';
insert into public.products (id, designation, unit, unit_price_cents, catalogue_status, import_batch_id)
values ('a7118000-0000-4000-8000-000000000115', 'Tube lot 4c', 'u', 0, 'draft', 'a7118000-0000-4000-8000-000000000016');
$chunk$), 'INSERT 0 1', 'C4: an article chunk holds its share of the batch, not committed');
select is(extensions.dblink_exec('lock_validate', 'set lock_timeout = ''2s'''), 'SET', 'C4: the validation would fail rather than wait');
select is((select result from extensions.dblink('lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000113'])) as response(result jsonb)),
  '{"validated": 1, "incomplete": 0, "skipped": 0}'::jsonb, 'C4: a draft of the same import validates during the chunk');
select is(extensions.dblink_exec('lock_holder', 'commit'), 'COMMIT', 'C4: the chunk commits');
select is(extensions.dblink_exec('lock_validate', 'begin'), 'BEGIN', 'C4: a validation opens a transaction');
select is((select result from extensions.dblink('lock_validate',
    pg_temp.validate_sql(array['a7118000-0000-4000-8000-000000000114'])) as response(result jsonb)),
  '{"validated": 1, "incomplete": 0, "skipped": 0}'::jsonb, 'C4: the validation holds its share of the batch');
select is(extensions.dblink_exec('lock_holder', $chunk$
begin;
set local role authenticated;
set local request.jwt.claim.sub = 'a7118000-0000-4000-8000-000000008001';
set local lock_timeout = '2s';
insert into public.products (id, designation, unit, unit_price_cents, catalogue_status, import_batch_id)
values ('a7118000-0000-4000-8000-000000000116', 'Tube lot 4d', 'u', 0, 'draft', 'a7118000-0000-4000-8000-000000000016');
commit;
$chunk$), 'COMMIT', 'C4: the next chunk adds its article without waiting for the validation');
select is(extensions.dblink_exec('lock_validate', 'commit'), 'COMMIT', 'C4: the validation commits');
select is(extensions.dblink_exec('lock_validate', 'reset lock_timeout'), 'RESET', 'C4: the lock timeout is restored');
select is((select result from extensions.dblink('lock_undo',
    $$select public.undo_catalogue_import_batch('a7118000-0000-4000-8000-000000000016')$$) as response(result jsonb)),
  '{"deleted": 2, "kept": 2, "done": true}'::jsonb, 'C4: the undo keeps the two validated drafts and removes the two new ones');

select extensions.dblink_exec(session.name, 'rollback', false)
from (values ('lock_validate'), ('lock_undo'), ('lock_holder')) as session(name);
select is(extensions.dblink_exec('lock_holder', $cleanup$
begin;
reset role;
reset request.jwt.claim.sub;
drop trigger pause_undo_validation_lock_test on public.products;
drop function private.pause_undo_validation_lock_test();
set local session_replication_role = replica;
do $clean$
declare
  targets uuid[] := array(
    select id from public.tenants where created_by = 'a7118000-0000-4000-8000-000000008001'
  );
  entry record;
begin
  for entry in
    select table_schema, table_name
    from information_schema.columns
    join information_schema.tables using (table_schema, table_name)
    where column_name = 'tenant_id' and table_schema in ('public', 'private')
      and table_type = 'BASE TABLE' and not (table_schema = 'public' and table_name in ('tenants', 'audit_logs'))
  loop
    execute format('delete from %I.%I where tenant_id = any($1)', entry.table_schema, entry.table_name) using targets;
  end loop;
  delete from public.audit_logs where tenant_id = any(targets);
  delete from public.tenants where id = any(targets);
end;
$clean$;
delete from public.profiles where id = 'a7118000-0000-4000-8000-000000008001';
delete from auth.users where id = 'a7118000-0000-4000-8000-000000008001';
commit;
$cleanup$), 'COMMIT', 'committed fixtures and the test trigger are removed');
select is(extensions.dblink_disconnect(session.name), 'OK', format('%s disconnected', session.name))
from (values ('lock_validate'), ('lock_undo'), ('lock_holder')) as session(name);

select * from finish();
rollback;
