\set ON_ERROR_STOP on
-- The initial application ran with the migration chain. Replaying it must preserve all three function bodies.
create temporary view workbook_functions as
select oid, pg_get_functiondef(oid) as definition from pg_proc where oid in (
  'public.start_mergeone_workbook_import(uuid,text,jsonb)'::regprocedure,
  'public.apply_mergeone_workbook(uuid,jsonb)'::regprocedure,
  'public.undo_mergeone_workbook_batch(uuid)'::regprocedure
);
create temporary table before_replay as select * from workbook_functions;
\ir ../../migrations/20261210002138_mergeone_workbook_article_labor_defaults.sql
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(1);
select set_eq('select * from workbook_functions', 'select * from before_replay', 'replay preserves the exact recording, write and undo functions');
select * from finish();
rollback;
