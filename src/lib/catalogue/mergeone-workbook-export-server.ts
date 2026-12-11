import "server-only";
import { assemblyLibrarySearchFilter } from "@/lib/estimates/assembly-library-search";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import {
  HIDDEN_ARTICLE_LABOR_ROLE,
  KIT_LINE_TYPES,
  MERGEONE_WORKBOOK_MAX_ROWS,
  type KitLineCostType,
  type MergeOneListKey,
} from "@/lib/catalogue/mergeone-workbook-format";
import {
  MERGEONE_FIXED_LISTS,
  mergeOneWorkbookFileName,
  writeMergeOneWorkbook,
  type MergeOneExportRow,
  type MergeOneWorkbookContent,
} from "@/lib/catalogue/mergeone-workbook-write";
import type { MergeOneExportRequest } from "@/lib/catalogue/mergeone-workbook-contract";
import type { CataloguePageQueryInput, PricesPageQueryInput } from "@/lib/catalogue/schemas";
import { SUPPLIER_OFFER_VALIDITY_LABELS, isSupplierOfferValidityState } from "@/lib/catalogue/supplier-offer-validity";
import type { ArticleLayingValues } from "@/lib/estimates/assembly-article-link";
import { ApiError, mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { pluralCount } from "@/lib/text/plural";
import { MEASUREMENT_UNITS } from "@/lib/units/normalize";

/**
 * What the « Exporter vers Excel » and « Télécharger le modèle vide » entries of the Produits, Prix fournisseurs and
 * Ouvrages pages download. An export is the page's list as currently filtered: the same list functions as the page
 * (catalogue_products_page, supplier_prices_page, the ouvrage search), read 100 rows at a time, then completed by
 * reads of the active company only. Any member who can read the page can export it, as the page itself.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RuntimeSupabase = SupabaseClient<any>;
type Context = { supabase: RuntimeSupabase; tenantId: string; userId: string };

const PAGE_SIZE = 100;
const MAX_PAGES = MERGEONE_WORKBOOK_MAX_ROWS / PAGE_SIZE;

export const MERGEONE_EXPORT_TOO_LARGE = "MERGEONE_EXPORT_TOO_LARGE";

function tooLarge(): ApiError {
  return new ApiError({
    status: 413,
    code: MERGEONE_EXPORT_TOO_LARGE,
    message: `L’export est limité à ${MERGEONE_WORKBOOK_MAX_ROWS.toLocaleString("fr-FR")} lignes. Affinez les filtres de la liste avant d’exporter.`,
  });
}

async function context(): Promise<Context> {
  const { supabase, tenantId, userId } = await getAuthenticatedTenantContext();
  return { supabase: supabase as unknown as RuntimeSupabase, tenantId, userId };
}

/** The values « Listes » offers: the company's families and active suppliers, the member's active labour roles. */
export async function loadMergeOneLists({ supabase, tenantId, userId }: Context): Promise<MergeOneWorkbookContent["lists"]> {
  const [families, suppliers, roles] = await Promise.all([
    readAllRows(() => supabase.from("supply_types").select("id, name", { count: "exact" }).eq("tenant_id", tenantId)),
    readAllRows(() => supabase.from("suppliers").select("id, name", { count: "exact" })
      .eq("tenant_id", tenantId).eq("is_active", true)),
    readAllRows(() => supabase.from("labor_roles").select("id, name", { count: "exact" })
      .eq("tenant_id", tenantId).eq("user_id", userId).eq("is_active", true)),
  ]);
  for (const result of [families, suppliers, roles]) {
    if (result.error) throw mapSupabaseError(result.error, "Impossible de lire les listes du classeur.");
  }
  const names = (rows: unknown[] | null) => [...new Set(((rows ?? []) as Array<{ name: string | null }>)
    .map((row) => row.name?.trim() ?? "").filter(Boolean))].sort((left, right) => left.localeCompare(right, "fr"));
  const lists: Record<MergeOneListKey, readonly string[]> = {
    units: MEASUREMENT_UNITS.filter((unit) => unit.active).toSorted((left, right) => left.sortOrder - right.sortOrder)
      .map((unit) => unit.symbol),
    families: names(families.data),
    suppliers: names(suppliers.data),
    laborRoles: names(roles.data),
    lineTypes: MERGEONE_FIXED_LISTS.lineTypes,
    yesNo: MERGEONE_FIXED_LISTS.yesNo,
  };
  return lists;
}

/** Ids of a page function, in its order, every page; refused beyond the import's limit. */
async function pagedIds(fetchPage: (page: number) => PromiseLike<{ data: unknown; error: PostgrestError | null }>) {
  const rows: Array<Record<string, unknown>> = [];
  for (let page = 1; page <= MAX_PAGES + 1; page += 1) {
    const { data, error } = await fetchPage(page);
    if (error) throw mapSupabaseError(error, "Impossible de lire la liste à exporter.");
    const pageRows = (Array.isArray(data) ? data : []) as Array<Record<string, unknown>>;
    if (page > MAX_PAGES && pageRows.length > 0) throw tooLarge();
    rows.push(...pageRows);
    if (pageRows.length < PAGE_SIZE) break;
  }
  return rows;
}

type ProductRow = ArticleLayingValues & {
  id: string; reference: string | null; designation: string; supply_type_id: string | null; product_type: string | null;
  material: string | null; grade: string | null; dimensions: string | null; standard: string | null; unit: string;
  unit_price_cents: number; reference_price_validation_id: string | null; is_active: boolean;
};

export const PRODUCT_EXPORT_COLUMNS =
  "id, reference, designation, supply_type_id, product_type, material, grade, dimensions, standard, unit, unit_price_cents, reference_price_validation_id, is_active, labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo";

/** An article as « Articles » writes it. A reference price never validated (0 €, no validation) is written empty. */
export function articleExportRow(product: ProductRow, familyName: string | null, roleName: string | null): MergeOneExportRow {
  const hasReferencePrice = product.unit_price_cents > 0 || product.reference_price_validation_id !== null;
  return {
    id: product.id,
    reference: product.reference,
    designation: product.designation,
    family: familyName,
    product_type: product.product_type,
    material: product.material,
    grade: product.grade,
    dimensions: product.dimensions,
    standard: product.standard,
    unit: product.unit,
    reference_price: hasReferencePrice ? product.unit_price_cents : null,
    labor_hours_per_unit: product.labor_hours_per_unit,
    labor_role: product.labor_role_id ? roleName ?? HIDDEN_ARTICLE_LABOR_ROLE : null,
    default_k_fo: product.default_k_fo,
    default_k_mo: product.default_k_mo,
    archived: !product.is_active,
  };
}

async function exportArticles(ctx: Context, query: CataloguePageQueryInput) {
  const { supabase, tenantId } = ctx;
  const ordered = await pagedIds((page) => supabase.rpc("catalogue_products_page", {
    p_q: query.q || null,
    p_materials: query.material,
    p_units: query.unit,
    p_price_statuses: query.price_status,
    p_reference_price_states: query.reference_price,
    p_statuses: query.status,
    p_sort: query.sort,
    p_dir: query.dir,
    p_page: page,
    p_size: PAGE_SIZE,
    p_catalogue_statuses: query.catalogue_status,
    p_supply_type_ids: query.supply_type,
    p_import_batch_id: query.import_batch,
  }));
  const ids = ordered.map((row) => String(row.id));
  const [products, families] = await Promise.all([
    readAllRowsInChunks(ids, (chunk) => supabase.from("products").select(PRODUCT_EXPORT_COLUMNS, { count: "exact" })
      .eq("tenant_id", tenantId).in("id", chunk)),
    readAllRows(() => supabase.from("supply_types").select("id, name", { count: "exact" }).eq("tenant_id", tenantId)),
  ]);
  if (products.error) throw mapSupabaseError(products.error, "Impossible de lire les articles à exporter.");
  if (families.error) throw mapSupabaseError(families.error, "Impossible de lire les familles.");
  const familyName = new Map(((families.data ?? []) as Array<{ id: string; name: string }>).map((row) => [row.id, row.name]));
  const productRows = (products.data ?? []) as ProductRow[];
  const roleIds = [...new Set(productRows.flatMap((product) => product.labor_role_id ? [product.labor_role_id] : []))];
  const roles = await readAllRowsInChunks(roleIds, (chunk) => supabase.from("labor_roles").select("id, name", { count: "exact" })
    .eq("tenant_id", tenantId).in("id", chunk));
  if (roles.error) throw mapSupabaseError(roles.error, "Impossible de lire les rôles de main-d’œuvre des articles.");
  const roleNames = new Map(((roles.data ?? []) as Array<{ id: string; name: string }>).map((role) => [role.id, role.name]));
  const byId = new Map(productRows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const product = byId.get(id);
    if (!product) return [];
    return [articleExportRow(product,
      product.supply_type_id ? familyName.get(product.supply_type_id) ?? null : null,
      product.labor_role_id ? roleNames.get(product.labor_role_id) ?? null : null)];
  });
}

type TariffPageRow = {
  id: string; supplier_name: string | null; product_reference: string | null; product_name: string | null;
  supplier_reference: string | null; unit_price_cents: number; unit: string; currency: string; min_quantity: number | string;
  valid_from: string; valid_to: string; notes: string | null; validity_state: string | null; is_active: boolean;
};

export function tariffExportRow(row: TariffPageRow): MergeOneExportRow {
  return {
    id: row.id,
    supplier: row.supplier_name,
    product_reference: row.product_reference,
    product_designation: row.product_name,
    supplier_sku: row.supplier_reference,
    unit_price: row.unit_price_cents,
    unit: row.unit,
    currency: row.currency,
    min_quantity: Number(row.min_quantity),
    valid_from: row.valid_from,
    valid_to: row.valid_to,
    notes: row.notes,
    state: isSupplierOfferValidityState(row.validity_state) ? SUPPLIER_OFFER_VALIDITY_LABELS[row.validity_state] : null,
    archived: !row.is_active,
  };
}

async function exportTariffs({ supabase }: Context, query: PricesPageQueryInput) {
  const rows = await pagedIds((page) => supabase.rpc("supplier_prices_page", {
    p_q: query.q || null,
    p_freshness: query.freshness,
    p_product_id: query.product_id,
    p_supplier_id: query.supplier_id,
    p_sort: query.sort,
    p_dir: query.dir,
    p_page: page,
    p_size: PAGE_SIZE,
    p_states: query.state,
    p_missing_supplier_reference: query.missing_supplier_reference,
    p_units: query.unit,
  }));
  return (rows as unknown as TariffPageRow[]).map(tariffExportRow);
}

export type KitRow = {
  id: string; name: string; reference_code: string | null; unit: string | null; description: string | null; ds_cents: number;
};
export type KitItemRow = {
  assembly_id: string; position: number; cost_type: string; product_id: string | null; title: string; default_quantity: number | null;
  unit: string | null; k_fo: number; h_mo: number; labor_role_id: string | null; unit_cost_ht_cents: number;
};

export const KIT_ITEM_COLUMNS =
  "id, assembly_id, position, cost_type, product_id, title, default_quantity, unit, k_fo, k_mo, h_mo, labor_role_id, supply_type_id, unit_cost_ht_cents, loss_coeff_bp, yield_value, yield_unit, source_metadata";

export function kitExportRow(kit: KitRow): MergeOneExportRow {
  return {
    id: kit.id, code: kit.reference_code, name: kit.name, unit: kit.unit, description: kit.description,
    dry_cost: kit.ds_cents, archived: false,
  };
}

/** A kit line as « Lignes de kit » writes it: a linked line names its article and leaves its cost to the article. */
export function kitLineExportRow(
  kit: KitRow,
  item: KitItemRow,
  articleReference: string | null,
  roleName: string | null,
): MergeOneExportRow {
  return {
    kit_id: kit.id,
    kit_code: kit.reference_code,
    position: item.position,
    line_type: KIT_LINE_TYPES[item.cost_type as KitLineCostType] ?? item.cost_type,
    product_reference: item.product_id ? articleReference : null,
    title: item.title,
    quantity: item.default_quantity === null ? null : Number(item.default_quantity),
    unit: item.unit,
    k_fo: Number(item.k_fo),
    h_mo: Number(item.h_mo),
    labor_role: roleName,
    unit_cost: item.product_id ? null : item.unit_cost_ht_cents,
    remove: false,
  };
}

async function exportKits({ supabase, tenantId }: Context, search: string) {
  const kits = await readAllRows(() => {
    let request = supabase.from("estimate_assemblies")
      .select("id, name, reference_code, unit, description, ds_cents, updated_at", { count: "exact" })
      .eq("tenant_id", tenantId);
    // The ouvrage list's own search (listEstimateAssemblies), so that the export is the list the page shows.
    const searchFilter = assemblyLibrarySearchFilter(search);
    if (searchFilter) request = request.or(searchFilter);
    return request.order("updated_at", { ascending: false }).order("id");
  }, { limit: MERGEONE_WORKBOOK_MAX_ROWS + 1 });
  if (kits.error) throw mapSupabaseError(kits.error, "Impossible de lire les ouvrages à exporter.");
  const kitRows = (kits.data ?? []) as KitRow[];
  if (kitRows.length > MERGEONE_WORKBOOK_MAX_ROWS) throw tooLarge();

  const items = await readAllRowsInChunks(kitRows.map((kit) => kit.id), (chunk) => supabase.from("estimate_assembly_items")
    .select(KIT_ITEM_COLUMNS, { count: "exact" }).eq("tenant_id", tenantId).in("assembly_id", chunk));
  if (items.error) throw mapSupabaseError(items.error, "Impossible de lire les lignes des ouvrages.");
  const itemRows = (items.data ?? []) as KitItemRow[];
  if (itemRows.length > MERGEONE_WORKBOOK_MAX_ROWS) throw tooLarge();

  const productIds = itemRows.flatMap((item) => item.product_id ? [item.product_id] : []);
  const roleIds = itemRows.flatMap((item) => item.labor_role_id ? [item.labor_role_id] : []);
  const [products, roles] = await Promise.all([
    readAllRowsInChunks(productIds, (chunk) => supabase.from("products").select("id, reference", { count: "exact" })
      .eq("tenant_id", tenantId).in("id", chunk)),
    // Row policies show a member their own roles: another member's role is written empty and kept on import.
    readAllRowsInChunks(roleIds, (chunk) => supabase.from("labor_roles").select("id, name", { count: "exact" })
      .eq("tenant_id", tenantId).in("id", chunk)),
  ]);
  if (products.error) throw mapSupabaseError(products.error, "Impossible de lire les articles des ouvrages.");
  if (roles.error) throw mapSupabaseError(roles.error, "Impossible de lire les rôles de main-d’œuvre.");
  const reference = new Map(((products.data ?? []) as Array<{ id: string; reference: string | null }>).map((row) => [row.id, row.reference]));
  const roleName = new Map(((roles.data ?? []) as Array<{ id: string; name: string }>).map((row) => [row.id, row.name]));

  const linesByKit = new Map<string, KitItemRow[]>();
  for (const item of itemRows) {
    const kitLines = linesByKit.get(item.assembly_id);
    if (kitLines) kitLines.push(item);
    else linesByKit.set(item.assembly_id, [item]);
  }
  const lines = kitRows.flatMap((kit) => (linesByKit.get(kit.id) ?? [])
    .toSorted((left, right) => left.position - right.position)
    .map((item) => kitLineExportRow(kit, item,
      item.product_id ? reference.get(item.product_id) ?? null : null,
      item.labor_role_id ? roleName.get(item.labor_role_id) ?? null : null)));
  return { kits: kitRows.map(kitExportRow), lines };
}

async function exportScope(ctx: Context, request: MergeOneExportRequest): Promise<Pick<MergeOneWorkbookContent, "rows" | "scope">> {
  if (request.scope === "articles") {
    const articles = await exportArticles(ctx, request.query);
    return { rows: { articles }, scope: `Articles de la page Produits, liste filtrée : ${pluralCount(articles.length, "ligne", "lignes")}.` };
  }
  if (request.scope === "tariffs") {
    const tariffs = await exportTariffs(ctx, request.query);
    return { rows: { tariffs }, scope: `Tarifs de la page Prix fournisseurs, liste filtrée : ${pluralCount(tariffs.length, "ligne", "lignes")}.` };
  }
  if (request.scope === "kits") {
    const { kits, lines } = await exportKits(ctx, request.search.trim());
    return {
      rows: { kits, kitLines: lines },
      scope: `Kits de la page Ouvrages${request.search.trim() ? ", liste filtrée" : ""} : ${pluralCount(kits.length, "kit", "kits")}, ${pluralCount(lines.length, "ligne", "lignes")}.`,
    };
  }
  return { rows: {}, scope: null };
}

export async function buildMergeOneWorkbookFile(request: MergeOneExportRequest, now = new Date()) {
  const ctx = await context();
  const [lists, { rows, scope }] = await Promise.all([loadMergeOneLists(ctx), exportScope(ctx, request)]);
  const content: MergeOneWorkbookContent = { lists, rows, scope, generatedAt: now };
  const fileScope = request.scope === "template" ? "modele" : request.scope === "tariffs" ? "tarifs" : request.scope;
  return { bytes: await writeMergeOneWorkbook(content), fileName: mergeOneWorkbookFileName(fileScope, now) };
}
