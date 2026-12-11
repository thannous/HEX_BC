import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canAddToCatalogue, canEditCatalogueRecord, buildCatalogueAccess } from "@/lib/catalogue/access";
import { readEngineersCanEditShared } from "@/lib/catalogue/access-server";
import { CatalogueApiError, asCatalogueError } from "@/lib/catalogue/server";
import { isProductUnitHeldByPackagings, PRODUCT_UNIT_HAS_PACKAGINGS } from "@/lib/catalogue/packagings";
import {
  MERGEONE_DATA_SHEETS,
  MERGEONE_SHEETS,
  hasLegacyArticleHeaders,
  headersOf,
  type MergeOneDataSheetKey,
} from "@/lib/catalogue/mergeone-workbook-format";
import { describeHeaderMismatch } from "@/lib/catalogue/mergeone-workbook-read";
import {
  catalogueSheetsLookups,
  planCatalogueSheets,
  type CataloguePlan,
  type PlanPrice,
  type PlanSnapshot,
} from "@/lib/catalogue/mergeone-workbook-plan";
import {
  planKitSheets,
  kitSheetsLookups,
  type KitPlan,
  type KitPlanSnapshot,
} from "@/lib/catalogue/mergeone-workbook-plan-kits";
import { workbookKey } from "@/lib/catalogue/mergeone-workbook-format";
import {
  mergeOneImportResultSchema,
  mergeOneWorkbookImportSchema,
  type MergeOneImportPreview,
  type MergeOneImportResult,
  type MergeOneWorkbookImportInput,
} from "@/lib/catalogue/mergeone-workbook-contract";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { readArticleLayingValues } from "@/lib/estimates/assembly-article-link";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RuntimeSupabase = SupabaseClient<any>;

/**
 * Re-import of a MergeOne workbook (POST /api/catalogue/mergeone-workbook/preview and /import). The browser reads the
 * file (mergeone-workbook-read.ts) and sends each data sheet's headers and cells; the server checks the headers again,
 * reads the rows of the active company the file names, plans the lines (mergeone-workbook-plan*.ts) and, on import,
 * writes the plan as one batch of the import history (public.import_mergeone_workbook_batch), all or nothing.
 */


function refuse(status: 400 | 403 | 409, code: string, message: string, details?: unknown): never {
  throw new CatalogueApiError({ status, code, message, details });
}

function checkFile(input: MergeOneWorkbookImportInput) {
  if (!/^4(\.\d+)?$/.test(input.version)) {
    refuse(400, "MERGEONE_WORKBOOK_VERSION_UNSUPPORTED",
      `Ce classeur est en version ${input.version || "inconnue"} : seule la version 4 se réimporte. Téléchargez un modèle vide à jour.`);
  }
  for (const key of MERGEONE_DATA_SHEETS) {
    const sheet = input.sheets[key];
    if (!sheet) continue;
    if (key === "articles" && hasLegacyArticleHeaders(sheet.headers)) continue;
    const mismatch = describeHeaderMismatch(MERGEONE_SHEETS[key], sheet.headers, headersOf(key));
    if (mismatch) refuse(400, "MERGEONE_WORKBOOK_INVALID_HEADERS", mismatch);
  }
}

async function readContext() {
  try {
    const context = await asCatalogueError(() => getAuthenticatedTenantContext());
    return { ...context, supabase: context.supabase as unknown as RuntimeSupabase };
  } catch (error) {
    if (error instanceof CatalogueApiError && error.status === 401) {
      refuse(403, "UNAUTHORIZED", "Authentification requise.");
    }
    throw error;
  }
}

function readFailed(error: PostgrestError, message: string): never {
  throw new CatalogueApiError({ status: 500, code: "MERGEONE_WORKBOOK_READ_FAILED", message, details: error });
}

type ProductRow = {
  id: string; reference: string | null; designation: string; supply_type_id: string | null; product_type: string | null;
  material: string | null; grade: string | null; dimensions: string | null; standard: string | null; unit: string;
  unit_price_cents: number; reference_price_validation_id: string | null; is_active: boolean; updated_at: string;
  created_by: string | null;
};
const PRODUCT_COLUMNS = "id, reference, designation, supply_type_id, product_type, material, grade, dimensions, standard, " +
  "unit, unit_price_cents, reference_price_validation_id, is_active, updated_at, created_by, " +
  "labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo";

type PriceRow = Omit<PlanPrice, "can_edit">;
const PRICE_COLUMNS = "id, product_id, supplier_id, supplier_sku, unit_price_cents, unit, currency, min_quantity, " +
  "valid_from, valid_to, notes, is_active, updated_at, zero_price_kind, estimate_units_per_purchase_unit";

const sheetRows = (input: MergeOneWorkbookImportInput, key: MergeOneDataSheetKey) => input.sheets[key]?.rows;

// Row policies show a member their own labour roles (a director every member's): the export names those only, and
// a line takes one of the member's own.
const readLaborRoles = (supabase: RuntimeSupabase, tenantId: string) => readAllRows(() => supabase.from("labor_roles")
  .select("id, name, is_active, user_id", { count: "exact" }).eq("tenant_id", tenantId));
type LaborRolesRead = ReturnType<typeof readLaborRoles>;

/** The rows of the active company the file names (by ID or natural key), each read filtered on that company. */
async function loadSnapshot(input: MergeOneWorkbookImportInput) {
  const context = await readContext();
  const { supabase, tenantId, tenantRole, userId } = context;
  if (!canAddToCatalogue(tenantRole)) {
    refuse(403, "CATALOGUE_IMPORT_EDITORS_ONLY", "Seuls les administrateurs et les ingénieurs importent un classeur dans le catalogue.");
  }
  const catalogueInput = { articles: sheetRows(input, "articles"), tariffs: sheetRows(input, "tariffs") };
  const kitInput = { kits: sheetRows(input, "kits"), kitLines: sheetRows(input, "kitLines") };
  const lookups = catalogueSheetsLookups(catalogueInput);
  const kitLookups = kitSheetsLookups(kitInput);
  const references = [...new Set([...lookups.references, ...kitLookups.productReferences])];
  const articleRoles = (catalogueInput.articles?.length ?? 0) > 0 && !hasLegacyArticleHeaders(input.sheets.articles?.headers ?? []);
  const rolesRead = articleRoles || kitLookups.hasRows
    ? readLaborRoles(supabase, tenantId)
    : Promise.resolve<Awaited<LaborRolesRead>>({ data: [], error: null });
  const kitsRead = loadKitSnapshot(supabase, tenantId, userId, tenantRole, kitLookups, rolesRead);
  // The catalogue's refusals come first: a kit read that fails meanwhile is answered only once they pass.
  kitsRead.catch(() => undefined);

  const [families, suppliers, byId, byReference, engineersCanEditShared, roles] = await Promise.all([
    readAllRows(() => supabase.from("supply_types").select("id, name", { count: "exact" }).eq("tenant_id", tenantId)),
    readAllRows(() => supabase.from("suppliers").select("id, name, is_active", { count: "exact" }).eq("tenant_id", tenantId)),
    readAllRowsInChunks(lookups.productIds, (ids) => supabase.from("products").select(PRODUCT_COLUMNS, { count: "exact" })
      .eq("tenant_id", tenantId).in("id", ids)),
    readAllRowsInChunks(references, (keys) => supabase.from("products").select(PRODUCT_COLUMNS, { count: "exact" })
      .eq("tenant_id", tenantId).in("reference_normalized", keys)),
    tenantRole === "engineer" ? readEngineersCanEditShared(supabase as never, tenantId) : Promise.resolve(false),
    articleRoles ? rolesRead : { data: [], error: null },
  ]);
  if (families.error) readFailed(families.error as PostgrestError, "Impossible de lire les familles.");
  if (suppliers.error) readFailed(suppliers.error as PostgrestError, "Impossible de lire les fournisseurs.");
  if (byId.error) readFailed(byId.error as PostgrestError, "Impossible de lire les articles du fichier.");
  if (byReference.error) readFailed(byReference.error as PostgrestError, "Impossible de lire les articles du fichier.");
  if (roles.error) readFailed(roles.error as PostgrestError, "Impossible de lire les rôles de main-d’œuvre des articles.");

  const products = new Map<string, ProductRow>();
  for (const product of [...(byId.data ?? []), ...(byReference.data ?? [])] as unknown as ProductRow[]) products.set(product.id, product);
  const productIds = [...products.keys()];

  const readSupplierItems = (ids: readonly string[]) => readAllRowsInChunks(ids, (chunk) => supabase
    .from("supplier_catalog_items")
    .select("id, product_id, supplier_id, supplier_sku, reference_needs_review", { count: "exact" })
    .eq("tenant_id", tenantId).in("product_id", chunk));
  const [packagings, pricesById, pricesByProduct, items] = await Promise.all([
    readAllRowsInChunks(productIds, (ids) => supabase.from("product_packagings").select("id, product_id", { count: "exact" })
      .eq("tenant_id", tenantId).in("product_id", ids)),
    readAllRowsInChunks(lookups.priceIds, (ids) => supabase.from("supplier_pricebook").select(PRICE_COLUMNS, { count: "exact" })
      .eq("tenant_id", tenantId).in("id", ids)),
    readAllRowsInChunks(productIds, (ids) => supabase.from("supplier_pricebook").select(PRICE_COLUMNS, { count: "exact" })
      .eq("tenant_id", tenantId).in("product_id", ids)),
    readSupplierItems(productIds),
  ]);
  if (packagings.error) readFailed(packagings.error as PostgrestError, "Impossible de lire les conditionnements des articles.");
  if (pricesById.error) readFailed(pricesById.error as PostgrestError, "Impossible de lire les tarifs du fichier.");
  if (pricesByProduct.error) readFailed(pricesByProduct.error as PostgrestError, "Impossible de lire les tarifs du fichier.");
  if (items.error) readFailed(items.error as PostgrestError, "Impossible de lire les références fournisseurs.");
  // A tariff named by its ID may belong to an article the file names without a reference: its supplier reference
  // (the SKU the export falls back to) is read too, or the unchanged row would be refused.
  const known = new Set(productIds);
  const tariffProductIds = [...new Set(((pricesById.data ?? []) as unknown as PriceRow[])
    .map((price) => price.product_id).filter((id) => !known.has(id)))];
  const tariffItems = await readSupplierItems(tariffProductIds);
  if (tariffItems.error) readFailed(tariffItems.error as PostgrestError, "Impossible de lire les références fournisseurs.");
  const supplierItemRows = [...(items.data ?? []), ...(tariffItems.data ?? [])];

  const access = buildCatalogueAccess({ userId, role: tenantRole, engineersCanEditShared });
  const withPackagings = new Set(((packagings.data ?? []) as Array<{ product_id: string }>).map((row) => row.product_id));
  const prices = new Map<string, PriceRow>();
  for (const price of [...(pricesById.data ?? []), ...(pricesByProduct.data ?? [])] as unknown as PriceRow[]) prices.set(price.id, price);
  const byIdOrder = <T extends { id: string }>(rows: Iterable<T>) => [...rows].sort((a, b) => a.id.localeCompare(b.id));

  const catalogue: PlanSnapshot = {
    today: new Date().toISOString().slice(0, 10),
    families: byIdOrder((families.data ?? []) as Array<{ id: string; name: string }>),
    suppliers: byIdOrder((suppliers.data ?? []) as Array<{ id: string; name: string; is_active: boolean }>),
    laborRoles: byIdOrder((roles.data ?? []) as Array<{ id: string; name: string; is_active: boolean; user_id: string }>)
      .map(({ id, name, is_active, user_id }) => ({ id, name, is_active, own: user_id === userId })),
    products: byIdOrder(products.values()).map((product) => ({
      id: product.id, reference: product.reference, designation: product.designation, supply_type_id: product.supply_type_id,
      product_type: product.product_type, material: product.material, grade: product.grade, dimensions: product.dimensions,
      standard: product.standard, unit: product.unit, unit_price_cents: product.unit_price_cents,
      reference_price_validated: product.reference_price_validation_id !== null, has_packagings: withPackagings.has(product.id),
      is_active: product.is_active, updated_at: product.updated_at, can_edit: canEditCatalogueRecord(access, product.created_by),
      ...readArticleLayingValues(product),
    })),
    // Any admin or engineer updates a tariff (policy « Tenant editors can update supplier pricebook »).
    prices: byIdOrder(prices.values()).map((price) => ({ ...price, min_quantity: Number(price.min_quantity), can_edit: true })),
    supplierItems: byIdOrder(supplierItemRows as Array<{ id: string; product_id: string; supplier_id: string;
      supplier_sku: string | null; reference_needs_review: boolean }>)
      .map(({ product_id, supplier_id, supplier_sku, reference_needs_review }) => ({ product_id, supplier_id, supplier_sku, reference_needs_review })),
    canAdd: true,
  };
  const kits = await kitsRead;
  return { context, catalogue, kits };
}

async function loadKitSnapshot(
  supabase: RuntimeSupabase,
  tenantId: string,
  userId: string,
  tenantRole: string,
  lookups: ReturnType<typeof kitSheetsLookups>,
  rolesRead: LaborRolesRead,
): Promise<KitPlanSnapshot> {
  // The ouvrage write gate (canWriteEstimateWorkflows): admin or engineer.
  const canWrite = tenantRole === "admin" || tenantRole === "engineer";
  if (!lookups.hasRows) return { kits: [], items: [], members: [], laborRoles: [], userId, canWrite, productsById: new Map() };
  const [library, roles] = await Promise.all([
    // Every ouvrage header of the company (a code or a name of the file matches without regard to case, and a new
    // name must be free): the library is small. Lines are read for the ouvrages the file names only.
    readAllRows(() => supabase.from("estimate_assemblies")
      .select("id, name, reference_code, unit, description, updated_at", { count: "exact" }).eq("tenant_id", tenantId)),
    rolesRead,
  ]);
  if (library.error) readFailed(library.error as PostgrestError, "Impossible de lire les ouvrages du fichier.");
  if (roles.error) readFailed(roles.error as PostgrestError, "Impossible de lire vos rôles de main-d’œuvre.");
  type KitRow = KitPlanSnapshot["kits"][number];
  const allKits = (library.data ?? []) as unknown as KitRow[];
  const ids = new Set(lookups.kitIds);
  const codes = new Set(lookups.kitCodes.map(workbookKey));
  const kits = new Map(allKits
    .filter((kit) => ids.has(kit.id) || (kit.reference_code !== null && codes.has(workbookKey(kit.reference_code))))
    .map((kit) => [kit.id, kit]));
  const kitIds = [...kits.keys()];
  const [items, members] = await Promise.all([
    readAllRowsInChunks(kitIds, (ids) => supabase.from("estimate_assembly_items")
      .select("id, assembly_id, position, cost_type, product_id, title, default_quantity, unit, k_fo, k_mo, h_mo, labor_role_id, " +
        "supply_type_id, unit_cost_ht_cents, loss_coeff_bp, yield_value, yield_unit, source_metadata", { count: "exact" })
      .eq("tenant_id", tenantId).in("assembly_id", ids)),
    readAllRowsInChunks(kitIds, (ids) => supabase.from("estimate_assembly_members")
      .select("id, parent_assembly_id, child_assembly_id, quantity, position", { count: "exact" })
      .eq("tenant_id", tenantId).in("parent_assembly_id", ids)),
  ]);
  if (items.error) readFailed(items.error as PostgrestError, "Impossible de lire les lignes des ouvrages du fichier.");
  if (members.error) readFailed(members.error as PostgrestError, "Impossible de lire les sous-ouvrages du fichier.");
  const byIdOrder = <T extends { id: string }>(rows: Iterable<T>) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
  const linkedIds = [...new Set(((items.data ?? []) as unknown as Array<{ product_id: string | null }>).flatMap((item) => item.product_id ? [item.product_id] : []))];
  const linked = await readAllRowsInChunks(linkedIds, (ids) => supabase.from("products")
    .select("id, reference, designation, unit, unit_price_cents", { count: "exact" }).eq("tenant_id", tenantId).in("id", ids));
  if (linked.error) readFailed(linked.error as PostgrestError, "Impossible de lire les articles des ouvrages.");
  return {
    kits: byIdOrder(allKits),
    items: byIdOrder((items.data ?? []) as unknown as KitPlanSnapshot["items"]),
    members: byIdOrder((members.data ?? []) as KitPlanSnapshot["members"]),
    laborRoles: byIdOrder((roles.data ?? []) as KitPlanSnapshot["laborRoles"]),
    userId,
    canWrite,
    productsById: new Map(((linked.data ?? []) as Array<{ id: string; reference: string | null; designation: string; unit: string; unit_price_cents: number }>)
      .map((product) => [product.id, product])),
  };
}

type FullPlan = {
  catalogue: CataloguePlan;
  kits: KitPlan;
  fingerprint: string;
  tenantId: string;
  supabase: RuntimeSupabase;
};

async function planWorkbook(input: MergeOneWorkbookImportInput, newId: () => string): Promise<FullPlan> {
  checkFile(input);
  const { context, catalogue: catalogueSnapshot, kits: kitSnapshot } = await loadSnapshot(input);
  const catalogue = planCatalogueSheets({
    articles: sheetRows(input, "articles"),
    legacyArticles: hasLegacyArticleHeaders(input.sheets.articles?.headers ?? []),
    tariffs: sheetRows(input, "tariffs"),
  }, catalogueSnapshot, newId);
  const kits = planKitSheets(
    { kits: sheetRows(input, "kits"), kitLines: sheetRows(input, "kitLines") }, kitSnapshot, catalogue, catalogueSnapshot, newId);
  const fingerprint = createHash("sha256").update(JSON.stringify([
    context.tenantId,
    MERGEONE_DATA_SHEETS.map((key) => input.sheets[key] ?? null),
    catalogueSnapshot,
    { ...kitSnapshot, productsById: [...kitSnapshot.productsById.values()].sort((a, b) => a.id.localeCompare(b.id)) },
  ])).digest("hex");
  return { catalogue, kits, fingerprint, tenantId: context.tenantId, supabase: context.supabase };
}

function previewOf(plan: FullPlan): MergeOneImportPreview {
  const sheets = [...plan.catalogue.sheets, ...plan.kits.sheets];
  const errorCount = sheets.reduce((total, sheet) => total + sheet.counts.errors, 0);
  const changeCount = sheets.reduce((total, sheet) => total + sheet.counts.created + sheet.counts.updated, 0);
  return { fingerprint: plan.fingerprint, sheets, error_count: errorCount, change_count: changeCount };
}

export async function previewMergeOneWorkbook(rawInput: MergeOneWorkbookImportInput): Promise<MergeOneImportPreview> {
  return previewOf(await planWorkbook(mergeOneWorkbookImportSchema.parse(rawInput), randomUUID));
}


const NOTHING_WRITTEN = "Aucune ligne n’a été enregistrée.";

function catalogueChanged(): never {
  refuse(409, "MERGEONE_WORKBOOK_CHANGED",
    `${NOTHING_WRITTEN} Le catalogue a changé depuis l’aperçu : comparez à nouveau le fichier avant de réessayer.`);
}

export async function importMergeOneWorkbook(rawInput: MergeOneWorkbookImportInput): Promise<MergeOneImportResult> {
  const input = mergeOneWorkbookImportSchema.parse(rawInput);
  const plan = await planWorkbook(input, randomUUID);
  if (input.preview_fingerprint && input.preview_fingerprint !== plan.fingerprint) catalogueChanged();
  const preview = previewOf(plan);
  if (preview.error_count > 0) {
    refuse(409, "MERGEONE_WORKBOOK_ROWS_IN_ERROR",
      `${NOTHING_WRITTEN} ${preview.error_count} ligne${preview.error_count > 1 ? "s sont" : " est"} en erreur : corrigez le fichier puis comparez-le à nouveau.`);
  }
  if (preview.change_count === 0) {
    refuse(409, "MERGEONE_WORKBOOK_NOTHING_TO_IMPORT", "Le fichier ne change rien au catalogue : aucun import n’est enregistré.");
  }

  const payload = {
    products: plan.catalogue.products,
    price_creates: plan.catalogue.price_creates,
    price_updates: plan.catalogue.price_updates,
    kits: plan.kits.kits,
  };
  const { data, error } = await plan.supabase.rpc("import_mergeone_workbook_batch", {
    p_tenant_id: plan.tenantId,
    p_payload: payload,
    p_source_name: input.source_name || null,
  });
  if (error) throw mapImportError(error);
  return mergeOneImportResultSchema.parse(data);
}

function mapImportError(error: PostgrestError): CatalogueApiError {
  const message = error.message ?? "";
  if (message === "MERGEONE_WORKBOOK_LABOR_ROLE_INVALID" || (error.code === "23503" && message.includes("products_labor_role_tenant_fkey"))) {
    return new CatalogueApiError({ status: 409, code: "MERGEONE_WORKBOOK_LABOR_ROLE_INVALID",
      message: `${NOTHING_WRITTEN} Un rôle de main-d’œuvre du fichier est indisponible pour cette entreprise. Comparez à nouveau le fichier.` });
  }
  if (message === "MERGEONE_WORKBOOK_CHANGED" || error.code === "23505" || error.code === "40P01" ||
      message === "SUPPLIER_CATALOG_REFERENCE_CONFLICT" || message === "SUPPLIER_CATALOG_URL_CONFLICT") {
    return new CatalogueApiError({ status: 409, code: "MERGEONE_WORKBOOK_CHANGED",
      message: `${NOTHING_WRITTEN} Le catalogue a changé depuis l’aperçu : comparez à nouveau le fichier avant de réessayer.` });
  }
  if (message === "TEMPLATE_IMPORT_BUSY") {
    return new CatalogueApiError({ status: 409, code: "TEMPLATE_IMPORT_BUSY",
      message: `${NOTHING_WRITTEN} Un autre import est en cours pour cette entreprise. Comparez à nouveau le fichier après sa fin.` });
  }
  if (message === "REFERENCE_PRICE_VALIDATION_REQUIRED") {
    return new CatalogueApiError({ status: 409, code: "REFERENCE_PRICE_VALIDATION_REQUIRED",
      message: `${NOTHING_WRITTEN} Vérifiez le prix de référence et l’unité sur la fiche article avant de relancer l’import.` });
  }
  if (isProductUnitHeldByPackagings(error)) {
    return new CatalogueApiError({ status: 409, code: PRODUCT_UNIT_HAS_PACKAGINGS,
      message: `${NOTHING_WRITTEN} Un article du fichier a des conditionnements de vente : retirez-les avant de changer son unité.` });
  }
  if (error.code === "23514" && message.includes("supplier_catalog_item_pending_reference_check")) {
    return new CatalogueApiError({ status: 409, code: "SUPPLIER_REFERENCE_REVIEW_REQUIRED",
      message: `${NOTHING_WRITTEN} Vérifiez les références fournisseurs sur les fiches article avant de relancer l’import.` });
  }
  if (error.code === "42501" || message.includes("row-level security")) {
    return new CatalogueApiError({ status: 403, code: "FORBIDDEN",
      message: `${NOTHING_WRITTEN} Vous n’avez pas les droits nécessaires pour une ligne du fichier.` });
  }
  if (!/^[0-9A-Z]{5}$/.test(error.code ?? "")) {
    return new CatalogueApiError({ status: 500, code: "MERGEONE_WORKBOOK_OUTCOME_UNKNOWN",
      message: "Le résultat de l’import est indisponible. Comparez à nouveau le fichier au catalogue avant de réessayer." });
  }
  return new CatalogueApiError({ status: 400, code: "MERGEONE_WORKBOOK_IMPORT_FAILED",
    message: `${NOTHING_WRITTEN} L’import du classeur a échoué.`, details: error });
}
