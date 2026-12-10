-- Build the stored answer chain of a plan re-read before comparison-only publication.
-- Existing estimates and bookmarks can still refer to these revisions. Only fixtures for
-- readers, sends or concurrent changes of such historical rows use this helper.
create function pg_temp.historical_answer_chain_sql(p_job uuid) returns text language sql as $$
  select format($statement$
    do $history$
    declare original_role text := current_setting('session_replication_role');
    begin
      perform set_config('session_replication_role','replica',true);
      update public.takeoff_item_answers a
      set comparison_only=false, replaces_answer_id=(
        select h.id from public.takeoff_item_answers h
        where h.tenant_id=a.tenant_id and h.project_id=a.project_id and h.item_id=a.item_id
          and h.plan_logical_id=a.plan_logical_id and h.reading_revision<a.reading_revision and not h.comparison_only
        order by h.reading_revision desc limit 1)
      where a.job_id=%L and a.comparison_only and a.origin='reading';
      perform set_config('session_replication_role',original_role,true);
    end $history$;
  $statement$,p_job);
$$;
