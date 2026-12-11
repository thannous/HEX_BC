create table public.affaire_plan_comparisons (
  tenant_id uuid not null,
  project_id uuid not null,
  source_key text not null check (source_key ~ '^[0-9a-f]{64}$'),
  revision integer not null check (revision > 0),
  sources jsonb not null check (jsonb_typeof(sources) = 'object'),
  decisions jsonb not null check (jsonb_typeof(decisions) = 'object'),
  updated_at timestamptz not null default now(),
  updated_by uuid not null,
  primary key (tenant_id, project_id, source_key),
  foreign key (project_id, tenant_id) references public.estimate_projects (id, tenant_id) on delete cascade
);

alter table public.affaire_plan_comparisons enable row level security;
revoke all on public.affaire_plan_comparisons from public, anon, authenticated, service_role;
grant select on public.affaire_plan_comparisons to authenticated;
grant select, insert, update, delete on public.affaire_plan_comparisons to service_role;

-- Members may read the same active affaires as the takeoff. Only the server
-- writes after checking the accepted estimate, plan snapshots and row revision.
create policy affaire_plan_comparisons_read on public.affaire_plan_comparisons
  for select to authenticated
  using ((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)));
