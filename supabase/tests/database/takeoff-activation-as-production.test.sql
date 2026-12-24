-- 20261224050900_takeoff_activation_as_production.sql: a database built from the migrations starts an analysis the way
-- production does. Without that migration every other takeoff file would prove a path no company uses. The row counts
-- are left to the tables' own singleton keys.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(5);

select is(public.takeoff_launch_is_active(), true, 'confirming a brief reserves the affaire''s automatic start');
select is(public.takeoff_plan_dispatch_is_active(), true, 'a request runs one analysis per plan');
select is(public.takeoff_item_list_order_is_active(), true, 'the measuring list order is open');
select results_eq($$select active_from from private.takeoff_completion_activation
    union all select active_from from private.takeoff_launch_activation
    union all select active_from from private.takeoff_plan_dispatch_activation
    union all select active_from from private.takeoff_item_list_order_activation$$,
  $$values ('2026-11-23 10:17:52.585943+00'::timestamptz), ('2026-11-23 10:18:01.287077+00'), ('2026-11-23 10:18:08.964482+00'),
    ('2026-11-23 10:18:17.965838+00')$$, 'each from the date it was activated in production');
select is((select count(*)::integer from private.takeoff_object_reading_activation), 0,
  'the object reading stays a rollout, company by company');
select * from finish();
rollback;
