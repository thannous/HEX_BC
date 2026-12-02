-- A reason belongs to the exact set of displayed sale prices, separately from commercial items.
create table private.estimate_price_gap_reviews (
  version_id uuid not null references public.estimate_versions(id) on delete cascade,
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  reason text not null check (char_length(btrim(reason)) between 1 and 1000),
  primary key (version_id, fingerprint)
);
alter table private.estimate_price_gap_reviews enable row level security;
revoke all on private.estimate_price_gap_reviews from public, anon, authenticated;

-- Same active tenant, project ownership and roles as the estimate editor.
create view private.estimate_price_gap_scope with (security_invoker = true) as
  select v.id, v.tenant_id, p.is_archived,
    v.status = 'draft' and m.role in ('admin', 'engineer') as can_write
  from public.estimate_versions v
  join public.estimate_projects p on p.id = v.project_id and p.tenant_id = v.tenant_id
  join public.tenants t on t.id = v.tenant_id and t.is_active
  join public.tenant_memberships m on m.tenant_id = t.id and m.user_id = (select auth.uid())
  where v.tenant_id = (select public.current_tenant_id()) and v.calc_engine_version in (1, 3)
    and (p.user_id = m.user_id or m.role = 'admin');
revoke all on private.estimate_price_gap_scope from public, anon, authenticated;

create function public.read_estimate_price_gap_reviews(p_version_id uuid, p_fingerprints text[])
returns table (fingerprint text, reason text)
language sql stable security definer set search_path = ''
as $$
  select r.fingerprint, r.reason
  from private.estimate_price_gap_reviews r
  join private.estimate_price_gap_scope s on s.id = r.version_id
  where r.version_id = p_version_id and r.fingerprint = any(p_fingerprints);
$$;

create function public.justify_estimate_price_gap(
  p_version_id uuid, p_session_id uuid, p_fingerprint text, p_reason text
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  scope private.estimate_price_gap_scope%rowtype;
  saved_reason text;
begin
  select s.* into scope from private.estimate_price_gap_scope s where s.id = p_version_id for share;
  if not found then
    raise exception using errcode = '42501', message = 'ESTIMATE_ACCESS_DENIED';
  end if;
  if scope.is_archived or not scope.can_write then
    raise exception using errcode = '42501', message = 'ESTIMATE_READ_ONLY';
  end if;
  perform 1 from public.draft_locks l
    where l.version_id = p_version_id and l.tenant_id = scope.tenant_id and l.user_id = auth.uid()
      and l.session_id = p_session_id and l.expires_at > clock_timestamp()
    for share;
  if not found then
    raise exception using errcode = '42501', message = 'DRAFT_LOCK_REQUIRED';
  end if;

  insert into private.estimate_price_gap_reviews (version_id, fingerprint, reason)
    values (p_version_id, p_fingerprint, btrim(p_reason))
    on conflict (version_id, fingerprint) do nothing;
  select r.reason into strict saved_reason from private.estimate_price_gap_reviews r
    where r.version_id = p_version_id and r.fingerprint = p_fingerprint;
  return saved_reason;
end;
$$;
revoke all on function public.read_estimate_price_gap_reviews(uuid, text[]) from public, anon;
revoke all on function public.justify_estimate_price_gap(uuid, uuid, text, text) from public, anon;
grant execute on function public.read_estimate_price_gap_reviews(uuid, text[]) to authenticated;
grant execute on function public.justify_estimate_price_gap(uuid, uuid, text, text) to authenticated;
