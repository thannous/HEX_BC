-- TI-695. The line can be kept as a possible duplicate for the description the office reviewed.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, pg_catalog;
select plan(5);

-- Two independent transactions on the disposable local PostgreSQL socket share these committed fixtures.
create temp table duplicate_session as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
select dblink_connect('edit_duplicate', (select connection from duplicate_session));
select dblink_connect('ack_duplicate', (select connection || ' application_name=ti695_ack' from duplicate_session));
select dblink_exec('edit_duplicate', $setup$
begin;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', '9f690000-0000-4000-8000-000000000001', 'authenticated',
  'authenticated', 'duplicate-ack@example.test', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '');
insert into public.estimate_projects (id, tenant_id, user_id, name)
select '9f690000-0000-4000-8000-000000000201', tenant_id, user_id, 'Affaire fictive du coude'
from public.tenant_memberships where user_id = '9f690000-0000-4000-8000-000000000001' and is_default;
insert into public.material_requests (id, project_id, created_by)
values ('9f690000-0000-4000-8000-000000000601', '9f690000-0000-4000-8000-000000000201', '9f690000-0000-4000-8000-000000000001');
insert into public.material_request_lines (id, request_id, position, quantity, unit, dimension, product_type, zone, duplicate_acknowledged)
values
  ('9f690000-0000-4000-8000-000000000701', '9f690000-0000-4000-8000-000000000601', 1, 2, 'u', 'DN 50', 'Coude', 'R+1', true),
  ('9f690000-0000-4000-8000-000000000702', '9f690000-0000-4000-8000-000000000601', 2, 2, 'u', 'DN 50', 'Coude', 'R+1', false);
commit;
$setup$);

select is((select result from dblink('edit_duplicate', $$
  update public.material_request_lines set quantity = 3 where id = '9f690000-0000-4000-8000-000000000701'
  returning jsonb_build_array(quantity, duplicate_acknowledged)
$$) as revised(result jsonb)), '[3, true]'::jsonb, 'correcting the quantity keeps the duplicate acknowledgement');
select is((select result from dblink('edit_duplicate', $$
  update public.material_request_lines set status = 'validated' where id = '9f690000-0000-4000-8000-000000000701'
  returning jsonb_build_array(status, duplicate_acknowledged)
$$) as validated(result jsonb)), '["validated", true]'::jsonb,
  'validating the same description keeps its acknowledgement');
select is((select result from dblink('edit_duplicate', $$
  update public.material_request_lines set material = 'Cuivre' where id = '9f690000-0000-4000-8000-000000000701'
  returning jsonb_build_array(status, material, duplicate_acknowledged)
$$) as revised(result jsonb)), '["draft", "Cuivre", false]'::jsonb,
  'correcting the material of a validated line reopens it and asks again about duplicates');

-- An editor's zone change holds the row lock. The ordinary acknowledgement only covers the zone read by the office.
select dblink_exec('edit_duplicate', $edit$
begin;
update public.material_request_lines set zone = 'R+2' where id = '9f690000-0000-4000-8000-000000000702';
$edit$);
select dblink_send_query('ack_duplicate', $ack$
update public.material_request_lines set duplicate_acknowledged = true
where id = '9f690000-0000-4000-8000-000000000702' and zone = 'R+1' returning id;
$ack$);
do $$
declare
  deadline timestamptz := clock_timestamp() + interval '5 seconds';
begin
  loop
    perform pg_stat_clear_snapshot();
    exit when exists (select 1 from pg_stat_activity where application_name = 'ti695_ack' and wait_event_type = 'Lock');
    if clock_timestamp() >= deadline then raise exception 'The acknowledgement never waited on the zone edit'; end if;
    perform pg_sleep(0.01);
  end loop;
end;
$$;
select dblink_exec('edit_duplicate', 'commit');
select is((select count(*) from dblink_get_result('ack_duplicate') as ack(id uuid)), 0::bigint,
  'an acknowledgement waiting on an edit no longer matches the previous description');
select is((select jsonb_build_array(zone, duplicate_acknowledged) from public.material_request_lines
  where id = '9f690000-0000-4000-8000-000000000702'), '["R+2", false]'::jsonb,
  'the edited draft remains unacknowledged');

select dblink_disconnect('ack_duplicate');
select dblink_exec('edit_duplicate', $cleanup$
begin;
do $fixture$
declare
  fixture_tenant uuid := (select id from public.tenants where slug = 'signup-9f690000-0000-4000-8000-000000000001');
begin
  delete from public.estimate_projects where id = '9f690000-0000-4000-8000-000000000201';
  delete from public.feature_flags where tenant_id = fixture_tenant;
  delete from public.estimate_rules where tenant_id = fixture_tenant;
  delete from public.tenant_memberships where tenant_id = fixture_tenant;
  delete from public.audit_logs where tenant_id = fixture_tenant;
  delete from public.tenants where id = fixture_tenant;
  delete from auth.users where id = '9f690000-0000-4000-8000-000000000001';
end;
$fixture$;
commit;
$cleanup$);
select dblink_disconnect('edit_duplicate');
select * from finish();
rollback;
