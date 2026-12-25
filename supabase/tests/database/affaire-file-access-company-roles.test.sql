-- The file of an affaire follows the roles set by the company (20261224214500_affaire_file_access_follows_company_roles.sql):
-- for each member, the affaires that public.can_read_affaire_intake_project and public.can_access_affaire_intake_project
-- open, then the rows, the stored files, the readers and the commands behind them, to read and to write. All values are
-- fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('acce5700-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
-- The affaire of a row. Rows of other tests are left out.
create function pg_temp.affaire(id text) returns text language sql immutable as $$
  select case when id like 'acce5700-0000-4000-8000-%' then right(id, 3)::integer::text end
$$;
create function pg_temp.path(tenant uuid, affaire integer, parent integer, file integer) returns text language sql immutable as $$
  select concat_ws('/', tenant, pg_temp.fx(affaire), pg_temp.fx(parent), pg_temp.fx(file), 'fictif.pdf')
$$;
-- The affaires of a list that are also in another one.
create function pg_temp.within(numbers text, open text) returns text language sql immutable as $$
  select string_agg(n, ' ' order by n) from unnest(string_to_array(numbers, ' ')) as n where n = any(string_to_array(open, ' '))
$$;

-- 1: an engineer, 2: an administrator, 3: a director, 4: another engineer, 5: a viewer, 6: the administrator of another
-- company, 7: an engineer who left, 8: a viewer whose token says administrator of the platform. Each is responsible for one
-- affaire.
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.fx(n), 'dossier-' || n || '@example.test', '{}'::jsonb from generate_series(1, 8) as n;
update public.tenant_memberships set is_default = false where user_id in (select pg_temp.fx(n) from generate_series(1, 8) as n where n <> 7);
insert into public.tenants (id, name, slug) values (pg_temp.fx(10), 'Dossier (fictif)', 'test-acces-dossier'), (pg_temp.fx(11), 'Voisine (fictive)', 'test-acces-dossier-voisine');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
select pg_temp.fx(tenant), pg_temp.fx(member), role::public.tenant_role, member <> 7
from (values (10, 1, 'engineer'), (10, 2, 'admin'), (10, 3, 'director'), (10, 4, 'engineer'), (10, 5, 'viewer'), (11, 6, 'admin'), (10, 7, 'engineer'), (10, 8, 'viewer')) as m(tenant, member, role);
create temp table affaires (n integer primary key, tenant uuid, owner integer);
insert into affaires values (20, pg_temp.fx(10), 1), (21, pg_temp.fx(10), 4), (22, pg_temp.fx(10), 5), (23, pg_temp.fx(10), 2),
  (24, pg_temp.fx(10), 7), (25, pg_temp.fx(10), 3), (26, pg_temp.fx(10), 8), (30, pg_temp.fx(11), 6);
grant select on affaires to authenticated, service_role;
insert into public.estimate_projects (id, tenant_id, user_id, name) select pg_temp.fx(n), tenant, pg_temp.fx(owner), 'Fictive ' || n from affaires;

-- Per affaire: a brief (+60) and its source, a deposit (+20) with a stored document (+40), a point of the register (+80),
-- a Drive folder and a conversation of every member; a material request (+100) with a line (+120), a stored original (+140)
-- and a quote, an article (+180) already bought from a supplier (+200, another one +260); a line (+240) of an estimate version (+220).
insert into public.affaire_briefs (id, tenant_id, project_id, summary, project_object) select pg_temp.fx(n + 60), tenant, pg_temp.fx(n), 'Fictif', 'Fictif' from affaires;
insert into public.affaire_intake_uploads (id, tenant_id, project_id, created_by) select pg_temp.fx(n + 20), tenant, pg_temp.fx(n), pg_temp.fx(owner) from affaires;
insert into public.affaire_intake_documents (id, tenant_id, project_id, upload_id, created_by, file_name, storage_path, upload_status)
select pg_temp.fx(n + 40), tenant, pg_temp.fx(n), pg_temp.fx(n + 20), pg_temp.fx(owner), 'fictif.pdf', pg_temp.path(tenant, n, n + 20, n + 40), 'uploaded' from affaires;
insert into public.affaire_intake_events (tenant_id, project_id, upload_id, event_type) select tenant, pg_temp.fx(n), pg_temp.fx(n + 20), 'upload.created' from affaires;
insert into public.affaire_brief_source_links (tenant_id, project_id, brief_id, source_document_id, block_key, source_file_name)
select tenant, pg_temp.fx(n), pg_temp.fx(n + 60), pg_temp.fx(n + 40), 'summary', 'fictif.pdf' from affaires;
insert into public.affaire_register_entries (id, tenant_id, project_id, kind, text, scope_label)
select pg_temp.fx(n + 80), tenant, pg_temp.fx(n), 'assumption', 'Fictif', 'Affaire' from affaires;
insert into public.affaire_register_events (tenant_id, project_id, entry_id, event_type) select tenant, pg_temp.fx(n), pg_temp.fx(n + 80), 'created' from affaires;
insert into public.affaire_google_drive_folders (project_id, tenant_id, folder_id, folder_name) select pg_temp.fx(n), tenant, 'fictif', 'Fictif' from affaires;
insert into public.assistant_threads (tenant_id, user_id, project_id, title) select tenant, pg_temp.fx(member), pg_temp.fx(n), 'Fictive'
from affaires cross join generate_series(1, 8) as member;
insert into public.suppliers (id, tenant_id, name) select pg_temp.fx(n + shift), tenant, 'Fournisseur fictif ' || n + shift from affaires cross join (values (200), (260)) as s(shift);
insert into public.products (id, tenant_id, designation, unit_price_cents, product_type, unit) select pg_temp.fx(n + 180), tenant, 'Article fictif ' || n, 100, 'Coude', 'u' from affaires;
insert into public.material_requests (id, tenant_id, project_id, created_by) select pg_temp.fx(n + 100), tenant, pg_temp.fx(n), pg_temp.fx(owner) from affaires;
insert into public.material_request_lines (id, tenant_id, project_id, request_id, position, quantity, unit, dimension, product_type, product_id, product_match)
select pg_temp.fx(n + 120), tenant, pg_temp.fx(n), pg_temp.fx(n + 100), 1, 1, 'u', 'DN 20', 'Coude', pg_temp.fx(n + 180), 'manual' from affaires;
select count(public.create_material_request_quote(pg_temp.fx(n + 100), pg_temp.fx(n + 200), false, 'Bonjour', array[pg_temp.fx(n + 120)])) from affaires;
insert into public.material_request_files (id, tenant_id, project_id, request_id, storage_path, file_name, mime_type, byte_size, created_by)
select pg_temp.fx(n + 140), tenant, pg_temp.fx(n), pg_temp.fx(n + 100), pg_temp.path(tenant, n, n + 100, n + 140), 'fictif.pdf', 'application/pdf', 1, pg_temp.fx(owner) from affaires;
insert into storage.objects (bucket_id, name, metadata)
select bucket, name, '{"size": 1}' from affaires cross join lateral (values ('affaire-intake', pg_temp.path(tenant, n, n + 20, n + 40)), ('material-requests', pg_temp.path(tenant, n, n + 100, n + 140))) as f(bucket, name);
insert into public.delivery_sites (id, tenant_id, name) select pg_temp.fx(n + 280), tenant, 'Chantier fictif' from affaires;
insert into public.purchase_orders (id, tenant_id, user_id, supplier_id, delivery_site_id, reference)
select pg_temp.fx(n + 280), tenant, pg_temp.fx(owner), pg_temp.fx(n + 200), pg_temp.fx(n + 280), 'FICTIF-' || n from affaires;
insert into public.purchase_order_items (tenant_id, purchase_order_id, position, product_id, designation, quantity, unit, unit_price_ht_cents, tax_rate_bp, line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
select tenant, pg_temp.fx(n + 280), 1, pg_temp.fx(n + 180), 'Article fictif', 1, 'u', 100, 2000, 100, 20, 120 from affaires;
update public.purchase_orders set status = 'confirmed' where tenant_id in (pg_temp.fx(10), pg_temp.fx(11));
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version) select pg_temp.fx(n + 220), tenant, pg_temp.fx(n), 1, 1 from affaires;
insert into public.estimate_items (id, tenant_id, version_id, item_type, title) select pg_temp.fx(n + 240), tenant, pg_temp.fx(n + 220), 'section', 'Lot fictif' from affaires;
delete from public.tenant_memberships where user_id = pg_temp.fx(7) and tenant_id = pg_temp.fx(10);

create function pg_temp.claims(member integer) returns jsonb language sql as $$
  select jsonb_build_object('sub', pg_temp.fx(member), 'role', 'authenticated', 'app_metadata', jsonb_build_object('role', case when member = 8 then 'admin' end))
$$;
create function pg_temp.sign_in(member integer) returns void language sql as $$
  select set_config('request.jwt.claims', pg_temp.claims(member)::text, true),
    set_config('request.jwt.claim.sub', pg_temp.fx(member)::text, true), set_config('role', 'authenticated', true)
$$;
-- The affaires of the rows the caller reads under the policies, table by table.
create function pg_temp.rows_read() returns jsonb language plpgsql as $$
declare
  rows jsonb := '{}';
  source text;
  numbers text;
begin
  foreach source in array array['affaire_briefs', 'affaire_brief_source_links', 'affaire_google_drive_folders', 'affaire_intake_documents', 'affaire_intake_events',
      'affaire_intake_uploads', 'affaire_register_entries', 'affaire_register_events', 'assistant_threads', 'material_requests', 'material_request_files',
      'material_request_lines', 'material_request_quotes', 'material_request_quote_lines'] loop
    execute format('select string_agg(distinct pg_temp.affaire(project_id::text), '' '') from public.%I', source) into numbers;
    rows := rows || jsonb_build_object(source, numbers);
  end loop;
  foreach source in array array['affaire-intake', 'material-requests'] loop
    select string_agg(distinct pg_temp.affaire(split_part(name, '/', 2)), ' ') into numbers from storage.objects where bucket_id = source;
    rows := rows || jsonb_build_object('stored in ' || source, numbers);
  end loop;
  return rows;
end
$$;
-- The affaires for which the functions built on the two helpers answer the caller.
create function pg_temp.answers() returns jsonb language plpgsql as $$
declare
  answers jsonb := '{}';
  source text;
  a record;
begin
  foreach source in array array['affaire_supply_cost', 'affaire_supply_cost_with_forecast', 'material_request_order_summary', 'estimate_line_price_sources', 'last_purchase_suppliers'] loop
    answers := answers || jsonb_build_object(source, null);
    for a in select n from pg_temp.affaires order by n loop
      begin
        case source
          when 'affaire_supply_cost' then perform public.affaire_supply_cost(pg_temp.fx(a.n));
          when 'affaire_supply_cost_with_forecast' then perform public.affaire_supply_cost_with_forecast(pg_temp.fx(a.n));
          when 'material_request_order_summary' then perform public.material_request_order_summary(pg_temp.fx(a.n + 100));
          -- A line that no kit priced is refused for that reason, once its affaire is open.
          when 'estimate_line_price_sources' then begin
            perform public.estimate_line_price_sources(pg_temp.fx(a.n + 240));
          exception when invalid_parameter_value then null;
          end;
          else if not exists (select from public.last_purchase_suppliers(array[pg_temp.fx(a.n + 180)])) then raise insufficient_privilege; end if;
        end case;
        answers := answers || jsonb_build_object(source, concat_ws(' ', answers ->> source, a.n));
      exception
        when insufficient_privilege or no_data_found or raise_exception then null;
      end;
    end loop;
  end loop;
  return answers;
end
$$;
-- The affaires whose file the caller writes under the policies; every write is undone.
create function pg_temp.rows_written() returns jsonb language plpgsql as $$
declare
  written jsonb := '{}';
  command text;
  a record;
begin
  perform set_config('storage.allow_delete_query', 'true', true);
  foreach command in array array['write the brief', 'delete the brief', 'name a source of the brief', 'open a conversation', 'store a document', 'classify a document',
      'delete a stored document', 'add a point to the register', 'link a Drive folder', 'ask for material', 'change a line', 'ask for a quote', 'delete a request'] loop
    written := written || jsonb_build_object(command, null);
    for a in select n, tenant from pg_temp.affaires order by n loop
      begin
        case command
          when 'write the brief' then update public.affaire_briefs set summary = 'Autre' where project_id = pg_temp.fx(a.n);
          when 'delete the brief' then delete from public.affaire_briefs where project_id = pg_temp.fx(a.n);
          when 'name a source of the brief' then update public.affaire_brief_source_links set entry_index = 1 where project_id = pg_temp.fx(a.n);
          when 'open a conversation' then insert into public.assistant_threads (tenant_id, project_id, title) values (a.tenant, pg_temp.fx(a.n), 'Autre');
          when 'store a document' then
            insert into public.affaire_intake_documents (id, tenant_id, project_id, upload_id, created_by, file_name, storage_path)
            values (pg_temp.fx(a.n + 300), a.tenant, pg_temp.fx(a.n), pg_temp.fx(a.n + 20), auth.uid(), 'fictif.pdf', pg_temp.path(a.tenant, a.n, a.n + 20, a.n + 300));
            insert into storage.objects (bucket_id, name) values ('affaire-intake', pg_temp.path(a.tenant, a.n, a.n + 20, a.n + 300));
          when 'classify a document' then update public.affaire_intake_documents set document_kind = 'annexes' where project_id = pg_temp.fx(a.n);
          when 'delete a stored document' then delete from storage.objects where bucket_id = 'affaire-intake' and split_part(name, '/', 2) = pg_temp.fx(a.n)::text;
          when 'add a point to the register' then
            insert into public.affaire_register_entries (tenant_id, project_id, kind, text, scope_label) values (a.tenant, pg_temp.fx(a.n), 'assumption', 'Autre', 'Affaire');
          when 'link a Drive folder' then update public.affaire_google_drive_folders set folder_name = 'Autre', linked_by = auth.uid() where project_id = pg_temp.fx(a.n);
          when 'ask for material' then
            insert into public.material_requests (id, tenant_id, project_id, created_by) values (pg_temp.fx(a.n + 320), a.tenant, pg_temp.fx(a.n), auth.uid());
            insert into public.material_request_files (id, tenant_id, project_id, request_id, storage_path, file_name, mime_type, byte_size, created_by)
            values (pg_temp.fx(a.n + 340), a.tenant, pg_temp.fx(a.n), pg_temp.fx(a.n + 320), pg_temp.path(a.tenant, a.n, a.n + 320, a.n + 340), 'fictif.pdf', 'application/pdf', 1, auth.uid());
            insert into storage.objects (bucket_id, name) values ('material-requests', pg_temp.path(a.tenant, a.n, a.n + 320, a.n + 340));
          when 'change a line' then update public.material_request_lines set quantity = 2 where project_id = pg_temp.fx(a.n);
          when 'ask for a quote' then perform public.create_material_request_quote(pg_temp.fx(a.n + 100), pg_temp.fx(a.n + 260), false, 'Bonjour', array[pg_temp.fx(a.n + 120)]);
          else delete from public.material_requests where project_id = pg_temp.fx(a.n);
        end case;
        if not found then raise insufficient_privilege; end if;
        raise exception using errcode = 'P0099';
      exception
        when sqlstate 'P0099' then written := written || jsonb_build_object(command, concat_ws(' ', written ->> command, a.n));
        -- The parent of a row is read under the caller's rights before its own policy: a parent not found is a refusal too.
        when insufficient_privilege or raise_exception or check_violation then null;
      end;
    end loop;
  end loop;
  return written;
end
$$;

create temp table observed (roles text, member integer, readable text, writable text, affaires text, reads jsonb, writes jsonb, primary key (roles, member));
create function pg_temp.observe(label text, with_writes boolean) returns bigint language plpgsql as $$
declare
  o pg_temp.observed;
  for_them text;
begin
  o.roles := label;
  for member in 1..8 loop
    o.member := member;
    -- The server confirms a brief for the member who asked, with that member's rights.
    select string_agg(a.n::text, ' ' order by a.n) into for_them from pg_temp.affaires a
    where private.takeoff_member_may_confirm_brief(a.tenant, pg_temp.fx(a.n), pg_temp.fx(member), pg_temp.claims(member));
    perform pg_temp.sign_in(member);
    select string_agg(a.n::text, ' ' order by a.n) filter (where public.can_read_affaire_intake_project(pg_temp.fx(a.n))),
      string_agg(a.n::text, ' ' order by a.n) filter (where public.can_access_affaire_intake_project(pg_temp.fx(a.n))),
      string_agg(a.n::text, ' ' order by a.n) filter (where exists (select from public.estimate_projects p where p.id = pg_temp.fx(a.n)))
    into o.readable, o.writable, o.affaires from pg_temp.affaires a;
    o.reads := pg_temp.rows_read() || pg_temp.answers() || jsonb_build_object('confirmed by the server', for_them);
    o.writes := case when with_writes then pg_temp.rows_written() end;
    perform set_config('role', 'none', true);
    insert into observed select o.*;
  end loop;
  return (select count(*) from observed where roles = label);
end
$$;
-- The administrator sets, as from the screen, the affaires each role opens. Nobody may edit the fiche: that right does not
-- decide of the file.
create function pg_temp.set_roles(revision integer, admin text, director text, engineer text, viewer text) returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(2);
  perform public.save_role_policy(pg_temp.fx(10), revision, (select jsonb_object_agg(role, jsonb_build_object('name', role, 'open', open, 'edit', 'none',
      'assign', false, 'create', open <> 'none' and role in ('admin', 'engineer'), 'remove', false, 'dossier', false, 'approve', false, 'send', false))
    from (values ('admin', admin), ('director', director), ('engineer', engineer), ('viewer', viewer)) as r(role, open)));
  perform set_config('role', 'none', true);
end
$$;

select is(pg_temp.observe('never set', true), 8::bigint, 'the eight members, before the company sets its roles');
select lives_ok($$ select pg_temp.set_roles(0, 'all', 'none', 'own', 'own') $$, 'directors open no affaire');
select is(pg_temp.observe('directors none', true), 8::bigint, 'the eight members then');
select lives_ok($$ select pg_temp.set_roles(1, 'own', 'own', 'own', 'own') $$, 'each opens its own affaires');
select is(pg_temp.observe('own', true), 8::bigint, 'the eight members then');
-- An affaire opens to its author as soon as it is created, for its first document.
select pg_temp.sign_in(1);
select lives_ok($$ insert into public.estimate_projects (id, tenant_id, user_id, name) values (pg_temp.fx(400), pg_temp.fx(10), pg_temp.fx(1), 'Nouvelle (fictive)') $$, 'an engineer creates an affaire');
select lives_ok($$ insert into public.affaire_intake_uploads (id, tenant_id, project_id, created_by) values (pg_temp.fx(420), pg_temp.fx(10), pg_temp.fx(400), pg_temp.fx(1)) $$, 'and deposits its first document');
select ok(public.can_read_affaire_intake_project(pg_temp.fx(401)) is false and public.can_read_affaire_intake_project(null) is false
    and public.can_access_affaire_intake_project(pg_temp.fx(401)) is false and public.can_access_affaire_intake_project(null) is false,
  'an affaire that does not exist opens to nobody, as before');
reset role;
delete from public.affaire_intake_uploads where id = pg_temp.fx(420);
delete from public.estimate_projects where id = pg_temp.fx(400);
select lives_ok($$ select pg_temp.set_roles(2, 'none', 'none', 'none', 'none') $$, 'no role opens any affaire');
select is(pg_temp.observe('none', true), 8::bigint, 'the eight members then');
-- The server reads everything whatever the roles, and asks nothing of the two functions without a member.
select set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.sub', '', true), set_config('role', 'service_role', true);
select is(source.value, to_jsonb('20 21 22 23 24 25 26 30'::text), format('the server still reads every row: %s', source.key))
from jsonb_each(pg_temp.rows_read()) as source order by source.key;
select ok(bool_and(public.can_read_affaire_intake_project(pg_temp.fx(n), tenant) is false and public.can_access_affaire_intake_project(pg_temp.fx(n), tenant) is false),
  'the two functions answer no without a member, as before, also for the company that never set its roles') from affaires;
reset role;
select lives_ok($$ select pg_temp.set_roles(3, 'all', 'all', 'own', 'own') $$, 'the usual access, set by the company');
select is(pg_temp.observe('all', true), 8::bigint, 'the eight members then');

-- Who reads the file also writes its brief and its conversations; its responsible and the administrators write the rest,
-- and material is asked for by an administrator or an engineer.
create temp table expected (roles text, member integer, reads text, writes text, asks text);
insert into expected values
  ('never set', 1, '20', '20', '20'), ('never set', 2, '20 21 22 23 24 25 26', '20 21 22 23 24 25 26', '20 21 22 23 24 25 26'),
  ('never set', 3, '20 21 22 23 24 25 26', '25', null), ('never set', 4, '21', '21', '21'), ('never set', 5, '22', '22', null),
  ('never set', 6, '30', '30', '30'), ('never set', 7, null, null, null),
  ('never set', 8, '20 21 22 23 24 25 26', '20 21 22 23 24 25 26', '20 21 22 23 24 25 26');
-- What each setting takes away; every other access is the one of a company that never set its roles. Once they are set, an
-- administrator of the platform follows the role held in the company.
insert into expected select roles, member, null, null, null from (values ('directors none', 3), ('none', 1), ('none', 2), ('none', 3), ('none', 4), ('none', 5), ('none', 8)) as closed(roles, member);
insert into expected values ('own', 2, '23', '23', '23'), ('own', 3, '25', '25', null), ('directors none', 8, '26', '26', '26'), ('own', 8, '26', '26', '26'),
  ('all', 8, '26', '26', '26');
insert into expected select o.roles, o.member, e.reads, e.writes, e.asks
from observed o join expected e on e.roles = 'never set' and e.member = o.member
where not exists (select from expected x where (x.roles, x.member) = (o.roles, o.member));

select is(array[o.readable, o.writable], array[e.reads, e.writes], format('roles %s, member %s: affaires whose file opens, to read then to write', o.roles, o.member))
from observed o join expected e using (roles, member) order by o.roles, o.member;
select is(o.reads, (select jsonb_object_agg(source, e.reads) from jsonb_object_keys(o.reads) as source), format('roles %s, member %s: rows read and answers', o.roles, o.member))
from observed o join expected e using (roles, member) order by o.roles, o.member;
select is(o.writes, (select jsonb_object_agg(command, case
    when command in ('write the brief', 'delete the brief', 'name a source of the brief', 'open a conversation') then e.reads
    when command in ('ask for material', 'change a line', 'ask for a quote', 'delete a request') then e.asks else e.writes end) from jsonb_object_keys(o.writes) as command),
  format('roles %s, member %s: rows written', o.roles, o.member))
from observed o join expected e using (roles, member) order by o.roles, o.member;

-- The file and the affaires close together, whatever is recorded: also a role the company did not describe.
insert into private.tenant_role_revisions (tenant_id, revision, actor_id, roles)
values (pg_temp.fx(10), 5, pg_temp.fx(2), '{"admin": {"open": "all"}, "director": {"open": "autre"}, "engineer": {}}');
select is(pg_temp.observe('partial', false), 8::bigint, 'an incomplete setting');
select is(string_agg(concat_ws(' ', member, readable), ', ' order by member), '1, 2 20 21 22 23 24 25 26, 3, 4, 5, 6 30, 7, 8', 'an incomplete setting opens nothing more')
from observed where roles = 'partial';
select is(array[o.readable, o.writable], array[pg_temp.within(e.reads, o.affaires), pg_temp.within(e.writes, o.affaires)],
  format('roles %s, member %s: the former access, limited to the affaires the member opens', o.roles, o.member))
from observed o join expected e on e.roles = 'never set' and e.member = o.member order by o.roles, o.member;

select ok(has_function_privilege('authenticated', p.oid, 'EXECUTE') and has_function_privilege('service_role', p.oid, 'EXECUTE')
    and not has_function_privilege('anon', p.oid, 'EXECUTE') and p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=public']
    and pg_get_function_arguments(p.oid) = 'p_project_id uuid, p_tenant_id uuid DEFAULT current_tenant_id()',
  format('%s: same callers, stable, definer''s rights, the same search_path and the active company by default', p.proname))
from pg_proc p where p.oid in ('public.can_read_affaire_intake_project(uuid,uuid)'::regprocedure, 'public.can_access_affaire_intake_project(uuid,uuid)'::regprocedure);

select * from finish();
rollback;
