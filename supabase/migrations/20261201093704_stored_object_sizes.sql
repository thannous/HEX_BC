-- Plan presence asked Storage `GET /object/info` about one file at a time. That endpoint reads only the current
-- storage.objects row, as the caller's role (`authenticated` under its JWT, `service_role` for the server key), with:
--   WHERE name COLLATE "C" = $1 AND bucket_id = $2 AND archived_at IS NULL AND is_delete_marker = false
-- and answers metadata.size as a number. This function gives the same answer for many names in one statement.
-- SECURITY INVOKER: the caller's own storage.objects policies filter the rows, as they do for the endpoint, so a
-- member learns nothing here that `info` would have refused. Additive: no table, index or policy changes.
begin;

create function public.stored_object_sizes(p_bucket text, p_names text[])
returns table (name text, size numeric)
language sql
stable
security invoker
set search_path = ''
as $$
  select o.name,
    case when (o.metadata ->> 'size') ~ '^[0-9]+(\.[0-9]+)?$' then (o.metadata ->> 'size')::numeric end
  from storage.objects o
  where o.bucket_id = p_bucket
    and o.name collate "C" = any (p_names)
    and o.archived_at is null
    and not o.is_delete_marker;
$$;

comment on function public.stored_object_sizes(text, text[]) is
  'Size of each current object of p_bucket named in p_names that the caller may read, as Storage object/info reports it.';

revoke all on function public.stored_object_sizes(text, text[]) from public, anon;
grant execute on function public.stored_object_sizes(text, text[]) to authenticated, service_role;

commit;
