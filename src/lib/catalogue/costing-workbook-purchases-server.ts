import "server-only";

import { createHash } from "node:crypto";

import { getAuthenticatedTenantContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";
import { workbookReferenceKey, workbookSupplierNameKey } from "@/lib/catalogue/costing-workbook";
import {
  readWorkbookPurchasePrices,
  WORKBOOK_PURCHASE_SLOT_LABELS,
  workbookNonSupplierLabel,
  type WorkbookPurchasePrice,
  type WorkbookPurchaseReading,
} from "@/lib/catalogue/costing-workbook-purchases";
import type {
  CostingWorkbookPurchaseReason,
  CostingWorkbookPurchasesInput,
  CostingWorkbookPurchasesReport,
} from "@/lib/catalogue/costing-workbook-purchases-contract";
import { rankSupplierCandidates } from "@/lib/catalogue/costing-workbook-review";
import { WORKBOOK_NAMED_PRODUCTS, workbookCodesOfProduct } from "@/lib/catalogue/costing-workbook-server";
import { maxPriceValidTo } from "@/lib/catalogue/price-validity";
import { PRODUCT_WRITE_REFUSAL } from "@/lib/catalogue/product-writes";
import { supplierPickerLabels } from "@/lib/catalogue/supplier-labels";
import { conflict, forbidden, mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { Json } from "@/types/database";

/**
 * The dated supplier prices of the costing workbook against the active company's catalogue (preview), then written
 * (confirmation) through apply_product_price_template, the transaction the products and prices template writes with:
 * the supplier's reference of the article (supplier_catalog_items) and one price per supplier, date and quantity 1
 * (supplier_pricebook, valid_from = the workbook's date). Every read and the write are scoped to the active company.
 *
 * An article is the one whose workbook code is the row's « ID (nous) » (its reference, or the code it was imported
 * under). A row without one is matched by its supplier and that supplier's reference when the catalogue already
 * holds it for a single article. A supplier is found by its name or by a name the office associated with it; a label
 * that names no supplier is listed apart. Nothing is dropped: each price is proposed, counted as already there or as
 * a duplicate, or listed with the reason it is not imported.
 */

const CATALOGUE_CHANGED = "Le catalogue a changé depuis l’aperçu. Actualisez l’aperçu avant de confirmer.";

type Report = CostingWorkbookPurchasesReport;
type Proposed = Report["proposed"][number];
type NotImported = Report["not_imported"][number];

type Product = { id: string; reference: string; designation: string; unit: string };
type Supplier = { id: string; name: string; is_active: boolean };
type CatalogueItem = {
  id: string;
  product_id: string;
  supplier_id: string;
  supplier_sku: string | null;
  product_url: string | null;
  reference_needs_review: boolean;
  is_active: boolean;
};

/** One supplier price as apply_product_price_template and bulk_create_supplier_prices read it. */
type PriceRow = {
  product_id: string;
  product_reference: string;
  supplier_id: string;
  supplier_name: string;
  supplier_sku: string | null;
  product_url: string | null;
  unit: string;
  min_quantity: number;
  unit_price_cents: number;
  currency: "EUR";
  valid_from: string;
  valid_to: string;
  is_active: true;
  notes: string;
};

const MAX_CANDIDATES = 20;
const skuKey = (sku: string) => sku.trim().toLocaleLowerCase("fr-FR");
const pairKey = (productId: string, supplierId: string) => `${productId}/${supplierId}`;

function groupBy<T>(entries: readonly T[], keyOf: (entry: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const entry of entries) {
    const key = keyOf(entry);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return groups;
}

async function planPurchases(context: AuthenticatedTenantContext, reading: WorkbookPurchaseReading, sourceName: string | null) {
  const { supabase, tenantId } = context;
  const [products, suppliers, aliases] = await Promise.all([
    readAllRows(() => supabase.from("products")
      .select("id, reference, workbook_source_reference, designation, unit, is_active", { count: "exact" })
      .eq("tenant_id", tenantId).or(WORKBOOK_NAMED_PRODUCTS), { concurrency: 4 }),
    readAllRows(() => supabase.from("suppliers").select("id, name, city, email, siret, created_at, is_active", { count: "exact" })
      .eq("tenant_id", tenantId)),
    readAllRows(() => supabase.from("supplier_aliases").select("id, supplier_id, alias_key", { count: "exact" }).eq("tenant_id", tenantId)),
  ]);
  if (products.error) throw mapSupabaseError(products.error, "Impossible de lire les articles du catalogue.");
  if (suppliers.error) throw mapSupabaseError(suppliers.error, "Impossible de lire les fournisseurs.");
  if (aliases.error) throw mapSupabaseError(aliases.error, "Impossible de lire les noms associés aux fournisseurs.");

  // The write ties a price to the article's reference: an article known only by the code it was imported under
  // has none, and is not offered.
  const activeProducts = (products.data ?? []).filter((product) => product.is_active && product.reference);
  const productsByCode = new Map([...groupBy(
    activeProducts.flatMap((product) => workbookCodesOfProduct(product, "costing").map((code) => ({ code, product }))),
    ({ code }) => code,
  )].map(([code, entries]) => [code, entries.map(({ product }) => product as Product)]));
  const productById = new Map(activeProducts.map((product) => [product.id, product as Product]));
  const supplierById = new Map((suppliers.data ?? []).map((supplier) => [supplier.id, supplier as Supplier]));
  const activeSuppliers = (suppliers.data ?? []).filter((supplier) => supplier.is_active);
  const suppliersByName = groupBy(activeSuppliers, (supplier) => workbookSupplierNameKey(supplier.name));
  const supplierLabels = supplierPickerLabels(activeSuppliers);
  const directory = activeSuppliers.map(({ id, name }) => ({ id, name, label: supplierLabels.get(id) ?? name }));
  const aliasByName = new Map((aliases.data ?? []).map((alias) => [alias.alias_key, alias.supplier_id]));

  const notImported: NotImported[] = [];
  const refuse = (price: WorkbookPurchasePrice, reason: CostingWorkbookPurchaseReason, value: string | null = null) => notImported.push({
    sheet: price.sheet, row: price.row, slot: price.slot, reason,
    article_reference: price.article_reference, supplier_label: price.supplier_label, supplier_sku: price.supplier_sku, value,
  });
  for (const skip of reading.skipped) {
    notImported.push({ ...skip, supplier_sku: null });
  }

  // The supplier first: a row without « ID (nous) » is looked up by that supplier's reference.
  const toResolve = new Map<string, { label: string; prices: number; reason: "supplier_not_found" | "ambiguous_supplier"; candidates: Report["suppliers_to_resolve"][number]["candidates"] }>();
  const notSuppliers = new Map<string, { label: string; prices: number }>();
  const withSupplier: Array<{ price: WorkbookPurchasePrice; supplier: Supplier }> = [];
  for (const price of reading.prices) {
    const key = workbookSupplierNameKey(price.supplier_label);
    if (workbookNonSupplierLabel(price.supplier_label)) {
      refuse(price, "not_a_supplier");
      const entry = notSuppliers.get(key) ?? { label: price.supplier_label, prices: 0 };
      entry.prices += 1;
      notSuppliers.set(key, entry);
      continue;
    }
    const aliasTarget = aliasByName.has(key) ? supplierById.get(aliasByName.get(key)!) : undefined;
    // Never a homonym while the office associated the name with a supplier, even an archived one.
    const matches = aliasByName.has(key) ? (aliasTarget?.is_active ? [aliasTarget] : []) : suppliersByName.get(key) ?? [];
    if (matches.length !== 1) {
      const reason = matches.length > 1 ? "ambiguous_supplier" : "supplier_not_found";
      refuse(price, reason);
      const entry = toResolve.get(key) ?? {
        label: price.supplier_label, prices: 0, reason,
        candidates: matches.length > 1
          ? matches.slice(0, MAX_CANDIDATES).map(({ id, name }) => ({ id, label: supplierLabels.get(id) ?? name }))
          : rankSupplierCandidates(price.supplier_label, directory).map(({ id, label }) => ({ id, label })),
      };
      entry.prices += 1;
      toResolve.set(key, entry);
      continue;
    }
    withSupplier.push({ price, supplier: matches[0] as Supplier });
  }

  // The references the catalogue holds at the suppliers of rows without « ID (nous) ».
  const lookupSuppliers = [...new Set(withSupplier.filter(({ price }) => !price.article_reference && price.supplier_sku)
    .map(({ supplier }) => supplier.id))];
  const bySku = await readAllRowsInChunks(lookupSuppliers, (chunk) => supabase.from("supplier_catalog_items")
    .select("id, product_id, supplier_id, supplier_sku", { count: "exact" })
    .eq("tenant_id", tenantId).in("supplier_id", chunk).not("supplier_sku", "is", null));
  if (bySku.error) throw mapSupabaseError(bySku.error, "Impossible de lire les références fournisseur du catalogue.");
  const productsBySku = groupBy(
    (bySku.data ?? []).filter((item) => item.supplier_sku && productById.has(item.product_id)),
    (item) => `${item.supplier_id}/${skuKey(item.supplier_sku!)}`,
  );

  const matched: Array<{ price: WorkbookPurchasePrice; supplier: Supplier; product: Product; matchedBy: Proposed["matched_by"] }> = [];
  for (const { price, supplier } of withSupplier) {
    if (price.article_reference) {
      const candidates = productsByCode.get(workbookReferenceKey(price.article_reference, "costing")) ?? [];
      if (candidates.length === 1) matched.push({ price, supplier, product: candidates[0], matchedBy: "workbook_code" });
      else refuse(price, candidates.length > 1 ? "ambiguous_article" : "article_not_found");
      continue;
    }
    if (!price.supplier_sku) {
      refuse(price, "article_unidentified");
      continue;
    }
    const items = productsBySku.get(`${supplier.id}/${skuKey(price.supplier_sku)}`) ?? [];
    const productIds = [...new Set(items.map((item) => item.product_id))];
    if (productIds.length === 1) matched.push({ price, supplier, product: productById.get(productIds[0])!, matchedBy: "supplier_reference" });
    else refuse(price, productIds.length > 1 ? "supplier_reference_ambiguous" : "supplier_reference_unknown");
  }

  const productIds = [...new Set(matched.map(({ product }) => product.id))];
  const items = await readAllRowsInChunks(productIds, (chunk) => supabase.from("supplier_catalog_items")
    .select("id, product_id, supplier_id, supplier_sku, product_url, reference_needs_review, is_active", { count: "exact" })
    .eq("tenant_id", tenantId).in("product_id", chunk));
  if (items.error) throw mapSupabaseError(items.error, "Impossible de lire les références fournisseur du catalogue.");
  const itemByPair = new Map(((items.data ?? []) as CatalogueItem[]).map((item) => [pairKey(item.product_id, item.supplier_id), item]));
  const stored = await readAllRowsInChunks([...itemByPair.values()].map((item) => item.id), (chunk) => supabase.from("supplier_pricebook")
    .select("id, supplier_catalog_item_id, currency, valid_from, min_quantity", { count: "exact" })
    .eq("tenant_id", tenantId).in("supplier_catalog_item_id", chunk));
  if (stored.error) throw mapSupabaseError(stored.error, "Impossible de lire les tarifs fournisseur du catalogue.");
  // The pricebook keeps one price per item, currency, date and minimum quantity: the import writes quantity 1 in euros.
  const storedPrices = new Set((stored.data ?? [])
    .filter((price) => price.currency === "EUR" && Number(price.min_quantity) === 1)
    .map((price) => `${price.supplier_catalog_item_id}/${price.valid_from}`));

  const rows: PriceRow[] = [];
  const proposed: Proposed[] = [];
  const inFile = new Set<string>();
  // The supplier's reference and page of each article: one each, the catalogue's first, then the workbook's first.
  const pairSku = new Map<string, string | null>();
  const pairUrl = new Map<string, string | null>();
  let alreadyRegistered = 0;
  let duplicates = 0;
  for (const { price, supplier, product, matchedBy } of matched) {
    const pair = pairKey(product.id, supplier.id);
    const item = itemByPair.get(pair);
    if (item?.reference_needs_review) {
      refuse(price, "reference_pending_review");
      continue;
    }
    if (item && !item.is_active) {
      refuse(price, "withdrawn_reference", item.supplier_sku);
      continue;
    }
    if (item && storedPrices.has(`${item.id}/${price.valid_from}`)) {
      alreadyRegistered += 1;
      continue;
    }
    const fileKey = `${pair}/${price.valid_from}`;
    if (inFile.has(fileKey)) {
      duplicates += 1;
      continue;
    }
    inFile.add(fileKey);

    const notes = [
      sourceName ? `Classeur « ${sourceName} »` : "Classeur de chiffrage",
      `${price.sheet} ligne ${price.row}, ${WORKBOOK_PURCHASE_SLOT_LABELS[price.slot]}`,
      price.document,
      price.packaging,
    ];
    if (!pairSku.has(pair)) pairSku.set(pair, item?.supplier_sku ?? price.supplier_sku);
    const knownSku = pairSku.get(pair) ?? null;
    let sku = price.supplier_sku;
    if (sku && knownSku === null) pairSku.set(pair, sku);
    else if (sku && knownSku && skuKey(sku) !== skuKey(knownSku)) {
      // A price of the same article under another code at this supplier: the price is kept, its code noted.
      notes.push(`réf. fournisseur sur cette ligne : ${sku}`);
      sku = null;
    }
    if (!pairUrl.has(pair)) pairUrl.set(pair, item?.product_url ?? price.product_url);
    const knownUrl = pairUrl.get(pair) ?? null;
    let url = price.product_url;
    if (url && knownUrl === null) pairUrl.set(pair, url);
    else if (url && url !== knownUrl) url = null;
    if (price.rounded_from !== null) notes.push(`prix du classeur ${String(price.rounded_from).replace(".", ",")} €, arrondi au centime`);

    const unit = price.unit_code ?? price.unit_label ?? product.unit;
    rows.push({
      product_id: product.id, product_reference: product.reference, supplier_id: supplier.id, supplier_name: supplier.name,
      supplier_sku: sku, product_url: url, unit, min_quantity: 1, unit_price_cents: price.unit_price_cents, currency: "EUR",
      valid_from: price.valid_from, valid_to: maxPriceValidTo(price.valid_from), is_active: true,
      notes: notes.filter(Boolean).join(" · ").slice(0, 2000),
    });
    proposed.push({
      sheet: price.sheet, row: price.row, slot: price.slot, product_id: product.id, article_reference: product.reference,
      designation: product.designation, matched_by: matchedBy, supplier_id: supplier.id, supplier_name: supplier.name,
      supplier_sku: sku, unit_price_cents: price.unit_price_cents, rounded_from: price.rounded_from, unit,
      article_unit: unit === product.unit ? null : product.unit, valid_from: price.valid_from, document: price.document,
    });
  }

  const sheetOrder = (entry: { sheet: string; row: number }) => (entry.sheet === "Achats" ? 0 : 1) * 1e7 + entry.row;
  notImported.sort((left, right) => sheetOrder(left) - sheetOrder(right));
  return {
    rows, proposed, notImported, alreadyRegistered, duplicates,
    suppliersToResolve: [...toResolve.values()].sort((left, right) => right.prices - left.prices || left.label.localeCompare(right.label, "fr")),
    notSuppliers: [...notSuppliers.values()].sort((left, right) => right.prices - left.prices),
  };
}

export async function importCostingWorkbookPurchases(input: CostingWorkbookPurchasesInput): Promise<Report> {
  const context = await getAuthenticatedTenantContext();
  if (!canAddToCatalogue(context.tenantRole)) throw forbidden(PRODUCT_WRITE_REFUSAL);

  const reading = readWorkbookPurchasePrices({
    purchases: input.purchases, supplierPrices: input.supplier_prices, date1904: input.date1904,
  });
  const plan = await planPurchases(context, reading, input.source_name?.trim() || null);
  const previewToken = createHash("sha256")
    .update(JSON.stringify([context.tenantId, context.userId, plan.rows])).digest("hex");

  let imported = 0;
  if (input.confirm) {
    if (input.preview_token !== previewToken) throw conflict(CATALOGUE_CHANGED);
    if (plan.rows.length > 0) {
      const { data, error } = await context.supabase.rpc("apply_product_price_template", {
        product_rows: [],
        price_rows: plan.rows as unknown as Json,
        target_tenant_id: context.tenantId,
        expected_created_prices: plan.rows.length,
        expected_retained_prices: [],
      });
      if (error?.code === "42501") throw forbidden(PRODUCT_WRITE_REFUSAL);
      if (error?.message === "TEMPLATE_IMPORT_BUSY") {
        throw conflict("Aucun prix n’a été enregistré : un autre import est en cours pour cette entreprise. Actualisez l’aperçu après sa fin.");
      }
      if (error?.message === "TEMPLATE_REFERENCE_LOST" || error?.code === "23505" || error?.code === "40P01"
        || error?.code === "23514" || error?.message === "SUPPLIER_CATALOG_REFERENCE_CONFLICT"
        || error?.message === "SUPPLIER_CATALOG_URL_CONFLICT" || error?.message === "REFERENCE_PRICE_VALIDATION_REQUIRED") {
        throw conflict(CATALOGUE_CHANGED);
      }
      if (error) throw mapSupabaseError(error, "Impossible d’enregistrer les prix du classeur.");
      const created = (data as { created_prices?: unknown } | null)?.created_prices;
      imported = typeof created === "number" ? created : plan.rows.length;
    }
  }

  return {
    confirmed: input.confirm,
    preview_token: input.confirm ? null : previewToken,
    to_import: plan.rows.length,
    imported,
    already_registered: plan.alreadyRegistered,
    duplicates: plan.duplicates,
    missing_headers: reading.missing_headers,
    proposed: plan.proposed,
    not_imported: plan.notImported,
    suppliers_to_resolve: plan.suppliersToResolve,
    not_suppliers: plan.notSuppliers,
  };
}
