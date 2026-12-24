-- « Relancer ce plan » on a plan left out (« Ignorer ») of the last confirmation: the plan came back active but not
-- confirmed, and every reader of an analysis asks for both. It now comes back with the confirmation of its attested copy.
begin;
set local lock_timeout = '5s';

create or replace function public.read_takeoff_plan_preparation(p_tenant_id uuid, p_project_id uuid, p_revision integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  prep public.takeoff_preparations;
  seal jsonb;
  restored jsonb;
begin
  select * into prep from public.takeoff_preparations p
    where p.tenant_id=p_tenant_id and p.project_id=p_project_id and p.revision=p_revision;
  if not found then return null; end if;
  if prep.confirmed_at is null then
    select r.preparation_snapshot into seal from public.takeoff_launch_requests r
      where r.tenant_id=p_tenant_id and r.project_id=p_project_id and r.origin='automatic' and r.admitted_at is not null
        and r.brief_framing->'preparationRevision'=to_jsonb(p_revision)
        and r.preparation_snapshot->'preparation_revision'=to_jsonb(p_revision)
        and r.preparation_snapshot#>'{readiness,can_launch}'='true'::jsonb
      order by r.admitted_at desc, r.id desc limit 1;
    return seal;
  end if;
  seal := prep.confirmed_snapshot;
  if not (seal#>'{preparation,sources}' @> '[{"selected_in_plan_set":true}]') then return seal; end if;

  -- The options remember a plan skipped for one launch as selected_in_plan_set. Restore only
  -- a previously attested copy of that exact file and source version. Keep today's pages and settings.
  select jsonb_agg(case when proof.source is null then s.source else
    (s.source - 'selected_in_plan_set') || jsonb_build_object('active',true,'confirmed',true,'content_hash',proof.source->'content_hash')
      || jsonb_strip_nulls(jsonb_build_object('sealed_page_count',proof.source->'sealed_page_count')) end order by s.ord)
    into restored
  from jsonb_array_elements(seal#>'{preparation,sources}') with ordinality s(source,ord)
  left join lateral (
    -- Confirmed in the request itself, by its member or by the server for a dossier's brief. The requests this function
    -- fed before carry the plan unconfirmed: they prove nothing, and the confirmation they came from is found behind them.
    select prior.source from public.takeoff_launch_requests r
    cross join lateral jsonb_array_elements(r.preparation_snapshot#>'{preparation,sources}') prior(source)
    where s.source->'selected_in_plan_set'='true' and s.source->>'kind'='plan'
      and r.tenant_id=p_tenant_id and r.project_id=p_project_id and r.admitted_at is not null and r.intent<>'hand_measure'
      and prior.source->'active'='true' and prior.source->'confirmed'='true' and prior.source->>'kind'='plan'
      and prior.source->>'document_id'=s.source->>'document_id' and prior.source->>'plan_set_id'=s.source->>'plan_set_id'
      and prior.source->>'file_path'=s.source->>'file_path'
      and prior.source->>'source_version' is not distinct from s.source->>'source_version'
      and prior.source->>'content_hash' ~ '^[0-9a-f]{64}$'
      and (s.source->>'content_hash' is null or s.source->>'content_hash'=prior.source->>'content_hash')
    order by r.admitted_at desc,r.id desc limit 1
  -- The confirmation checks the scales of the plans it keeps, never those of a plan left out: drawn on other bytes, they
  -- leave the plan out, to be confirmed again.
  ) proof on not exists (select from (values
    (case when s.source#>'{sheet_scales,pages}' <> '[]' then s.source#>>'{sheet_scales,sha256}' end), (s.source#>>'{view_scales,sha256}'),
    (s.source#>>'{drawing_view,scaleSheets,sha256}')) scales(sha256) where scales.sha256 <> proof.source->>'content_hash');
  return jsonb_set(seal,'{preparation,sources}',restored);
end;
$$;

commit;
