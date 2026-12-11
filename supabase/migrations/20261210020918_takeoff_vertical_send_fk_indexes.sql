begin;
set local lock_timeout = '5s';

create index takeoff_vertical_send_target_fk_idx
  on public.takeoff_item_vertical_send_parts (target_id, tenant_id, project_id, version_id, item_id);
create index takeoff_vertical_send_receipt_fk_idx
  on public.takeoff_item_vertical_send_parts (receipt_id, tenant_id, project_id, version_id);
create index takeoff_vertical_retained_receipt_fk_idx
  on private.takeoff_vertical_retained_lines (receipt_id, tenant_id, project_id, version_id);

drop index public.takeoff_vertical_send_by_target;
drop index public.takeoff_vertical_send_by_receipt;
commit;
