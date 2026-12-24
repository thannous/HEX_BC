-- The four switches of the takeoff's launch, on in every database as they are in production, where the owner set them by
-- hand on 23 November 2026 (docs/testing/shared-supabase-applications.json). Without them a database built from the
-- migrations launches by a path that production refuses. A row already set keeps its dates: production does not change.
-- The dates are production's, not now(): the wait ceiling runs from the cut-off, so a fresh one would leave expired
-- retries open for its first 24 hours. On a database that already holds open local analyses, those waiting for more than
-- 24 hours are closed at the next recovery, with their failure notice; ended analyses are not touched.
begin;
set local lock_timeout = '5s';

-- In the order they depend on each other. The waiting rule keeps the table's defaults (15 minutes, 24 hours).
insert into private.takeoff_completion_activation (active_from) values ('2026-11-23 10:17:52.585943+00') on conflict do nothing;
insert into private.takeoff_launch_activation (active_from) values ('2026-11-23 10:18:01.287077+00') on conflict do nothing;
insert into private.takeoff_plan_dispatch_activation (active_from) values ('2026-11-23 10:18:08.964482+00') on conflict do nothing;
insert into private.takeoff_item_list_order_activation (active_from) values ('2026-11-23 10:18:17.965838+00') on conflict do nothing;

commit;
