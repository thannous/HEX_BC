-- The dossier keeps the sources for successive selections. A single analysis
-- still admits at most 20 files / 100 MiB, even for an affaire-wide set.
begin;
set local lock_timeout = '5s';

-- Replace the body in place. Keep the existing trigger, owner and restricted ACL.
create or replace function public.enforce_plan_set_resource_budget()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count bigint;
  v_bytes bigint;
  v_dossier_copy boolean := false;
begin
  if new.plan_set_id is null then
    return new;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(new.plan_set_id::text, 0)
  );

  if new.file_size_bytes is null or new.file_size_bytes <= 0 or new.file_size_bytes > 52428800 then
    raise exception using errcode = '23514', message = 'PLAN_FILE_SIZE_BUDGET_EXCEEDED';
  end if;

  -- The primary key also fences concurrent retries of the same reservation.
  -- Let the insert return its normal unique violation, even at capacity.
  select pg_catalog.count(*) + 1, coalesce(pg_catalog.sum(f.file_size_bytes), 0) + new.file_size_bytes
    into v_count, v_bytes
  from public.plan_files f
  where f.plan_set_id = new.plan_set_id and f.id <> new.id;

  if v_count <= 20 and v_bytes <= 104857600 then
    return new;
  end if;

  -- Only a distinct working copy of a real plan of this same project qualifies.
  -- guard_intake_plan_copy_lifecycle also locks and validates its live source
  -- and Storage object under the caller's rights before the insert completes.
  if new.metadata ->> 'source' = 'affaire-intake' and new.file_type = 'application/pdf'
     and (tg_op = 'INSERT' or old.metadata ->> 'source' = 'affaire-intake') then
    select exists (
      -- Same project-wide selection as private.takeoff_brief_plan_copies.
      with candidates as (
        select s.id, s.project_id, s.updated_at,
          (s.metadata @> '{"default_import_plan_set":true}'
            and pg_catalog.jsonb_typeof(s.metadata -> 'source') = 'string') is true as marked,
          pg_catalog.lower(pg_catalog.btrim(s.name)) = 'plans import' as named
        from public.plan_sets s
        where s.tenant_id = new.tenant_id and s.estimate_version_id is null
          and s.project_id = (select t.project_id from public.plan_sets t
            where t.id = new.plan_set_id and t.tenant_id = new.tenant_id)
      ), chosen as (
        select c.id, c.project_id from candidates c
        where c.marked or (c.named and (select pg_catalog.count(*) from candidates where named) = 1)
        order by c.marked desc, exists(select 1 from public.plan_files f where f.plan_set_id = c.id) desc,
          c.updated_at desc, c.id
        limit 1
      )
      select 1 from chosen s
      join public.affaire_intake_documents d on d.tenant_id = new.tenant_id and d.project_id = s.project_id
      where s.id = new.plan_set_id
        and (auth.uid() is null or (new.tenant_id = public.current_tenant_id()
          and public.can_read_affaire_intake_project(s.project_id, new.tenant_id)))
        and d.id = (new.metadata ->> 'intake_document_id')::uuid
        and d.id::text = new.metadata ->> 'intake_document_id'
        and d.upload_id::text = new.metadata ->> 'intake_upload_id'
        and d.deleted_at is null and d.deletion_token is null
        and d.upload_status = 'uploaded' and d.classification_status = 'classified' and d.document_kind = 'plans'
        and (pg_catalog.lower(d.mime_type) = 'application/pdf' or pg_catalog.lower(d.file_name) like '%.pdf')
        and (d.source_provider = 'google_drive' or d.size_bytes = new.file_size_bytes)
        and not exists (
          select 1 from public.plan_files f
          where f.plan_set_id = s.id and f.id <> new.id and f.metadata ->> 'source' = 'affaire-intake'
            and pg_catalog.lower(f.metadata ->> 'intake_document_id') = d.id::text
        )
    ) into v_dossier_copy;
  end if;

  -- Bound the stored set by preparation's 500 sources and the 2 GiB dossier
  -- envelope. Ordinary uploads and version-specific sets retain both limits.
  if v_count > 500 or (not v_dossier_copy and v_count > 20) then
    raise exception using errcode = '23514', message = 'PLAN_SET_FILE_COUNT_BUDGET_EXCEEDED';
  end if;
  if v_bytes > 2147483648 or (not v_dossier_copy and v_bytes > 104857600) then
    raise exception using errcode = '23514', message = 'PLAN_SET_TOTAL_SIZE_BUDGET_EXCEEDED';
  end if;

  return new;
end;
$$;

commit;
