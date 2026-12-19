\set ON_ERROR_STOP on
-- Reapply the workbook migrations in order, and replay each one at its own point in the chain.
create temporary view workbook_functions as
select oid, pg_get_functiondef(oid) as definition from pg_proc where oid in (
  'public.start_mergeone_workbook_import(uuid,text,jsonb)'::regprocedure,
  'public.apply_mergeone_workbook(uuid,jsonb)'::regprocedure,
  'public.finish_mergeone_workbook_import(uuid)'::regprocedure,
  'public.import_mergeone_workbook_batch(uuid,jsonb,text)'::regprocedure,
  'public.undo_mergeone_workbook_batch(uuid)'::regprocedure,
  'public.undo_catalogue_import_batch(uuid,integer)'::regprocedure
);
create temporary table before_replay as select * from workbook_functions;
\ir ../../migrations/20261210045339_mergeone_workbook_import_batches.sql
create temporary table first_application as select * from workbook_functions;
\ir ../../migrations/20261210045339_mergeone_workbook_import_batches.sql
create temporary table second_application as select * from workbook_functions;
\ir ../../migrations/20261210045341_mergeone_workbook_article_labor_defaults.sql
create temporary table with_labor as select * from workbook_functions;
\ir ../../migrations/20261210045341_mergeone_workbook_article_labor_defaults.sql
create temporary table labor_replayed as select * from workbook_functions;
\ir ../../migrations/20261219002018_imported_kits_start_as_drafts.sql
create temporary table with_draft_kits as select * from workbook_functions;
\ir ../../migrations/20261219002018_imported_kits_start_as_drafts.sql
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(4);
select set_eq('select * from second_application', 'select * from first_application', 'the import batch migration is replayable');
select set_eq('select * from labor_replayed', 'select * from with_labor', 'the labor migration is replayable');
select set_eq('select * from workbook_functions', 'select * from with_draft_kits', 'the draft kits migration is replayable');
select set_eq('select * from workbook_functions', 'select * from before_replay', 'replaying the chain preserves all six function definitions');
select * from finish();
rollback;
