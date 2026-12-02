begin;

-- A printed detail has its own verified scale. Seal only axes stored in that same view.
create or replace function public.save_takeoff_pipe_trace(p_tenant uuid, p_job uuid, p_page uuid, p_actor uuid, p_intent uuid, p_stamp text default null, p_proof jsonb default null)
returns jsonb language plpgsql security invoker set search_path = pg_catalog as $$
declare
  job public.takeoff_jobs;
  page public.takeoff_vector_pages;
  receipt takeoff_internal.pipe_trace_receipts;
  scale_verified boolean;
begin
  -- Apply current_tenant_id()'s selection to the operator behind the service call.
  if p_tenant is distinct from (select m.tenant_id from public.tenant_memberships m
      join public.tenants t on t.id=m.tenant_id and t.is_active where m.user_id=p_actor
      order by m.is_default desc, m.created_at asc limit 1 for share of m,t) then return null; end if;
  select j.* into job from public.takeoff_jobs j
    join public.estimate_projects p on p.tenant_id = j.tenant_id and p.id = j.project_id and not p.is_archived
    join public.tenant_memberships m on m.tenant_id = j.tenant_id and m.user_id = p_actor
    join public.tenants t on t.id = j.tenant_id and t.is_active
    where j.tenant_id = p_tenant and j.id = p_job and j.status = 'completed' and j.level = 'C' and j.plan_set_id is not null
      and (m.role = 'admin' or (m.role = 'engineer' and p.user_id = p_actor))
    for update of j for share of p, m, t;
  if not found then return null; end if;
  if job.estimate_version_id is not null then
    perform 1 from public.estimate_versions v where v.id=job.estimate_version_id and v.tenant_id=p_tenant and v.project_id=job.project_id for share;
    if not found then return null; end if;
  end if;
  select * into page from public.takeoff_vector_pages where id = p_page and tenant_id = p_tenant and job_id = p_job for update;
  if not found then return null; end if;
  select * into receipt from takeoff_internal.pipe_trace_receipts where vector_page_id = p_page and intent = p_intent;
  if found then
    if receipt.created_by <> p_actor then return null; end if;
    if p_stamp is null then
      -- A lookup checks the original command exactly, including the complete map of selected branches.
      if p_proof is distinct from jsonb_build_object('reason',receipt.proof->'reason','revision',receipt.proof->'revision',
          'source_sha256',receipt.proof->'source_sha256','seed_id',receipt.proof->'seed_id','choices',receipt.proof->'choices') then
        raise exception using errcode = '23505', message = 'TAKEOFF_PIPE_TRACE_INTENT_CONFLICT';
      end if;
    elsif receipt.proof is distinct from p_proof then return null;
    end if;
  elsif p_stamp is null then
    return null;
  else
    -- Keep edits to this selected preparation, its source file, and the published network axes
    -- ordered with validation. The page lock above also serializes a second scale check.
    perform 1 from public.takeoff_preparations where tenant_id=p_tenant and project_id=job.project_id for share;
    perform 1 from public.plan_files where tenant_id=p_tenant and id=page.plan_file_id for share;
    perform 1 from public.takeoff_item_geometries g join public.takeoff_items i on i.id=g.takeoff_item_id
      where g.tenant_id=p_tenant and g.job_id=p_job and g.vector_page_id=p_page and g.geometry ->> 'kind'='network'
      order by g.takeoff_item_id for share of g,i;
    if page.reading #>> '{scale,status}' = 'zoned' then
      select exists (
        select 1 from jsonb_array_elements(page.reading #> '{scale,zones}') with ordinality as region(spec, position)
        where region.spec ->> 'status' = 'verified' and p_proof #>> '{scale,status}' = 'verified'
          and region.spec -> 'title' = p_proof #> '{scale,zone}'
          and region.spec -> 'denominator' = p_proof #> '{scale,denominator}'
          and jsonb_typeof(p_proof -> 'segments') = 'array' and jsonb_array_length(p_proof -> 'segments') > 0
          and not exists (
            select segment ->> 'itemId' from jsonb_array_elements(p_proof -> 'segments') segment
            except
            select g.takeoff_item_id::text from public.takeoff_item_geometries g
            where g.tenant_id = p_tenant and g.job_id = p_job and g.vector_page_id = p_page
              and g.geometry ->> 'kind' = 'network' and g.geometry -> 'scale_zone' = to_jsonb(region.position - 1)
          )
      ) into scale_verified;
    else
      scale_verified := coalesce(page.reading #>> '{scale,status}', '') in ('calibrated','verified');
    end if;
    if p_stamp is distinct from public.takeoff_pipe_trace_stamp(p_tenant,p_job,p_page)
      or page.plan_file_id is null or p_proof ->> 'plan_file_id' is distinct from page.plan_file_id::text
      or p_proof ->> 'page_id' is distinct from p_page::text or p_proof ->> 'source_page' is distinct from page.source_page::text
      or not scale_verified
      or not exists (select 1 from jsonb_array_elements(job.preparation_snapshot #> '{preparation,sources}') source
        where source ->> 'document_id' = page.plan_file_id::text and source ->> 'plan_set_id' = job.plan_set_id::text
          and source ->> 'kind' = 'plan' and source ->> 'active' = 'true' and source ->> 'confirmed' = 'true'
          and source ->> 'content_hash' = p_proof ->> 'source_sha256') then return null; end if;
    insert into takeoff_internal.pipe_trace_receipts(vector_page_id, intent, created_by, proof)
      values(p_page, p_intent, p_actor, p_proof) returning * into receipt;
  end if;
  return receipt.proof || jsonb_build_object('id',receipt.id,'created_at',receipt.created_at,'created_by',receipt.created_by);
end;
$$;

commit;
