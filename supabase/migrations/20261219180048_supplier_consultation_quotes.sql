-- Immutable originals. Access follows the personal workspace, including its read-only
-- accepted history. Paths are tenant/user/version/sha256.extension, never supplier names.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('supplier-consultation-quotes', 'supplier-consultation-quotes', false, 10485760,
  array['application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);

create policy supplier_quote_owner_read on storage.objects
for select to authenticated using (
  bucket_id = 'supplier-consultation-quotes'
  and exists (
    select 1 from public.supplier_consultation_workspaces w
    where w.user_id = (select auth.uid()) and w.tenant_id = (select public.current_tenant_id())
      and storage.foldername(objects.name) = array[w.tenant_id::text, w.user_id::text, w.version_id::text]
  )
);

create policy supplier_quote_owner_insert on storage.objects
for insert to authenticated with check (
  bucket_id = 'supplier-consultation-quotes'
  and storage.filename(objects.name) ~ '^[0-9a-f]{64}[.](pdf|xlsx)$'
  and exists (
    select 1 from public.supplier_consultation_workspaces w
    join public.estimate_versions v on v.id = w.version_id and v.tenant_id = w.tenant_id
    where w.user_id = (select auth.uid()) and w.tenant_id = (select public.current_tenant_id())
      and v.status = 'draft'
      and storage.foldername(objects.name) = array[w.tenant_id::text, w.user_id::text, w.version_id::text]
  )
);
