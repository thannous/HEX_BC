-- Private bucket of the CCTP copies kept by the source review of an estimate (estimate-source-references).
--
-- The application writes and reads these copies from its server (src/lib/estimates/source-reference-storage.ts), and
-- private.source_review_storage_object (20261011221312_estimate_source_reference_review.sql) refuses a copy whose
-- bucket is missing or public. No migration created the bucket: only the owned test stacks did
-- (scripts/tester-army/storage-fixtures.ts), so a database migrated from this repository could not open a CCTP copy.
--
-- Contract, the one storage-fixtures.ts checks: private, 52428800 bytes (50 MiB) per object, application/pdf only.
--  * absent: the bucket is created;
--  * present with this contract: nothing changes;
--  * present with another contract (public, another limit, other types): the migration fails and changes nothing.
--    An existing bucket is not rewritten silently; whoever made it decides.
-- No policy on storage.objects is created: no signed-in member or anonymous caller reaches these objects with their
-- own token, only the server after its checks.
--
-- Regression: supabase/tests/database/estimate-source-reference-storage.test.sql.
do $migration$
begin
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('estimate-source-references', 'estimate-source-references', false, 52428800, array['application/pdf'])
  on conflict (id) do nothing;

  if not exists (
    select 1
    from storage.buckets
    where id = 'estimate-source-references'
      and name = 'estimate-source-references'
      and public is false
      and file_size_limit = 52428800
      and allowed_mime_types = array['application/pdf']::text[]
  ) then
    raise exception using
      errcode = '55000',
      message = 'storage bucket estimate-source-references exists with another contract',
      hint = 'Expected: private, file_size_limit 52428800, allowed_mime_types {application/pdf}. Nothing was changed.';
  end if;
end
$migration$;
