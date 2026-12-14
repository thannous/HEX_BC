-- Internal tracking only. Keep the customer's source document reference untouched.
alter table private.document_counters drop constraint document_counters_nature_check;
alter table private.document_counters add constraint document_counters_nature_check
  check (nature in ('DEV','COM','SIT','FAC','AVO'));
alter table public.finance_plans add column document_numbers jsonb not null default '{}';

-- AFTER means ON CONFLICT DO NOTHING and a failed revision check consume nothing.
-- Only this trigger writes the index, never the submitted worksheet.
create function private.index_finance_documents() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  previous jsonb := case when tg_op='UPDATE' then old.plan else '{}'::jsonb end;
  numbers jsonb := '{}';
  entry record;
  item jsonb;
  project_code text;
  customer_code text;
  fresh boolean;
begin
  -- Reject a forged link, including a reassignment of an already tracked job.
  -- Unrelated edits remain possible when a historical source has disappeared.
  for entry in select j->>'projectId' project_id, h->>'id' prior_id, h->>'projectId' prior_project
    from jsonb_array_elements(new.plan->'jobs') j
    left join jsonb_array_elements(previous->'jobs') h on h->>'id'=j->>'id'
    where (j->>'projectId') is distinct from (h->>'projectId')
  loop
    if entry.prior_id is not null or not exists(
      select 1 from public.estimate_projects p where p.tenant_id=new.tenant_id
        and p.id=entry.project_id::uuid and not p.is_archived for key share
    ) then
      raise exception using errcode='22023', message='FINANCE_PROJECT_INVALID';
    end if;
  end loop;
  perform 1 from private.document_naming where tenant_id=new.tenant_id for share;
  if not found then return null; end if;
  for entry in
    with docs as (
      select i->>'id' id, i->>'jobId' job_id, case when i->>'state'='draft' then 'SIT' else 'FAC' end series
      from jsonb_array_elements(new.plan->'invoices') i
      union all
      select c->>'id', i->>'jobId', 'AVO'
      from jsonb_array_elements(new.plan->'credits') c
      join jsonb_array_elements(new.plan->'invoices') i on i->>'id'=c->>'invoiceId'
    ), prior as (
      select i->>'id' id, i->>'state' state, i->>'jobId' job_id, null::text invoice_id
        from jsonb_array_elements(previous->'invoices') i
      union all
      select c->>'id', 'credit', null, c->>'invoiceId' from jsonb_array_elements(previous->'credits') c
    )
    select d.*, p.state as was, p.job_id as prior_job, p.invoice_id as prior_invoice,
      j->>'projectId' project_id, c->>'invoiceId' invoice_id
    from docs d
    left join prior p on p.id=d.id
    left join jsonb_array_elements(new.plan->'jobs') j on j->>'id'=d.job_id
    left join jsonb_array_elements(new.plan->'credits') c on c->>'id'=d.id
    order by d.series, d.id -- Consistent lock order across submissions.
  loop
    item := coalesce(new.document_numbers->entry.id, '{}'::jsonb);
    if entry.was is not null and ((entry.was='credit') <> (entry.series='AVO')
      or (item ? 'FAC' and entry.series='SIT')
      or (entry.was='credit' and entry.prior_invoice is distinct from entry.invoice_id)
      or (item <> '{}'::jsonb and entry.prior_job is not null and entry.prior_job is distinct from entry.job_id)) then
      raise exception using errcode='22023', message='FINANCE_DOCUMENT_FROZEN';
    end if;
    fresh := entry.was is null or (entry.series='FAC' and entry.was='draft');
    if fresh then
      item := item || jsonb_build_object(entry.series,private.next_document_reference(new.tenant_id,entry.series));
    end if;
    if fresh and entry.series='AVO' and (new.document_numbers->entry.invoice_id) ? 'project' then
      item := item || jsonb_strip_nulls(jsonb_build_object(
        'project',new.document_numbers->entry.invoice_id->>'project',
        'customer',new.document_numbers->entry.invoice_id->>'customer'));
    end if;
    if item <> '{}'::jsonb then
      if entry.project_id is not null and not (item ? 'project') then
        select private.document_code(p.tenant_id,'project',p.id,coalesce(nullif(btrim(p.reference),''),p.name)),
               private.document_code(p.tenant_id,'customer',p.customer_id,nullif(btrim(p.client_name),''))
          into project_code,customer_code
        from public.estimate_projects p where p.id=entry.project_id::uuid and p.tenant_id=new.tenant_id;
        if not found and fresh then
          raise exception using errcode='22023', message='FINANCE_PROJECT_INVALID';
        end if;
        item := item || jsonb_strip_nulls(jsonb_build_object('project',project_code,'customer',customer_code));
      end if;
      numbers := numbers || jsonb_build_object(entry.id,item);
    end if;
  end loop;
  if numbers is distinct from new.document_numbers then
    update public.finance_plans set document_numbers=numbers where tenant_id=new.tenant_id;
  end if;
  return null;
end;
$$;
revoke all on function private.index_finance_documents() from public,anon,authenticated,service_role;
create trigger finance_document_numbers after insert or update of plan on public.finance_plans
  for each row execute function private.index_finance_documents();
