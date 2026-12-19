-- The e-mails of the ouvrages that wait for a validation: who is told, when, how often, and who may run the sweep.
-- Disposable tenants and accounts only. The claims read the whole queue: the test database holds no other e-mail.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.rid(n int) returns uuid language sql immutable as $$
  select ('a9410000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
-- 1 admin, 2 engineer, 3 director, 4 viewer, 6 admin without a confirmed address: company A. 5 admin: company B.
-- 7 admin of A whose active company is B. 8 admin of the closed company C.
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
select pg_temp.rid(n), 'validation-' || n || '@example.test', case when n <> 6 then now() end, '{}'::jsonb
from generate_series(1, 8) n;
update public.tenant_memberships set is_default = false where user_id::text like 'a9410000-%';
insert into public.tenants (id, name, slug, is_active) values
  (pg_temp.rid(101), 'Atelier A', 'review-mail-fixture-a', true),
  (pg_temp.rid(102), 'Atelier B', 'review-mail-fixture-b', true),
  (pg_temp.rid(103), 'Atelier C', 'review-mail-fixture-c', false);
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
select pg_temp.rid(case n when 5 then 102 when 7 then 102 when 8 then 103 else 101 end), pg_temp.rid(n),
  (case n when 2 then 'engineer' when 3 then 'director' when 4 then 'viewer' else 'admin' end)::public.tenant_role,
  true, '2020-01-01' from generate_series(1, 8) n;
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
values (pg_temp.rid(101), pg_temp.rid(7), 'admin', false, '2020-01-01');

insert into public.estimate_assemblies (id, tenant_id, created_by, name, review_state) values
  (pg_temp.rid(201), pg_temp.rid(101), pg_temp.rid(1), 'Brouillon fictif 1', 'draft'),
  (pg_temp.rid(202), pg_temp.rid(101), pg_temp.rid(1), 'Brouillon fictif 2', 'draft'),
  (pg_temp.rid(203), pg_temp.rid(101), pg_temp.rid(1), 'À vérifier fictif', 'draft'),
  (pg_temp.rid(204), pg_temp.rid(101), pg_temp.rid(1), 'Existant fictif', 'legacy'),
  (pg_temp.rid(205), pg_temp.rid(103), pg_temp.rid(8), 'Brouillon d’une entreprise fermée', 'draft');
update public.estimate_assemblies set review_state = 'review' where id = pg_temp.rid(203);

create function pg_temp.told(tenant int) returns text language sql as $$
  select coalesce(string_agg(right(e.recipient_user_id::text, 1) || ':' || e.pending_count || ':' || e.delivery_state,
    ' ' order by e.created_at, e.recipient_user_id), '')
  from private.assembly_review_emails e where e.tenant_id = pg_temp.rid(tenant);
$$;

-- Only the recovery sweep runs these.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.rid(1)::text, true);
select throws_ok($t$select public.queue_assembly_review_emails()$t$, '42501', null, 'a member cannot queue the e-mails');
select throws_ok($t$select * from public.claim_assembly_review_email()$t$, '42501', null, 'a member cannot claim an e-mail');
select throws_ok($t$select public.settle_assembly_review_email(pg_temp.rid(1), pg_temp.rid(1), 'failed')$t$,
  '42501', null, 'a member cannot settle an e-mail');
select throws_ok($t$select 1 from private.assembly_review_emails$t$, '42501', null, 'a member cannot read the e-mails');
select throws_ok($t$select 1 from private.assembly_review_watch$t$, '42501', null, 'a member cannot read the watch');
reset role;
set local role anon;
select throws_ok($t$select public.queue_assembly_review_emails()$t$, '42501', null, 'a visitor cannot queue the e-mails');
select throws_ok($t$select * from public.claim_assembly_review_email()$t$, '42501', null, 'a visitor cannot claim an e-mail');
reset role;
select set_config('request.jwt.claim.sub', '', true);

set local role service_role;
select throws_ok($t$select 1 from private.assembly_review_emails$t$, '42501', null,
  'the service reads the e-mails through the functions only');
select lives_ok($t$select public.queue_assembly_review_emails()$t$, 'the first sweep sees what waits');
reset role;
select is((select count(*) from private.assembly_review_watch where tenant_id = pg_temp.rid(101)), 3::bigint,
  'drafts and ouvrages under review are watched, the existing one is not');
select is(pg_temp.told(101), '', 'nobody is told before the wait has settled');

set local role service_role;
select lives_ok($t$select public.queue_assembly_review_emails(interval '0')$t$, 'a sweep after the settling delay');
reset role;
select is(pg_temp.told(101), '1:3:pending 2:3:pending',
  'the administrator and the engineer of the company are told once, with the count; not the director, the viewer, '
  || 'the unconfirmed address or the member whose active company is another');
select is(pg_temp.told(102), '', 'a company with nothing to validate is not told');
select is(pg_temp.told(103), '', 'a closed company is not told');
select is((select count(*) from private.assembly_review_watch
  where tenant_id = pg_temp.rid(101) and notified_at is null), 0::bigint, 'what was told is marked');

set local role service_role;
select lives_ok($t$select public.queue_assembly_review_emails(interval '0', interval '0')$t$, 'a later sweep');
reset role;
select is(pg_temp.told(101), '1:3:pending 2:3:pending', 'the same ouvrages are never told twice');

insert into public.estimate_assemblies (id, tenant_id, created_by, name, review_state)
values (pg_temp.rid(206), pg_temp.rid(101), pg_temp.rid(2), 'Brouillon fictif 3', 'draft');
set local role service_role;
select lives_ok($t$select public.queue_assembly_review_emails(interval '0')$t$, 'a sweep within the quiet day');
reset role;
select is(pg_temp.told(101), '1:3:pending 2:3:pending', 'a company is written to at most once a day');
select is((select count(*) from private.assembly_review_watch
  where tenant_id = pg_temp.rid(101) and notified_at is null), 1::bigint, 'the new ouvrage waits for the next e-mail');

-- The claim, its lease and its outcome.
update private.assembly_review_emails set next_attempt_at = next_attempt_at - interval '1 second'
where recipient_user_id = pg_temp.rid(1);
set local role service_role;
select set_config('test.claim', (select row_to_json(c)::text from public.claim_assembly_review_email() c), true);
select is(current_setting('test.claim')::jsonb ->> 'recipient_email', 'validation-1@example.test', 'the oldest e-mail is claimed first');
select is((current_setting('test.claim')::jsonb ->> 'attempt_count')::int, 1, 'a claim counts an attempt');
select is(public.settle_assembly_review_email((current_setting('test.claim')::jsonb ->> 'id')::uuid, pg_temp.rid(999), 'failed', 'PROVIDER_REJECTED'),
  false, 'a sender without the lease records nothing');
select throws_ok($t$select public.settle_assembly_review_email((current_setting('test.claim')::jsonb ->> 'id')::uuid,
  (current_setting('test.claim')::jsonb ->> 'lease_token')::uuid, 'sent')$t$, '22023', null, 'a sent e-mail carries its provider identifier');
select throws_ok($t$select public.settle_assembly_review_email((current_setting('test.claim')::jsonb ->> 'id')::uuid,
  (current_setting('test.claim')::jsonb ->> 'lease_token')::uuid, 'pending', 'PROVIDER_RATE_LIMITED')$t$, '22023', null,
  'a retry carries its date');
select is(public.settle_assembly_review_email((current_setting('test.claim')::jsonb ->> 'id')::uuid,
  (current_setting('test.claim')::jsonb ->> 'lease_token')::uuid, 'sent', null, 'fixture-provider-id'), true, 'the holder of the lease records the send');
select is(public.settle_assembly_review_email((current_setting('test.claim')::jsonb ->> 'id')::uuid,
  (current_setting('test.claim')::jsonb ->> 'lease_token')::uuid, 'failed', 'PROVIDER_REJECTED'), false, 'an outcome is recorded once');
reset role;
select is(pg_temp.told(101), '1:3:sent 2:3:pending', 'the sent e-mail is settled, the other still due');

-- A sender that stopped with its lease: the e-mail is claimed again once the lease has ended, never before.
set local role service_role;
select set_config('test.claim', (select row_to_json(c)::text from public.claim_assembly_review_email() c), true);
select is(current_setting('test.claim')::jsonb ->> 'recipient_email', 'validation-2@example.test', 'the next e-mail is claimed');
select is((select count(*) from public.claim_assembly_review_email()), 0::bigint, 'a leased e-mail is not claimed twice');
reset role;
update private.assembly_review_emails set lease_expires_at = now() - interval '1 second' where delivery_state = 'sending';
set local role service_role;
select set_config('test.reclaim', (select row_to_json(c)::text from public.claim_assembly_review_email() c), true);
select is((current_setting('test.reclaim')::jsonb ->> 'attempt_count')::int, 2, 'an ended lease is claimed again, as a second attempt');
select is(public.settle_assembly_review_email((current_setting('test.claim')::jsonb ->> 'id')::uuid,
  (current_setting('test.claim')::jsonb ->> 'lease_token')::uuid, 'sent', null, 'late-provider-id'), false,
  'the sender that lost its lease records nothing');
select is(public.settle_assembly_review_email((current_setting('test.reclaim')::jsonb ->> 'id')::uuid,
  (current_setting('test.reclaim')::jsonb ->> 'lease_token')::uuid, 'pending', 'PROVIDER_RATE_LIMITED', null, now()), true,
  'a retry is scheduled');
reset role;
select is(pg_temp.told(101), '1:3:sent 2:3:pending', 'the retried e-mail is due again');

-- A reader who may no longer validate is not written to by a retry.
update public.tenant_memberships set role = 'viewer' where tenant_id = pg_temp.rid(101) and user_id = pg_temp.rid(2);
set local role service_role;
select lives_ok($t$select public.queue_assembly_review_emails(interval '0')$t$, 'a sweep after the engineer lost the role');
reset role;
select is((select delivery_state || ':' || last_delivery_code from private.assembly_review_emails
  where tenant_id = pg_temp.rid(101) and recipient_user_id = pg_temp.rid(2)), 'suppressed:RECIPIENT_UNAVAILABLE',
  'the e-mail of a former validator is withdrawn');
update public.tenant_memberships set role = 'engineer' where tenant_id = pg_temp.rid(101) and user_id = pg_temp.rid(2);

-- Once everything is validated or gone, an e-mail that has not left has nothing to tell.
delete from public.estimate_assemblies where tenant_id = pg_temp.rid(101) and review_state in ('draft', 'review');
set local role service_role;
select lives_ok($t$select public.queue_assembly_review_emails(interval '0', interval '0')$t$, 'a sweep after the validation');
select is((select count(*) from public.claim_assembly_review_email()), 0::bigint, 'nothing is left to send');
reset role;
select is(pg_temp.told(101), '1:3:sent 2:3:suppressed', 'an e-mail that has left stays as it is');
select is((select count(*) from private.assembly_review_watch where tenant_id = pg_temp.rid(101)), 0::bigint,
  'what no longer waits is forgotten');

-- A later wait is told again, with what waits then.
insert into public.estimate_assemblies (id, tenant_id, created_by, name, review_state)
values (pg_temp.rid(207), pg_temp.rid(101), pg_temp.rid(2), 'Brouillon fictif 4', 'draft');
set local role service_role;
select lives_ok($t$select public.queue_assembly_review_emails(interval '0', interval '0')$t$, 'a sweep after a new draft');
select throws_ok($t$select public.queue_assembly_review_emails(interval '-1 minute')$t$, '22023', null, 'a negative delay is refused');
reset role;
select is(pg_temp.told(101), '1:3:sent 2:3:suppressed 1:1:pending 2:1:pending', 'a new wait is told with its own count');

-- Validated before the e-mails left: they are withdrawn, and a withdrawn e-mail does not use the company's quiet day.
delete from public.estimate_assemblies where id = pg_temp.rid(207);
set local role service_role;
select lives_ok($t$select public.queue_assembly_review_emails(interval '0')$t$, 'a sweep after the last draft is gone');
reset role;
select is((select string_agg(distinct last_delivery_code, ' ') from private.assembly_review_emails
  where tenant_id = pg_temp.rid(101) and pending_count = 1 and delivery_state = 'suppressed'), 'NOTHING_TO_VALIDATE',
  'e-mails that have nothing left to tell are withdrawn');
update private.assembly_review_emails set created_at = created_at - interval '2 days'
where tenant_id = pg_temp.rid(101) and delivery_state = 'sent';
insert into public.estimate_assemblies (id, tenant_id, created_by, name, review_state)
values (pg_temp.rid(208), pg_temp.rid(101), pg_temp.rid(2), 'Brouillon fictif 5', 'draft');
set local role service_role;
select lives_ok($t$select public.queue_assembly_review_emails(interval '0')$t$, 'a sweep within a day of withdrawn e-mails');
reset role;
select is((select count(*) from private.assembly_review_emails
  where tenant_id = pg_temp.rid(101) and pending_count = 1 and delivery_state = 'pending'), 2::bigint,
  'a company that only had withdrawn e-mails today is still told');

-- A company closed while its e-mails wait: its members have no active company left, and nothing is sent.
update public.tenants set is_active = false
where id in (select tenant_id from public.tenant_memberships where user_id in (pg_temp.rid(1), pg_temp.rid(2)));
select is(private.assembly_review_validator(pg_temp.rid(101), pg_temp.rid(1)), false,
  'the administrator of a closed company only is not a validator');
set local role service_role;
select lives_ok($t$select public.queue_assembly_review_emails(interval '0')$t$, 'a sweep after the company closed');
select is((select count(*) from public.claim_assembly_review_email()), 0::bigint, 'a closed company is not written to');
reset role;
select is((select count(*) from private.assembly_review_emails
  where tenant_id = pg_temp.rid(101) and pending_count = 1 and delivery_state = 'suppressed'
    and last_delivery_code = 'RECIPIENT_UNAVAILABLE'), 2::bigint, 'the e-mails of a closed company are withdrawn');

-- Nobody to write to yet: the wait is kept and told once a validator can be reached.
update auth.users set email_confirmed_at = null where id in (pg_temp.rid(5), pg_temp.rid(7));
insert into public.estimate_assemblies (id, tenant_id, created_by, name, review_state)
values (pg_temp.rid(209), pg_temp.rid(102), pg_temp.rid(5), 'Brouillon fictif 6', 'draft');
set local role service_role;
select is(public.queue_assembly_review_emails(interval '0'), 0, 'a company without a reachable validator queues nothing');
reset role;
select is((select count(*) from private.assembly_review_watch
  where tenant_id = pg_temp.rid(102) and notified_at is null), 1::bigint, 'its wait is not marked as told');
update auth.users set email_confirmed_at = now() where id = pg_temp.rid(5);
set local role service_role;
select is(public.queue_assembly_review_emails(interval '0'), 1, 'the validator who can now be reached is told');
reset role;
select is(pg_temp.told(102), '5:1:pending', 'with the ouvrage that waited');

select * from finish();
rollback;
