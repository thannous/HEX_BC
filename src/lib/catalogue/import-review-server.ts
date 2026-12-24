import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { getAuthenticatedTenantContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { buildCatalogueAccess, canAddToCatalogue, canEditCatalogueRecord } from "@/lib/catalogue/access";
import { readEngineersCanEditShared } from "@/lib/catalogue/access-server";
import { workbookSupplierNameKey } from "@/lib/catalogue/costing-workbook";
import {
  CATALOGUE_IMPORT_BATCH_PAGE_SIZE,
  REFERENCE_QUEUE_CHANGED,
  REVIEW_REFERENCES_MAX,
  type BulkProductsInput,
  type BulkProductsResult,
  type CatalogueImportBatchPage,
  type CatalogueImportBatchPosition,
  type CreateSupplierAliasInput,
  type LatestTemplateImport,
  type PendingReferencesQuery,
  type PendingSupplierReferencePage,
  type ReviewReferencesInput,
  type ReviewReferencesResult,
  type SupplierAlias,
  TEMPLATE_IMPORT_UNDO_BLOCKED,
  mergeOneImportCountsSchema,
  templateImportCountsSchema,
  type UndoImportResult,
} from "@/lib/catalogue/import-review-contract";
import {
  bulkValidationSummary, CATALOGUE_BULK_INCOMPLETE, CATALOGUE_IMPORT_UNDO_IN_PROGRESS, CATALOGUE_IMPORT_UNDO_IN_PROGRESS_MESSAGE,
} from "@/lib/catalogue/import-review-feedback";
import { catalogueStatusError, importUndoRefusal, PRODUCT_WRITE_REFUSAL } from "@/lib/catalogue/product-writes";
import { ApiError, badRequest, conflict, forbidden, mapSupabaseError, notFound, type SupabaseErrorLike } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import type { SelectList } from "@/lib/supabase/select-columns";

/**
 * Server side of what follows an import of the costing workbook (TI-711). The database functions decide who
 * may do what and what is left out (review_supplier_references, validate_draft_products,
 * assign_products_supply_type, undo_catalogue_import_batch); this module scopes every read to the active
 * company, turns a filter into the rows it names, and words the refusals.
 */

type Context = AuthenticatedTenantContext;

async function editorContext(): Promise<Context> {
  const context = await getAuthenticatedTenantContext();
  if (!canAddToCatalogue(context.tenantRole)) throw forbidden(PRODUCT_WRITE_REFUSAL);
  return context;
}

const ALIAS_TAKEN = "Ce nom est déjà associé à un autre fournisseur. Retirez d’abord cette association.";
const SUPPLIER_GONE = "Ce fournisseur est introuvable ou archivé.";

export async function listSupplierAliases(): Promise<{ items: SupplierAlias[] }> {
  const { supabase, tenantId } = await getAuthenticatedTenantContext();
  const { data, error } = await readAllRows(() => supabase.from("supplier_aliases")
    .select("id, supplier_id, alias, created_at, suppliers!inner(name)", { count: "exact" }).eq("tenant_id", tenantId));
  if (error) throw mapSupabaseError(error, "Impossible de lire les noms associés aux fournisseurs.");
  const items = (data ?? []).map((row) => ({
    id: row.id, supplier_id: row.supplier_id, supplier_name: row.suppliers.name, alias: row.alias, created_at: row.created_at,
  }));
  return { items: items.sort((left, right) => left.alias.localeCompare(right.alias, "fr")) };
}

/**
 * Remembers that the workbook writes this name for this supplier: the next previews attach its references
 * without a correction. Asking again for the same pair changes nothing; a name already given to another
 * supplier is refused, since one name must stand for one supplier.
 */
export async function createSupplierAlias(input: CreateSupplierAliasInput): Promise<{ item: SupplierAlias }> {
  const { supabase, tenantId } = await editorContext();
  const supplier = await supabase.from("suppliers").select("id, name")
    .eq("tenant_id", tenantId).eq("id", input.supplier_id).eq("is_active", true).maybeSingle();
  if (supplier.error) throw mapSupabaseError(supplier.error, "Impossible de lire le fournisseur.");
  if (!supplier.data) throw notFound(SUPPLIER_GONE);

  const aliasKey = workbookSupplierNameKey(input.alias);
  if (!aliasKey) throw badRequest("Le nom à associer est requis.");
  const select = "id, supplier_id, alias, created_at";
  const inserted = await supabase.from("supplier_aliases")
    .insert({ tenant_id: tenantId, supplier_id: input.supplier_id, alias: input.alias, alias_key: aliasKey })
    .select(select).single();
  let row = inserted.data;
  if (inserted.error) {
    if (inserted.error.code === "42501") throw forbidden(PRODUCT_WRITE_REFUSAL);
    if (inserted.error.code !== "23505") throw mapSupabaseError(inserted.error, "Impossible d’associer ce nom au fournisseur.");
    const existing = await supabase.from("supplier_aliases").select(select)
      .eq("tenant_id", tenantId).eq("alias_key", aliasKey).maybeSingle();
    if (existing.error) throw mapSupabaseError(existing.error, "Impossible d’associer ce nom au fournisseur.");
    if (existing.data?.supplier_id !== input.supplier_id) throw conflict(ALIAS_TAKEN);
    row = existing.data;
  }
  if (!row) throw conflict(ALIAS_TAKEN);
  return { item: { ...row, supplier_name: supplier.data.name } };
}

export async function deleteSupplierAlias(aliasId: string): Promise<{ id: string }> {
  const { supabase, tenantId } = await editorContext();
  const { data, error } = await supabase.from("supplier_aliases").delete()
    .eq("tenant_id", tenantId).eq("id", aliasId).select("id").maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de retirer cette association.");
  // The policy lets an administrator or the author delete: nothing deleted is a refusal, not a success.
  if (!data) throw notFound("Cette association est introuvable, ou seul son auteur ou un administrateur peut la retirer.");
  return { id: data.id };
}

type ReferenceFilter = Pick<PendingReferencesQuery, "supplier_id" | "import_batch_id" | "q">;

/** `%` and `_` typed by the office are characters to find, not wildcards. */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

async function catalogueAccessOf({ supabase, tenantId, tenantRole, userId }: Context) {
  const engineersCanEditShared = tenantRole === "engineer" ? await readEngineersCanEditShared(supabase, tenantId) : false;
  return buildCatalogueAccess({ userId, role: tenantRole, engineersCanEditShared });
}

function pendingReferencesQuery<Columns extends SelectList<"supplier_catalog_items">>({ supabase, tenantId }: Context, filter: ReferenceFilter, columns: Columns) {
  let request = supabase.from("supplier_catalog_items").select(columns, { count: "exact" })
    .eq("tenant_id", tenantId).eq("reference_needs_review", true);
  if (filter.supplier_id) request = request.eq("supplier_id", filter.supplier_id);
  if (filter.import_batch_id) request = request.eq("import_batch_id", filter.import_batch_id);
  if (filter.q) request = request.ilike("supplier_sku", likePattern(filter.q));
  return request;
}

function referenceSelectionSignature(ids: readonly string[]): string {
  return createHash("sha256").update(ids.toSorted().join("\n")).digest("hex");
}

/** The references an import left to check, the latest first: the office reads them together instead of article by article. */
export async function listPendingSupplierReferences(query: PendingReferencesQuery): Promise<PendingSupplierReferencePage> {
  const context = await getAuthenticatedTenantContext();
  const from = (query.page - 1) * query.size;
  const request = pendingReferencesQuery(context, query,
    "id, product_id, supplier_id, supplier_sku, product_url, created_at, import_batch_id, products!inner(reference, designation, created_by), suppliers!inner(name)");
  const [{ data, error, count }, access] = await Promise.all([
    request.order("created_at", { ascending: false }).order("id").range(from, from + query.size - 1),
    catalogueAccessOf(context),
  ]);
  if (error) throw mapSupabaseError(error, "Impossible de lire les références à vérifier.");
  const totalItems = count ?? 0;
  const rows = data ?? [];
  // A single page can supply its own IDs without another query. On larger lists, compare the two reads
  // before offering a confirmation. A failed scan leaves the page readable, but prevents bulk approval.
  const ids = rows.length === totalItems
    ? rows.map((row) => row.id)
    : await pendingReferenceIds(context, query).catch(() => null);
  const idSet = new Set(ids);
  const selection_signature = ids?.length === totalItems && rows.every((row) => idSet.has(row.id))
    ? referenceSelectionSignature(ids)
    : null;
  return {
    selection_signature,
    items: rows.map((row) => ({
      id: row.id,
      product_id: row.product_id,
      product_reference: row.products.reference,
      product_designation: row.products.designation,
      supplier_id: row.supplier_id,
      supplier_name: row.suppliers.name,
      supplier_sku: row.supplier_sku,
      product_url: row.product_url,
      created_at: row.created_at,
      import_batch_id: row.import_batch_id,
      can_review: canEditCatalogueRecord(access, row.products.created_by),
    })),
    pagination: { page: query.page, size: query.size, totalItems, totalPages: Math.ceil(totalItems / query.size) },
  };
}

async function pendingReferenceIds(context: Context, filter: ReferenceFilter): Promise<string[]> {
  // Apply the same joins as the page so relation visibility cannot change what a confirmation covers.
  const { data, error } = await readAllRows(
    () => pendingReferencesQuery(context, filter, "id, products!inner(), suppliers!inner()"),
    { concurrency: 4, pageSize: 1000 },
  );
  if (error) throw mapSupabaseError(error, "Impossible de lire les références à vérifier.");
  return (data ?? []).map((row) => row.id);
}

const reviewAnswerSchema = z.object({ reviewed: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() });

/**
 * Checks references together. What the member may not review (another's article for an engineer without the
 * shared base, an archived article or supplier) is left as it is and counted, never an error.
 */
export async function reviewSupplierReferences(input: ReviewReferencesInput): Promise<ReviewReferencesResult> {
  const context = await editorContext();
  // Accept the old request shape for a clear refusal, including when the count still matches.
  if ("filter" in input && !input.expected_selection) throw conflict(REFERENCE_QUEUE_CHANGED);
  const ids = "ids" in input ? input.ids : await pendingReferenceIds(context, input.filter);
  if ("filter" in input && (input.expected_count !== ids.length || input.expected_selection !== referenceSelectionSignature(ids))) {
    throw conflict(REFERENCE_QUEUE_CHANGED);
  }
  const result = { reviewed: 0, skipped: 0 };
  for (let start = 0; start < ids.length; start += REVIEW_REFERENCES_MAX) {
    const { data, error } = await context.supabase.rpc("review_supplier_references", {
      p_item_ids: ids.slice(start, start + REVIEW_REFERENCES_MAX),
      p_validate: input.action === "validate",
    });
    if (error) {
      const refusal = error.code === "42501" ? forbidden(PRODUCT_WRITE_REFUSAL) : mapSupabaseError(error, "Impossible de vérifier ces références.");
      const verb = input.action === "validate" ? "validées" : "retirées";
      throw bulkRefusal(start, refusal, result, `${result.reviewed.toLocaleString("fr-FR")} références ${verb}. ${result.skipped.toLocaleString("fr-FR")} laissées en attente.`);
    }
    const answer = reviewAnswerSchema.parse(data);
    result.reviewed += answer.reviewed;
    result.skipped += answer.skipped;
  }
  return result;
}

const validateAnswerSchema = z.object({
  validated: z.number().int().nonnegative(), incomplete: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(),
});

function productBulkError(error: SupabaseErrorLike, fallback: string) {
  return catalogueStatusError(error) ?? (error.code === "42501" ? forbidden(PRODUCT_WRITE_REFUSAL) : mapSupabaseError(error, fallback));
}

/**
 * A refusal after a first statement: what was written stays, counted in `details.committed`, and `details.cause`
 * is the code of the refusal that stopped the rest (an undo of the import started meanwhile, a right, a conflict).
 */
function bulkRefusal(start: number, refusal: ApiError, committed: BulkProductsResult | ReviewReferencesResult, summary: string) {
  if (start === 0) return refusal;
  return new ApiError({
    status: refusal.status,
    code: CATALOGUE_BULK_INCOMPLETE,
    message: `${summary} ${refusal.message} Actualisez la liste avant de réessayer.`,
    details: { committed, cause: refusal.code },
  });
}

async function draftIdsOfBatch({ supabase, tenantId }: Context, batchId: string): Promise<string[]> {
  const { data, error } = await readAllRows(() => supabase.from("products").select("id", { count: "exact" })
    .eq("tenant_id", tenantId).eq("import_batch_id", batchId).eq("catalogue_status", "draft"), { concurrency: 4 });
  if (error) throw mapSupabaseError(error, "Impossible de lire les brouillons de cet import.");
  return (data ?? []).map((row) => row.id);
}

/**
 * An undo removes the drafts of an import that nobody touched: validated meanwhile, it would keep them. The
 * database therefore refuses to validate a draft between the start and the end of the undo of its import, whatever
 * the path (trigger refuse_validation_during_catalogue_import_undo, CATALOGUE_IMPORT_UNDO_IN_PROGRESS, mapped by
 * catalogueStatusError); what an undone import kept is validated like any draft.
 *
 * This read only answers early, before the drafts of the import are listed: the statements themselves hold the
 * import's row, so an undo starting after this read refuses the next statement, and a statement already running
 * when it starts is kept by the undo.
 */
async function refuseImportBeingUndone({ supabase, tenantId }: Context, batchId: string) {
  const { data, error } = await supabase.from("catalogue_import_batches").select("id, undo_started_at, undone_at")
    .eq("tenant_id", tenantId).eq("id", batchId).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire cet import.");
  if (data?.undo_started_at && !data.undone_at) {
    throw conflict(CATALOGUE_IMPORT_UNDO_IN_PROGRESS_MESSAGE, undefined, CATALOGUE_IMPORT_UNDO_IN_PROGRESS);
  }
}

/**
 * Articles one statement edits. The database accepts 5 000, but each article passes its row policy and its
 * triggers: measured locally, 5 000 take 1,2 to 2,4 s, too close to the API roles' 8 s once the planning factor
 * of the statement budget is applied. 1 000 stay far from it.
 */
const PRODUCTS_PER_STATEMENT = 1000;

/** Validates the complete drafts together (an administrator's act), or gives one supply type to several articles. */
export async function bulkUpdateProducts(input: BulkProductsInput): Promise<BulkProductsResult> {
  const context = await editorContext();
  if (input.action === "assign-supply-type") {
    let updated = 0;
    for (let start = 0; start < input.ids.length; start += PRODUCTS_PER_STATEMENT) {
      const { data, error } = await context.supabase.rpc("assign_products_supply_type", {
        p_product_ids: input.ids.slice(start, start + PRODUCTS_PER_STATEMENT), p_supply_type_id: input.supply_type_id,
      });
      if (error) {
        throw bulkRefusal(start, productBulkError(error, "Impossible de donner cette famille aux articles."),
          { action: "assign-supply-type", updated }, `Famille appliquée à ${updated.toLocaleString("fr-FR")} articles.`);
      }
      updated += data ?? 0;
    }
    return { action: "assign-supply-type", updated };
  }

  if (context.tenantRole !== "admin") throw forbidden("La validation d’un article en brouillon est réservée aux administrateurs.");
  const batchId = "ids" in input ? null : input.import_batch_id;
  if (batchId) await refuseImportBeingUndone(context, batchId);
  const ids = "ids" in input ? input.ids : await draftIdsOfBatch(context, input.import_batch_id);
  const result = { action: "validate" as const, validated: 0, incomplete: 0, skipped: 0 };
  for (let start = 0; start < ids.length; start += PRODUCTS_PER_STATEMENT) {
    // An undo started after a first statement refuses the next one in the database (CATALOGUE_IMPORT_UNDO_IN_PROGRESS).
    const { data, error } = await context.supabase.rpc("validate_draft_products", {
      p_product_ids: ids.slice(start, start + PRODUCTS_PER_STATEMENT),
    });
    if (error) {
      // A draft of an import being undone refuses the whole statement: the refusal names that import.
      const refusal = (await importUndoRefusal(context, error)) ?? productBulkError(error, "Impossible de valider ces articles.");
      throw bulkRefusal(start, refusal, result, bulkValidationSummary(result));
    }
    const answer = validateAnswerSchema.parse(data);
    result.validated += answer.validated;
    result.incomplete += answer.incomplete;
    result.skipped += answer.skipped;
  }
  return result;
}

const batchCount = z.tuple([z.object({ count: z.number().int().nonnegative() })]);
const batchCounts = z.object({ total: batchCount, open: batchCount });

export async function listCatalogueImportBatches(position?: CatalogueImportBatchPosition): Promise<CatalogueImportBatchPage> {
  const { supabase, tenantId, tenantRole, userId } = await getAuthenticatedTenantContext();
  const query = supabase.from("catalogue_import_batches")
    .select("id, kind, source_name, created_at, created_by, undo_started_at, undone_at, template_counts, products!products_import_batch_fkey()")
    .eq("tenant_id", tenantId)
    // An empty article import is visible once its undo has started. The FK includes the tenant.
    .or("kind.neq.workbook_articles,undo_started_at.not.is.null,undone_at.not.is.null,products.not.is.null")
    // A template import is listed once recorded: one started and never finished did nothing.
    .or("kind.neq.product_price_template,template_counts.not.is.null")
    .or("kind.neq.mergeone_workbook,template_counts.not.is.null")
    .limit(1, { referencedTable: "products" })
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(CATALOGUE_IMPORT_BATCH_PAGE_SIZE + 1);
  if (position) {
    const [createdAt, id] = position;
    query.or(`created_at.lt.${createdAt},and(created_at.eq.${createdAt},id.lt.${id})`);
  }
  const batches = await query;
  if (batches.error) throw mapSupabaseError(batches.error, "Impossible de lire les imports du catalogue.");

  const rows = batches.data ?? [];
  const page = rows.slice(0, CATALOGUE_IMPORT_BATCH_PAGE_SIZE);
  const articles = page.filter(({ kind }) => kind === "workbook_articles").map(({ id }) => id);
  const references = page.filter(({ kind }) => kind === "workbook_supplier_references").map(({ id }) => id);
  // One snapshot of the remaining lines per kind, for the visible batches
  // only. Both composite foreign keys include the tenant. A recorded
  // template or MergeOne workbook already has counts and needs no query.
  const groups = await Promise.all([
    articles.length ? supabase.from("catalogue_import_batches")
      .select("id, total:products!products_import_batch_fkey(count), open:products!products_import_batch_fkey(count)")
      .eq("tenant_id", tenantId).in("id", articles).eq("open.catalogue_status", "draft") : null,
    references.length ? supabase.from("catalogue_import_batches")
      .select("id, total:supplier_catalog_items!supplier_catalog_items_import_batch_fkey(count), open:supplier_catalog_items!supplier_catalog_items_import_batch_fkey(count)")
      .eq("tenant_id", tenantId).in("id", references).eq("open.reference_needs_review", true) : null,
  ]);
  const live = new Map<string, { total: number; open: number }>();
  for (const group of groups) {
    if (!group) continue;
    if (group.error) throw mapSupabaseError(group.error, "Impossible de lire les imports du catalogue.");
    for (const row of group.data) {
      const parsed = batchCounts.safeParse(row);
      if (!parsed.success) throw new Error("Comptage des imports incomplet.");
      const total = parsed.data.total[0].count;
      const open = parsed.data.open[0].count;
      if (open > total || live.has(row.id)) throw new Error("Comptage des imports incohérent.");
      live.set(row.id, { total, open });
    }
  }
  const items = page.map((batch) => {
    const kind = batch.kind;
    const canUndo = !batch.undone_at && canAddToCatalogue(tenantRole) && (tenantRole === "admin" || batch.created_by === userId);
    if (kind === "mergeone_workbook") {
      // Undone as a whole, like a template import.
      const mergeone = mergeOneImportCountsSchema.parse(batch.template_counts);
      return {
        id: batch.id, kind, source_name: batch.source_name, created_at: batch.created_at,
        undo_started_at: batch.undo_started_at, undone_at: batch.undone_at,
        total: mergeone.created_products + mergeone.updated_products, open: 0, can_undo: canUndo, template: null, mergeone,
      };
    }
    if (kind === "product_price_template") {
      // What the import did, as recorded: an undo removes it as a whole, so nothing is « kept » or left open.
      const template = templateImportCountsSchema.parse(batch.template_counts);
      return {
        id: batch.id, kind, source_name: batch.source_name, created_at: batch.created_at,
        undo_started_at: batch.undo_started_at, undone_at: batch.undone_at,
        total: template.created_products + template.updated_products, open: 0, can_undo: canUndo, template,
      };
    }
    const counts = live.get(batch.id);
    if (!counts) throw new Error("Import manquant pendant le comptage.");
    const { total, open } = counts;
    return {
      id: batch.id, kind, source_name: batch.source_name, created_at: batch.created_at,
      undo_started_at: batch.undo_started_at, undone_at: batch.undone_at, total, open, can_undo: canUndo, template: null,
    };
  });
  const last = items.at(-1);
  return { items, next_cursor: last && rows.length > CATALOGUE_IMPORT_BATCH_PAGE_SIZE ? `${last.created_at},${last.id}` : null };
}

/**
 * The member's latest import of the products and prices template, in the active company, that is still in place:
 * what the products page's banner names, with the articles of that import without a reference price (« compléter les
 * M sans prix »: the list the « Sans prix de référence » filter shows on that import).
 */
export async function latestTemplateImport(): Promise<LatestTemplateImport> {
  const { supabase, tenantId, tenantRole, userId } = await getAuthenticatedTenantContext();
  const latest = await supabase.from("catalogue_import_batches")
    .select("id, source_name, created_at, template_counts")
    .eq("tenant_id", tenantId).eq("kind", "product_price_template").eq("created_by", userId)
    .is("undone_at", null).not("template_counts", "is", null)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
  if (latest.error) throw mapSupabaseError(latest.error, "Impossible de lire le dernier import.");
  if (!latest.data) return { item: null };
  const template = templateImportCountsSchema.parse(latest.data.template_counts);
  const page = await supabase.rpc("catalogue_products_page", {
    p_import_batch_id: latest.data.id, p_reference_price_states: ["missing"], p_page: 1, p_size: 1,
  });
  if (page.error) throw mapSupabaseError(page.error, "Impossible de compter les articles sans prix de cet import.");
  const [first] = (page.data ?? []) as Array<{ total_count?: number | string | null }>;
  return {
    item: {
      id: latest.data.id, source_name: latest.data.source_name, created_at: latest.data.created_at,
      imported: template.created_products + template.updated_products,
      without_price: Number(first?.total_count ?? 0),
      can_undo: canAddToCatalogue(tenantRole),
      template,
    },
  };
}

const undoAnswerSchema = z.object({
  deleted: z.number().int().nonnegative(), kept: z.number().int().nonnegative(), done: z.boolean(),
});

/** Rows one call of the database function examines, and calls one request makes: 20 000 rows, well within its time. */
const UNDO_PAGE = 500;
const UNDO_MAX_CALLS = 40;

/**
 * Undoes an import: removes the drafts and the pending references it created that nobody touched since. What
 * was validated, checked or is used elsewhere is kept and counted.
 */
export async function undoCatalogueImportBatch(batchId: string): Promise<UndoImportResult> {
  const context = await editorContext();
  const { supabase, tenantId } = context;
  const kind = await supabase.from("catalogue_import_batches").select("kind")
    .eq("tenant_id", tenantId).eq("id", batchId).maybeSingle();
  if (kind.error) throw mapSupabaseError(kind.error, "Impossible d’annuler cet import.");
  if (kind.data?.kind === "product_price_template") return undoTemplateImport(context, batchId);
  if (kind.data?.kind === "mergeone_workbook") return undoMergeOneImport(context, batchId);
  const result = { deleted: 0, kept: 0 };
  for (let call = 0; call < UNDO_MAX_CALLS; call += 1) {
    const { data, error } = await supabase.rpc("undo_catalogue_import_batch", { p_batch_id: batchId, p_limit: UNDO_PAGE });
    if (error?.code === "P0002") throw notFound("Cet import est introuvable.");
    if (error?.code === "42501") throw forbidden("Seul un administrateur ou l’auteur de l’import peut l’annuler.");
    if (error) throw mapSupabaseError(error, "Impossible d’annuler cet import.");
    const answer = undoAnswerSchema.parse(data);
    result.deleted += answer.deleted;
    result.kept += answer.kept;
    if (answer.done) return result;
  }
  throw conflict(`L’annulation est en cours : ${result.deleted.toLocaleString("fr-FR")} éléments retirés. Relancez-la pour la terminer.`);
}

const templateUndoAnswerSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("done"),
    deleted_products: z.number().int().nonnegative(),
    restored_products: z.number().int().nonnegative(),
    deleted_prices: z.number().int().nonnegative(),
  }),
  z.object({
    status: z.literal("blocked"),
    blocked_count: z.number().int().nonnegative(),
    blockers: z.array(z.object({
      product_id: z.uuid(),
      reference: z.string().nullable(),
      designation: z.string(),
      reasons: z.array(z.string()),
    })),
  }),
]);

/** Why an article keeps a template import from being undone, as the database names it. */
const TEMPLATE_UNDO_REASONS: Readonly<Record<string, string>> = {
  forbidden: "vous ne pouvez pas le modifier",
  modified: "modifié depuis l’import",
  used: "utilisé depuis l’import",
  supplier_data_added: "un fournisseur ou un tarif lui a été ajouté depuis",
  packagings: "ses conditionnements de vente sont exprimés dans l’unité actuelle",
  price_modified: "un tarif importé a été modifié depuis",
  price_used: "un tarif importé est utilisé",
};
const TEMPLATE_UNDO_NAMED = 5;

/**
 * Undoes an import of the products and prices template as a whole, in one call: the articles, supplier references
 * and tariffs it created are removed, the articles it updated get their previous values back. When that would
 * destroy work done since, nothing changes and the refusal names the articles concerned.
 */
async function undoTemplateImport({ supabase }: Context, batchId: string): Promise<UndoImportResult> {
  const { data, error } = await supabase.rpc("undo_product_price_template_batch", { p_batch_id: batchId });
  if (error?.code === "P0002") throw notFound("Cet import est introuvable.");
  if (error?.code === "42501") throw forbidden("Seul un administrateur ou l’auteur de l’import peut l’annuler.");
  if (error?.message === "TEMPLATE_IMPORT_BUSY") {
    throw conflict("Un import de produits et tarifs est en cours pour cette entreprise. Annulez celui-ci après sa fin.");
  }
  if (error) throw mapSupabaseError(error, "Impossible d’annuler cet import.");
  const answer = templateUndoAnswerSchema.parse(data);
  if (answer.status === "done") {
    return { deleted: answer.deleted_products, kept: 0, restored: answer.restored_products, deleted_prices: answer.deleted_prices };
  }
  if (answer.blocked_count === 0) {
    throw conflict(
      "Cet import n’a pas été annulé : un de ses articles ou tarifs est encore lié à un document. Rien n’a été modifié.",
      { blockers: [] }, TEMPLATE_IMPORT_UNDO_BLOCKED,
    );
  }
  const count = answer.blocked_count;
  const named = answer.blockers.slice(0, TEMPLATE_UNDO_NAMED).map((blocker) => {
    const reasons = blocker.reasons.map((reason) => TEMPLATE_UNDO_REASONS[reason] ?? reason).join(", ");
    return `${blocker.reference ?? blocker.designation} : ${reasons}`;
  });
  const others = count - named.length;
  throw conflict(
    `Cet import n’a pas été annulé : ${count.toLocaleString("fr-FR")} ${count === 1 ? "article a changé" : "articles ont changé"} depuis, `
      + "et l’annulation déferait ce travail. "
      + named.join(" ; ")
      + (others > 0 ? ` ; et ${others.toLocaleString("fr-FR")} ${others === 1 ? "autre" : "autres"}` : "")
      + ". Rien n’a été modifié.",
    { blockers: answer.blockers },
    TEMPLATE_IMPORT_UNDO_BLOCKED,
  );
}

const mergeOneUndoAnswerSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("done"),
    deleted_products: z.number().int().nonnegative(),
    restored_products: z.number().int().nonnegative(),
    deleted_prices: z.number().int().nonnegative(),
    restored_prices: z.number().int().nonnegative(),
    deleted_kits: z.number().int().nonnegative(),
    restored_kits: z.number().int().nonnegative(),
  }),
  z.object({
    status: z.literal("blocked"),
    blocked_count: z.number().int().nonnegative(),
    blockers: z.array(z.object({
      kind: z.enum(["article", "tariff", "kit"]),
      id: z.uuid(),
      label: z.string().nullable(),
      reasons: z.array(z.string()),
    })),
  }),
]);

const MERGEONE_UNDO_KINDS: Readonly<Record<"article" | "tariff" | "kit", string>> = {
  article: "article",
  tariff: "tarif",
  kit: "ouvrage",
};

/** Why a row keeps a MergeOne workbook import from being undone, as the database names it. */
const MERGEONE_UNDO_REASONS: Readonly<Record<string, string>> = {
  ...TEMPLATE_UNDO_REASONS,
  modified: "modifié depuis l’import",
  used: "utilisé depuis l’import",
  reference_price: "son prix de référence a été validé depuis",
};

/**
 * Undoes an import of the MergeOne workbook as a whole: the articles, tariffs and ouvrages it created are removed, the
 * ones it changed get back the values it overwrote. When that would destroy work done since, nothing changes and the
 * refusal names the rows concerned.
 */
async function undoMergeOneImport({ supabase }: Context, batchId: string): Promise<UndoImportResult> {
  const { data, error } = await supabase.rpc("undo_mergeone_workbook_batch", { p_batch_id: batchId });
  if (error?.code === "P0002") throw notFound("Cet import est introuvable.");
  if (error?.code === "42501") throw forbidden("Seul un administrateur ou l’auteur de l’import peut l’annuler.");
  if (error?.message === "TEMPLATE_IMPORT_BUSY") {
    throw conflict("Un import est en cours pour cette entreprise. Annulez celui-ci après sa fin.");
  }
  if (error) throw mapSupabaseError(error, "Impossible d’annuler cet import.");
  const answer = mergeOneUndoAnswerSchema.parse(data);
  if (answer.status === "done") {
    return {
      deleted: answer.deleted_products, kept: 0, restored: answer.restored_products, deleted_prices: answer.deleted_prices,
      restored_prices: answer.restored_prices, deleted_kits: answer.deleted_kits, restored_kits: answer.restored_kits,
    };
  }
  if (answer.blocked_count === 0) {
    throw conflict(
      "Cet import n’a pas été annulé : une de ses lignes est encore liée à un document. Rien n’a été modifié.",
      { blockers: [] }, TEMPLATE_IMPORT_UNDO_BLOCKED,
    );
  }
  const count = answer.blocked_count;
  const named = answer.blockers.slice(0, TEMPLATE_UNDO_NAMED).map((blocker) => {
    const reasons = blocker.reasons.map((reason) => MERGEONE_UNDO_REASONS[reason] ?? reason).join(", ");
    return `${MERGEONE_UNDO_KINDS[blocker.kind]} ${blocker.label ?? ""} : ${reasons}`;
  });
  const others = count - named.length;
  throw conflict(
    `Cet import n’a pas été annulé : ${count.toLocaleString("fr-FR")} ${count === 1 ? "ligne a changé" : "lignes ont changé"} depuis, `
      + "et l’annulation déferait ce travail. "
      + named.join(" ; ")
      + (others > 0 ? ` ; et ${others.toLocaleString("fr-FR")} ${others === 1 ? "autre" : "autres"}` : "")
      + ". Rien n’a été modifié.",
    { blockers: answer.blockers },
    TEMPLATE_IMPORT_UNDO_BLOCKED,
  );
}
