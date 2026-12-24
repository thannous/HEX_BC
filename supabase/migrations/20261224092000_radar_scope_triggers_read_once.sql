-- The radar's alerts and evidences no longer read their estimate through its access rules for each row written.
--
-- Two triggers copy the affaire and the company of the estimate onto each alert and evidence. Under the member's rights,
-- each read went through the policies of estimate_versions and estimate_projects, and Postgres chose how from its
-- statistics: when they predate the last affaires created, it checked every affaire of the database again for each row.
-- Opening the radar for the first time over 1,900 lines (2,900 alerts) then took over 10 s instead of 3 s locally.
-- Reopening it, which only refreshes the dates of its alerts, paid the same read for each of them.
--
-- On insert, the read runs as the function's owner. It gives no right: the insert policies, unchanged, accept a row only
-- when the member may read its estimate, so the values copied are those they already read. Any other row is refused by
-- these policies before the constraints are checked, with one answer whether its estimate is hidden or does not exist.
--
-- On update, the read keeps the member's rights, because the update policies check less: an update without a filter can
-- name an estimate the member may not read, and copying its affaire would then place the row in a colleague's radar.
-- It now runs only when the row's estimate, affaire or company changes; the radar never changes them.
begin;

create function private.assign_radar_row_scope()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  v_project_id uuid;
  v_tenant_id uuid;
begin
  select ev.project_id, ev.tenant_id
    into v_project_id, v_tenant_id
  from public.estimate_versions ev
  where ev.id = new.version_id;

  new.project_id := coalesce(v_project_id, new.project_id);
  new.tenant_id := coalesce(v_tenant_id, new.tenant_id, public.current_tenant_id());
  return new;
end;
$$;
revoke all on function private.assign_radar_row_scope() from public, anon, authenticated, service_role;

create or replace trigger set_estimate_risk_alerts_scope
  before insert on public.estimate_risk_alerts
  for each row execute function private.assign_radar_row_scope();
create trigger set_estimate_risk_alerts_scope_on_update
  before update on public.estimate_risk_alerts
  for each row
  when ((new.version_id, new.project_id, new.tenant_id) is distinct from (old.version_id, old.project_id, old.tenant_id))
  execute function public.assign_estimate_risk_alerts_scope();

create or replace trigger set_estimate_line_evidences_scope
  before insert on public.estimate_line_evidences
  for each row execute function private.assign_radar_row_scope();
create trigger set_estimate_line_evidences_scope_on_update
  before update on public.estimate_line_evidences
  for each row
  when ((new.version_id, new.project_id, new.tenant_id) is distinct from (old.version_id, old.project_id, old.tenant_id))
  execute function public.assign_estimate_line_evidences_scope();

commit;
