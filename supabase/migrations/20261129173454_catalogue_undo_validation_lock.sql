-- TI-711, lot 8: a draft of a costing workbook import is never validated while that import is being undone.
--
-- Until now only the server read the batch before each validation statement (refuseImportBeingUndone): an undo
-- starting between that read and the statement still found the drafts validated and kept them, and articles
-- validated by id (public.validate_draft_products called with ids, a direct update of the article by an
-- administrator, a server writer) were not checked at all. The database now decides, for every path: a statement
-- that turns a draft of a batch into a validated article holds that batch row, and is refused
-- (CATALOGUE_IMPORT_UNDO_IN_PROGRESS) when its undo has started and not ended. After undone_at, what the undo kept
-- validates like any draft. Nothing is dropped, no row changes, nothing is activated.
--
-- Lock order (rows; a transaction never waits for a row of a lower level while it holds one of a higher level):
--   undo page (public.undo_catalogue_import_batch): batch FOR UPDATE, waiting -> per article, its pending
--     supplier references, then the article, waiting, in id order.
--   article chunk of an import (insert with import_batch_id): batch FOR SHARE, waiting
--     (private.enforce_product_import_batch) -> the new, uncommitted article, which nobody else can wait for.
--   validation (public.validate_draft_products, any update of products): the articles, waiting (FOR UPDATE in id
--     order in validate_draft_products; the updated row elsewhere) -> the batch rows of the drafts it validated,
--     FOR SHARE NOWAIT, once per statement (this trigger).
-- A validation reaches the batch after its articles, the reverse of an undo page: it may therefore never wait for
-- the batch. A batch row it cannot take at once is held by an undo page (the undo is the only member path that
-- updates or locks that row exclusively), so the validation is refused at once and releases its articles, which
-- that page may be waiting for. Waits that remain: a validation waits for articles only, in id order like the undo
-- page, and holds no batch row while it waits; an undo page waits for a running validation's share of the batch,
-- then keeps what it validated, as before. No cycle can form.
begin;

-- Statement level: one look at the batch rows per statement, whatever the number of drafts it validates.
-- Security definer for one reason: the batch row is held under a share lock, which a member holding SELECT only
-- cannot take.
create function private.refuse_validation_during_catalogue_import_undo()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  batch_ids uuid[];
  undoing boolean;
begin
  -- A row validated by this statement: validated now, and not before under the same id. Drafts of no batch
  -- (other paths) are not concerned.
  select coalesce(pg_catalog.array_agg(distinct validated.import_batch_id), '{}'::uuid[]) into batch_ids
  from validated_rows validated
  where validated.catalogue_status = 'validated'
    and validated.import_batch_id is not null
    and not exists (
      select 1 from previous_rows previous
      where previous.id = validated.id and previous.catalogue_status = 'validated'
    );
  if pg_catalog.cardinality(batch_ids) = 0 then
    return null;
  end if;

  begin
    -- Read committed: the row returned is the latest committed version once held.
    select coalesce(pg_catalog.bool_or(held.undo_started_at is not null and held.undone_at is null), false)
    into undoing
    from (
      select batch.undo_started_at, batch.undone_at
      from public.catalogue_import_batches batch
      where batch.id = any(batch_ids)
      order by batch.id
      for share nowait
    ) held;
  exception
    -- An undo page holds the batch, and may be waiting for the articles this statement holds.
    when lock_not_available then
      undoing := true;
  end;

  if undoing then
    raise exception using
      errcode = '55000',
      message = 'CATALOGUE_IMPORT_UNDO_IN_PROGRESS',
      hint = 'The drafts of this import can be validated once its undo has ended.';
  end if;
  return null;
end;
$$;

revoke all on function private.refuse_validation_during_catalogue_import_undo() from public, anon, authenticated;

comment on function private.refuse_validation_during_catalogue_import_undo() is
  'TI-711: refuses a statement that validates a draft of a costing workbook import whose undo has started and not ended (CATALOGUE_IMPORT_UNDO_IN_PROGRESS). Holds the batch rows FOR SHARE NOWAIT once per statement: an undo page holding a batch refuses the validation at once.';

create trigger refuse_validation_during_catalogue_import_undo
  after update on public.products
  referencing old table as previous_rows new table as validated_rows
  for each statement execute function private.refuse_validation_during_catalogue_import_undo();

comment on column public.catalogue_import_batches.undo_started_at is
  'Set on the first undo page. No more workbook articles can be added to the batch after this point, and none of its drafts can be validated until undone_at (CATALOGUE_IMPORT_UNDO_IN_PROGRESS).';

comment on function public.validate_draft_products(uuid[]) is
  'TI-711: an admin of the team currently selected (PRODUCT_VALIDATION_ADMIN_ONLY) validates up to 5 000 active draft articles that carry a type, a material, a unit and a supply type. Returns {validated, incomplete, skipped}: incomplete counts the active drafts left as they are, skipped every other id. Refused as a whole while the undo of the import of one of those drafts has started and not ended (CATALOGUE_IMPORT_UNDO_IN_PROGRESS).';

commit;
