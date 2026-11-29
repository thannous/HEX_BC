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
-- Lock order (rows):
--   undo page (public.undo_catalogue_import_batch): batch FOR UPDATE, waiting -> per article, its pending
--     supplier references, then the article, waiting, in id order.
--   article chunk of an import (insert with import_batch_id): batch FOR SHARE, waiting
--     (private.enforce_product_import_batch) -> the new, uncommitted article, which nobody else can wait for.
--   validation (any update of products that validates a draft of a batch): the articles it updates, waiting ->
--     the batch rows of the drafts it validated, FOR SHARE NOWAIT, once per statement (this trigger).
--     public.validate_draft_products locks its articles in id order (FOR UPDATE), as an undo page does; an update of
--     one article locks one row; a multi-row update sent directly (PostgREST) locks them in scan order, and may
--     meet a writer locking the same articles in another order: PostgreSQL detects that cycle (40P01), as it did
--     before this migration, and it involves no batch row.
-- A validation reaches the batch after its articles, the reverse of an undo page: it therefore never waits for the
-- batch, which is what keeps this trigger out of any cycle. A batch row it cannot take at once is read again
-- without a lock (its latest committed version):
--   - its undo has started and not ended: the validation is refused;
--   - otherwise it is accepted. The row was held by an undo call with nothing to do (a batch already undone), by an
--     author erased from the batch, by a DDL, or by the first page of an undo that has not committed yet. In that
--     last case the validation is the first of the two: that page waits for the articles it holds, if they are in
--     its page, and keeps them once validated, exactly as when the validation commits before the page starts.
-- Waits that remain for an undo page: the batch at its start, holding nothing (a validation's share of it, until
-- that validation commits; the undo then keeps what it validated), and articles, in id order.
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
  undoing_batch_id uuid;
begin
  -- A row validated by this statement: validated now, and not before under the same id. Drafts of no batch
  -- (other paths) are not concerned.
  -- NOT IN over a one-column subquery: a hashed subplan, whatever the row counts the cached plan was made for.
  select coalesce(pg_catalog.array_agg(distinct validated.import_batch_id), '{}'::uuid[]) into batch_ids
  from validated_rows validated
  where validated.catalogue_status = 'validated'
    and validated.import_batch_id is not null
    and validated.id not in (
      select previous.id from previous_rows previous where previous.catalogue_status = 'validated'
    );
  if pg_catalog.cardinality(batch_ids) = 0 then
    return null;
  end if;

  begin
    -- Read committed: the row returned is the latest committed version once held.
    select (pg_catalog.min(held.id::text) filter (where held.undo_started_at is not null and held.undone_at is null))::uuid
    into undoing_batch_id
    from (
      select batch.id, batch.undo_started_at, batch.undone_at
      from public.catalogue_import_batches batch
      where batch.id = any(batch_ids)
      order by batch.id
      for share nowait
    ) held;
  exception
    -- Somebody holds a batch row, perhaps an undo page waiting for the articles this statement holds: never wait.
    -- Its latest committed version decides (see the lock order above).
    when lock_not_available then
      select pg_catalog.min(batch.id::text)::uuid into undoing_batch_id
      from public.catalogue_import_batches batch
      where batch.id = any(batch_ids)
        and batch.undo_started_at is not null
        and batch.undone_at is null;
  end;

  if undoing_batch_id is not null then
    raise exception using
      errcode = '55000',
      message = 'CATALOGUE_IMPORT_UNDO_IN_PROGRESS',
      detail = undoing_batch_id::text,
      hint = 'The drafts of this import (detail: its id) can be validated once its undo has ended.';
  end if;
  return null;
end;
$$;

revoke all on function private.refuse_validation_during_catalogue_import_undo() from public, anon, authenticated;

comment on function private.refuse_validation_during_catalogue_import_undo() is
  'TI-711: refuses a statement that validates a draft of a costing workbook import whose undo has started and not ended (CATALOGUE_IMPORT_UNDO_IN_PROGRESS, detail: the id of that import). Holds the batch rows FOR SHARE NOWAIT once per statement and never waits for them: a batch row held by another session is read without a lock instead.';

create trigger refuse_validation_during_catalogue_import_undo
  after update on public.products
  referencing old table as previous_rows new table as validated_rows
  for each statement execute function private.refuse_validation_during_catalogue_import_undo();

comment on column public.catalogue_import_batches.undo_started_at is
  'Set on the first undo page. No more workbook articles can be added to the batch after this point, and none of its drafts can be validated until undone_at (CATALOGUE_IMPORT_UNDO_IN_PROGRESS).';

comment on function public.validate_draft_products(uuid[]) is
  'TI-711: an admin of the team currently selected (PRODUCT_VALIDATION_ADMIN_ONLY) validates up to 5 000 active draft articles that carry a type, a material, a unit and a supply type. Returns {validated, incomplete, skipped}: incomplete counts the active drafts left as they are, skipped every other id. Refused as a whole while the undo of the import of one of those drafts has started and not ended (CATALOGUE_IMPORT_UNDO_IN_PROGRESS).';

commit;
