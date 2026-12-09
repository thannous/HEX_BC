import { createHash, randomUUID } from "node:crypto";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { maxPriceValidTo } from "@/lib/catalogue/price-validity";
import {
  normalizedReference,
  type ProductPriceTemplatePreview,
  type TemplateSupplierPricePreview,
} from "@/lib/catalogue/product-price-template-client";

import { PRODUCT_UNIT_HAS_PACKAGINGS, isProductUnitHeldByPackagings } from "@/lib/catalogue/packagings";
import { matchSupplyTypeByName } from "@/lib/catalogue/supply-types";
import { listSupplyTypes } from "@/lib/catalogue/supply-types-server";
import { CatalogueApiError, asCatalogueError } from "@/lib/catalogue/server";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RuntimeSupabase = SupabaseClient<any>;

const MAX_TEMPLATE_ROWS = 5000;
const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date attendue au format AAAA-MM-JJ.");
const nullableTextSchema = (max: number) => z.string().trim().max(max).nullable().transform((value) => value || null);

const productTemplateRowSchema = z.object({
  reference: z.string().trim().min(1).max(255),
  designation: z.string().trim().min(1).max(500),
  family: nullableTextSchema(255),
  product_type: nullableTextSchema(255),
  material: nullableTextSchema(255),
  grade: nullableTextSchema(255),
  dimensions: nullableTextSchema(255),
  standard: nullableTextSchema(255),
  unit: z.string().trim().min(1).max(50).nullable(),
  // Match the PostgreSQL integer range for reference prices.
  unit_price_cents: z.number().int().min(0).max(2_147_483_647).nullable(),
  is_active: z.literal(true),
});

const supplierPriceTemplateRowSchema = z.object({
  product_reference: z.string().trim().min(1).max(255),
  supplier_name: z.string().trim().min(1).max(255),
  supplier_sku: nullableTextSchema(255),
  unit_price_cents: z.number().int().positive(),
  unit: z.string().trim().min(1).max(50),
  currency: z.string().trim().length(3).transform((value) => value.toUpperCase()),
  valid_from: isoDateSchema,
  min_quantity: z.number().positive().max(999999999),
  source_url: z.string().trim().url().max(2000).nullable(),
  comment: nullableTextSchema(2000),
});

export const productPriceTemplateImportSchema = z
  .object({
    products: z.array(productTemplateRowSchema).max(MAX_TEMPLATE_ROWS),
    prices: z.array(supplierPriceTemplateRowSchema).max(MAX_TEMPLATE_ROWS),
    preview_fingerprint: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  })
  .refine((value) => value.products.length + value.prices.length > 0, {
    message: "Le fichier ne contient aucune ligne à importer.",
  });

export type ProductPriceTemplateImportInput = z.infer<typeof productPriceTemplateImportSchema>;

type ExistingProduct = {
  id: string;
  reference: string | null;
  designation: string;
  unit: string;
  updated_at: string;
  supply_type_id: string | null;
  unit_price_cents: number;
  product_type: string | null;
  material: string | null;
  grade: string | null;
  dimensions: string | null;
  standard: string | null;
  is_active: boolean;
};

type ExistingSupplier = {
  id: string;
  name: string;
};

type SupplierCatalogueItem = {
  id: string | null;
  supplier_id: string;
  product_id: string;
  supplier_sku: string | null;
  product_url: string | null;
  reference_needs_review: boolean;
};

type StoredSupplierPrice = {
  id: string;
  supplier_catalog_item_id: string;
  currency: string;
  valid_from: string;
  min_quantity: number;
  unit_price_cents: number;
  unit: string;
};

type SupplierPricePlanInput = {
  product_id: string | null;
  product_reference: string;
  supplier_id: string;
  supplier_sku: string | null;
  product_url: string | null;
  currency: string;
  valid_from: string;
  min_quantity: number;
  unit_price_cents: number;
  unit: string;
};

const pricePlanKey = (price: Pick<SupplierPricePlanInput, "currency" | "valid_from" | "min_quantity">) =>
  JSON.stringify([price.currency, price.valid_from, Number(price.min_quantity)]);
const productSupplierKey = (product: string, supplier: string) => JSON.stringify([product, supplier]);
const priceProductKey = (row: SupplierPricePlanInput) => row.product_id ? `id:${row.product_id}` : `reference:${row.product_reference}`;
const minimumQuantityFormatter = new Intl.NumberFormat("en-US", { useGrouping: false, maximumFractionDigits: 3 });

async function compareSupplierPrices(supabase: RuntimeSupabase, tenantId: string, rows: SupplierPricePlanInput[]) {
  const productIds = rows.flatMap((row) => row.product_id ? [row.product_id] : []);
  const chosenPairs = new Set(rows.map((row) => productSupplierKey(priceProductKey(row), row.supplier_id)));
  const itemsResult = await readAllRowsInChunks(productIds, (ids) => supabase.from("supplier_catalog_items")
    .select("id, product_id, supplier_id, supplier_sku, product_url, reference_needs_review", { count: "exact" })
    .eq("tenant_id", tenantId).in("product_id", ids));
  if (itemsResult.error) throw mapDatabaseError(itemsResult.error, "Impossible de comparer les références fournisseurs.");
  const items = ((itemsResult.data ?? []) as SupplierCatalogueItem[])
    .filter((item) => chosenPairs.has(productSupplierKey(`id:${item.product_id}`, item.supplier_id)));
  const itemByPair = new Map(items.map((item) => [productSupplierKey(`id:${item.product_id}`, item.supplier_id), item]));
  const pricesResult = await readAllRowsInChunks(items.flatMap((item) => item.id ? [item.id] : []), (ids) =>
    supabase.from("supplier_pricebook")
      .select("id, supplier_catalog_item_id, currency, valid_from, min_quantity, unit_price_cents, unit", { count: "exact" })
      .eq("tenant_id", tenantId).in("supplier_catalog_item_id", ids));
  if (pricesResult.error) throw mapDatabaseError(pricesResult.error, "Impossible de comparer les tarifs fournisseurs.");
  const existingPrices = new Map(((pricesResult.data ?? []) as StoredSupplierPrice[]).map((price) => [
    productSupplierKey(price.supplier_catalog_item_id, pricePlanKey(price)), price,
  ]));
  const pricesAddedInFile = new Map<string, SupplierPricePlanInput>();

  return rows.map((row) => {
    const productId = row.product_id ?? row.product_reference;
    const pairKey = productSupplierKey(priceProductKey(row), row.supplier_id);
    const item = itemByPair.get(pairKey);
    const preview = (kind: TemplateSupplierPricePreview["kind"], message: string | null, current?: Pick<StoredSupplierPrice, "unit" | "unit_price_cents">) =>
      ({ kind, message, current_cents: current?.unit_price_cents ?? null, current_unit: current?.unit ?? null });
    const key = pricePlanKey(row);
    const existing = item?.id ? existingPrices.get(productSupplierKey(item.id, key)) : undefined;
    if (existing) {
      return { preview: preview("skip", "Cette date et ce seuil ont déjà un tarif. Le tarif enregistré est conservé.", existing), retained: existing };
    }
    const fileKey = productSupplierKey(pairKey, key);
    const earlier = pricesAddedInFile.get(fileKey);
    if (earlier) {
      return { preview: preview("skip", "Une ligne précédente du fichier porte déjà ce tarif pour la même date et le même seuil.", earlier) };
    }
    if (item?.reference_needs_review) {
      return { preview: preview("blocked", "La référence fournisseur attend une validation sur la fiche article."), pendingReference: true };
    }
    if (item?.supplier_sku && row.supplier_sku && item.supplier_sku.toLowerCase() !== row.supplier_sku.toLowerCase()) {
      return { preview: preview("blocked", `La référence fournisseur est déjà « ${item.supplier_sku} ».`) };
    }
    if (item?.product_url && row.product_url && item.product_url !== row.product_url) {
      return { preview: preview("blocked", "Une autre adresse est déjà renseignée pour cet article fournisseur.") };
    }
    if (row.min_quantity <= 0 || row.unit_price_cents > 2_147_483_647) {
      return { preview: preview("blocked", "Le prix ou la quantité minimale dépasse les valeurs prises en charge.") };
    }
    if (row.product_url && !/^https?:\/\/[^\s]+$/i.test(row.product_url)) {
      return { preview: preview("blocked", "L’adresse du produit doit commencer par http:// ou https://.") };
    }

    itemByPair.set(pairKey, {
      id: item?.id ?? null,
      product_id: productId,
      supplier_id: row.supplier_id,
      supplier_sku: item?.supplier_sku ?? row.supplier_sku,
      product_url: item?.product_url ?? row.product_url,
      reference_needs_review: false,
    });
    pricesAddedInFile.set(fileKey, row);
    return { preview: preview("create", null) };
  });
}

export type ProductPriceTemplateImportResult = {
  created_products: number;
  updated_products: number;
  created_prices: number;
  skipped_prices: number;
};

function normalizedSupplierName(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("fr-FR")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function buildUniqueLookup<T>(
  items: T[],
  valueOf: (item: T) => string | null,
  normalize: (value: string) => string
): { values: Map<string, T>; ambiguous: Set<string> } {
  const values = new Map<string, T>();
  const ambiguous = new Set<string>();

  for (const item of items) {
    const rawValue = valueOf(item);
    if (!rawValue) continue;
    const token = normalize(rawValue);
    if (!token) continue;
    if (values.has(token)) {
      ambiguous.add(token);
      continue;
    }
    values.set(token, item);
  }

  return { values, ambiguous };
}

function mapDatabaseError(error: PostgrestError, fallbackMessage: string) {
  const message = `${error.message ?? ""} ${error.details ?? ""}`.toLocaleLowerCase("fr-FR");
  if (isProductUnitHeldByPackagings(error)) {
    return new CatalogueApiError({
      status: 409,
      code: PRODUCT_UNIT_HAS_PACKAGINGS,
      message:
        "Un article du fichier a des conditionnements de vente : retirez-les avant de changer son unité, leurs quantités sont exprimées dans l’unité actuelle.",
    });
  }
  if (error.code === "42501" || message.includes("row-level security")) {
    return new CatalogueApiError({
      status: 403,
      code: "FORBIDDEN",
      message: "Vous n'avez pas les droits nécessaires pour importer ce fichier.",
    });
  }

  return new CatalogueApiError({
    status: 400,
    code: "TEMPLATE_IMPORT_FAILED",
    message: fallbackMessage,
    details: error,
  });
}

/**
 * The import is for the active company (the one public.current_tenant_id() names, as GET /api/suppliers since #634).
 * Row policies show a member the articles and suppliers of every company they belong to: each read below is filtered
 * on this company, so a homonym elsewhere neither makes a match ambiguous nor becomes the match.
 */
async function getImportContext(): Promise<{ supabase: RuntimeSupabase; tenantId: string }> {
  try {
    const { supabase, tenantId } = await asCatalogueError(() => getAuthenticatedTenantContext());
    return { supabase: supabase as unknown as RuntimeSupabase, tenantId };
  } catch (error) {
    // The importer's own wording, as before #620: the shared context words a missing session in English.
    if (error instanceof CatalogueApiError && error.status === 401) {
      throw new CatalogueApiError({ status: 401, code: "UNAUTHORIZED", message: "Authentification requise." });
    }
    throw error;
  }
}

/**
 * The unit of an article that has sale packagings does not change (foreign key ON UPDATE RESTRICT). Checked before
 * any write, so the file is refused as a whole, naming up to five of those articles; a packaging added after this
 * check is still refused by the database, and mapDatabaseError words that refusal.
 */
async function refuseUnitChangesOfArticlesWithPackagings(
  supabase: RuntimeSupabase,
  products: ReadonlyArray<{ reference: string; unit: string | null }>,
  existingByReference: ReadonlyMap<string, ExistingProduct>,
) {
  const changing = new Map<string, ExistingProduct>();
  for (const product of products) {
    const existing = existingByReference.get(normalizedReference(product.reference));
    if (existing && product.unit !== null && existing.unit !== product.unit) changing.set(existing.id, existing);
  }
  if (changing.size === 0) return;

  const { data, error } = await readAllRowsInChunks([...changing.keys()], (chunk) => supabase
    .from("product_packagings")
    .select("id, product_id", { count: "exact" })
    .in("product_id", chunk));
  if (error) throw mapDatabaseError(error, "Impossible de vérifier les conditionnements des produits du fichier.");

  // In the order of the file.
  const withPackagings = new Set(((data ?? []) as Array<{ product_id: string }>).map((row) => row.product_id));
  const held = [...changing.values()]
    .filter((product) => withPackagings.has(product.id))
    .map((product) => product.reference ?? product.id);
  if (held.length === 0) return;

  const others = held.length - 5;
  throw new CatalogueApiError({
    status: 409,
    code: PRODUCT_UNIT_HAS_PACKAGINGS,
    message: `Retirez les conditionnements de vente avant de changer l’unité de ces articles : ${held.slice(0, 5).join(", ")}${
      others > 0 ? ` et ${others} autre${others > 1 ? "s" : ""}` : ""}.`,
    details: { references: held },
  });
}

async function planProductPriceTemplate(input: ProductPriceTemplateImportInput) {
  const { supabase, tenantId } = await getImportContext();

  const namesFamilies = input.products.some((product) => product.family);
  const [productsResult, suppliersResult, supplyTypes] = await Promise.all([
    readAllRows(() => supabase.from("products").select(
      "id, reference, designation, unit, updated_at, supply_type_id, unit_price_cents, product_type, material, grade, dimensions, standard, is_active",
      { count: "exact" },
    ).eq("tenant_id", tenantId)),
    readAllRows(() => supabase.from("suppliers").select("id, name", { count: "exact" })
      .eq("tenant_id", tenantId).eq("is_active", true)),
    // Row policies show a member the supply types of every company they belong to: this read is the active one's.
    namesFamilies ? listSupplyTypes().then((answer) => answer.items) : [],
  ]);

  if (productsResult.error) {
    throw mapDatabaseError(productsResult.error, "Impossible de vérifier les produits existants.");
  }
  if (suppliersResult.error) {
    throw mapDatabaseError(suppliersResult.error, "Impossible de vérifier les fournisseurs existants.");
  }

  const existingProducts = (productsResult.data ?? []) as ExistingProduct[];
  const existingSuppliers = (suppliersResult.data ?? []) as ExistingSupplier[];
  const productLookup = buildUniqueLookup(
    existingProducts,
    (product) => product.reference,
    normalizedReference
  );
  const supplierLookup = buildUniqueLookup(
    existingSuppliers,
    (supplier) => supplier.name,
    normalizedSupplierName
  );
  const incomingProductLookup = buildUniqueLookup(
    input.products,
    (product) => product.reference,
    normalizedReference
  );

  const ambiguousProducts = new Set<string>();
  const unknownProducts = new Set<string>();
  const ambiguousSuppliers = new Set<string>();
  const unknownSuppliers = new Set<string>();
  const ambiguousFamilies = new Set<string>();
  const unknownFamilies = new Set<string>();
  // The family a row names is one of the company's supply types.
  const supplyTypeIdByFamily = new Map<string, string>();

  for (const product of input.products) {
    if (product.family && !supplyTypeIdByFamily.has(product.family)) {
      const match = matchSupplyTypeByName(supplyTypes, product.family);
      if (match.status === "found") supplyTypeIdByFamily.set(product.family, match.id);
      else if (match.status === "ambiguous") ambiguousFamilies.add(product.family);
      else unknownFamilies.add(product.family);
    }
    const productToken = normalizedReference(product.reference);
    if (
      incomingProductLookup.ambiguous.has(productToken) ||
      productLookup.ambiguous.has(productToken)
    ) {
      ambiguousProducts.add(product.reference);
    }
  }

  for (const price of input.prices) {
    const productToken = normalizedReference(price.product_reference);
    const supplierToken = normalizedSupplierName(price.supplier_name);

    if (
      productLookup.ambiguous.has(productToken) ||
      incomingProductLookup.ambiguous.has(productToken)
    ) {
      ambiguousProducts.add(price.product_reference);
    } else if (
      !productLookup.values.has(productToken) &&
      !incomingProductLookup.values.has(productToken)
    ) {
      unknownProducts.add(price.product_reference);
    }

    if (supplierLookup.ambiguous.has(supplierToken)) {
      ambiguousSuppliers.add(price.supplier_name);
    } else if (!supplierLookup.values.has(supplierToken)) {
      unknownSuppliers.add(price.supplier_name);
    }
  }

  if (
    ambiguousProducts.size > 0 ||
    unknownProducts.size > 0 ||
    ambiguousSuppliers.size > 0 ||
    unknownSuppliers.size > 0 ||
    ambiguousFamilies.size > 0 ||
    unknownFamilies.size > 0
  ) {
    // Every name is listed: the preview shows this message, and a truncated list sends the user back and forth.
    throw new CatalogueApiError({
      status: 400,
      code: "TEMPLATE_REFERENCES_UNRESOLVED",
      message: [
        unknownProducts.size > 0
          ? `Produits inconnus: ${Array.from(unknownProducts).join(", ")}`
          : null,
        ambiguousProducts.size > 0
          ? `Produits ambigus: ${Array.from(ambiguousProducts).join(", ")}`
          : null,
        unknownSuppliers.size > 0
          ? `Fournisseurs inconnus: ${Array.from(unknownSuppliers).join(", ")}`
          : null,
        ambiguousSuppliers.size > 0
          ? `Fournisseurs ambigus: ${Array.from(ambiguousSuppliers).join(", ")}`
          : null,
        unknownFamilies.size > 0
          ? `Familles inconnues du catalogue: ${Array.from(unknownFamilies).join(", ")}`
          : null,
        ambiguousFamilies.size > 0
          ? `Familles ambiguës: ${Array.from(ambiguousFamilies).join(", ")}`
          : null,
      ]
        .filter(Boolean)
        .join(". "),
    });
  }

  await refuseUnitChangesOfArticlesWithPackagings(supabase, input.products, productLookup.values);

  const productPlans = input.products.map((product) => {
    const existing = productLookup.values.get(normalizedReference(product.reference));
    const supplyTypeId = product.family ? supplyTypeIdByFamily.get(product.family) ?? null : null;
    const payload = {
      id: existing?.id ?? null,
      is_new: !existing,
      expected_updated_at: existing?.updated_at ?? null,
      reference: existing?.reference ?? product.reference,
      designation: product.designation,
      product_type: product.product_type,
      material: product.material,
      grade: product.grade,
      dimensions: product.dimensions,
      standard: product.standard,
      unit: product.unit,
      unit_price_cents: product.unit_price_cents,
      supply_type_id: supplyTypeId,
      is_active: product.is_active,
    };
    const changes: ProductPriceTemplatePreview["products"][number]["changes"] = [];
    if (existing) {
      const fields = [
        ["Désignation", existing.designation, product.designation],
        ["Type", existing.product_type, product.product_type],
        ["Matière", existing.material, product.material],
        ["Nuance", existing.grade, product.grade],
        ["Dimensions", existing.dimensions, product.dimensions],
        ["Norme", existing.standard, product.standard],
        ["Unité", existing.unit, product.unit],
        ["État", existing.is_active ? "Actif" : "Inactif", "Actif"],
      ] as const;
      for (const [field, before, after] of fields) {
        if (after !== null && before !== after) changes.push({ field, before, after });
      }
      if (supplyTypeId && supplyTypeId !== existing.supply_type_id) {
        const currentFamily = supplyTypes.find((family) => family.id === existing.supply_type_id);
        changes.push({ field: "Famille", before: currentFamily?.name ?? null, after: product.family });
      }
    }

    return {
      payload,
      preview: {
        reference: payload.reference,
        designation: payload.designation,
        kind: existing ? (changes.length > 0 ? "update" : "unchanged") : "create",
        changes,
        price_proposal:
          existing && product.unit_price_cents !== null && existing.unit_price_cents !== product.unit_price_cents
            ? { current_cents: existing.unit_price_cents, proposed_cents: product.unit_price_cents }
            : null,
      } satisfies ProductPriceTemplatePreview["products"][number],
    };
  });

  const priceRows = input.prices.map((price) => {
    // The references were checked above. A price for a new product receives its ID just before the write.
    const token = normalizedReference(price.product_reference);
    const existing = productLookup.values.get(token);
    const incoming = incomingProductLookup.values.get(token);
    const supplier = supplierLookup.values.get(normalizedSupplierName(price.supplier_name));
    if ((!existing && !incoming) || !supplier) throw templateReferenceLost();

    return {
      product_id: existing?.id ?? null,
      product_reference: existing?.reference ?? incoming?.reference ?? price.product_reference,
      supplier_id: supplier.id,
      supplier_name: supplier.name,
      supplier_sku: price.supplier_sku,
      product_url: price.source_url,
      unit: price.unit,
      min_quantity: Number(minimumQuantityFormatter.format(price.min_quantity)),
      unit_price_cents: price.unit_price_cents,
      currency: price.currency,
      valid_from: price.valid_from,
      valid_to: maxPriceValidTo(price.valid_from),
      is_active: true,
      notes: price.comment,
    };
  });

  const pricePlans = await compareSupplierPrices(supabase, tenantId, priceRows);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([tenantId, productPlans, priceRows, pricePlans]))
    .digest("hex");
  return { tenantId, supabase, productPlans, priceRows, pricePlans, fingerprint };
}

function templateReferenceLost() {
  return new CatalogueApiError({
    status: 409,
    code: "TEMPLATE_REFERENCE_LOST",
    message: "Aucune ligne n'a été enregistrée. Le catalogue a changé : actualisez l’aperçu avant de réessayer.",
  });
}

export async function previewProductPriceTemplate(
  rawInput: ProductPriceTemplateImportInput,
): Promise<ProductPriceTemplatePreview> {
  const plan = await planProductPriceTemplate(productPriceTemplateImportSchema.parse(rawInput));
  return {
    fingerprint: plan.fingerprint,
    products: plan.productPlans.map((product) => product.preview),
    price_count: plan.priceRows.length,
    prices: plan.pricePlans.map((price) => price.preview),
  };
}

const templateImportResultSchema = z.object({
  created_products: z.number().int().nonnegative(),
  updated_products: z.number().int().nonnegative(),
  created_prices: z.number().int().nonnegative(),
  skipped_prices: z.number().int().nonnegative(),
});

export async function importProductPriceTemplate(
  rawInput: ProductPriceTemplateImportInput,
): Promise<ProductPriceTemplateImportResult> {
  const input = productPriceTemplateImportSchema.parse(rawInput);
  const plan = await planProductPriceTemplate(input);
  if (input.preview_fingerprint && input.preview_fingerprint !== plan.fingerprint) {
    throw templateReferenceLost();
  }
  const rejected = plan.pricePlans.find((price) => price.preview.kind === "blocked");
  if (rejected) {
    throw new CatalogueApiError({
      status: 409,
      code: rejected.pendingReference ? "SUPPLIER_REFERENCE_REVIEW_REQUIRED" : "TEMPLATE_PRICE_CONFLICT",
      message: "Aucune ligne n'a été enregistrée. " + rejected.preview.message,
    });
  }

  const newIds = new Map<string, string>();
  const products = plan.productPlans.flatMap(({ payload, preview }) => {
    if (preview.kind === "unchanged") return [];
    const id = payload.id ?? randomUUID();
    if (payload.is_new) newIds.set(normalizedReference(payload.reference), id);
    return [{ ...payload, id }];
  });
  const prices = plan.priceRows.filter((_, index) => plan.pricePlans[index].preview.kind === "create").map((price) => ({
    ...price,
    product_id: price.product_id ?? newIds.get(normalizedReference(price.product_reference)),
  }));
  const retainedPrices = [...new Map(plan.pricePlans.flatMap(({ retained }) => retained ? [[retained.id, retained] as const] : [])).values()];
  const { data, error } = await plan.supabase.rpc("apply_product_price_template", {
    product_rows: products,
    price_rows: prices,
    target_tenant_id: plan.tenantId,
    expected_created_prices: prices.length,
    expected_retained_prices: retainedPrices,
  });

  if (error?.message === "TEMPLATE_REFERENCE_LOST" || error?.code === "23505" || error?.code === "40P01" ||
      error?.message === "SUPPLIER_CATALOG_REFERENCE_CONFLICT" || error?.message === "SUPPLIER_CATALOG_URL_CONFLICT") {
    throw templateReferenceLost();
  }
  if (error?.message === "TEMPLATE_IMPORT_BUSY") {
    throw new CatalogueApiError({
      status: 409,
      code: "TEMPLATE_IMPORT_BUSY",
      message: "Aucune ligne n’a été enregistrée. Un autre import est en cours pour cette entreprise. Comparez à nouveau le fichier après sa fin.",
    });
  }
  if (error?.code === "23514" && error.message.includes("supplier_catalog_item_pending_reference_check")) {
    throw new CatalogueApiError({
      status: 409,
      code: "SUPPLIER_REFERENCE_REVIEW_REQUIRED",
      message: "Aucune ligne n'a été enregistrée. Vérifiez les références sur les fiches article avant de relancer l’import.",
    });
  }
  if (error?.message === "REFERENCE_PRICE_VALIDATION_REQUIRED") {
    throw new CatalogueApiError({
      status: 409,
      code: "REFERENCE_PRICE_VALIDATION_REQUIRED",
      message: "Aucune ligne n'a été enregistrée. Vérifiez le prix de référence et l’unité sur la fiche article avant de relancer l’import.",
    });
  }
  if (error) {
    if (!/^[0-9A-Z]{5}$/.test(error.code)) {
      throw new CatalogueApiError({
        status: 500,
        code: "TEMPLATE_IMPORT_OUTCOME_UNKNOWN",
        message: "Le résultat de l’import est indisponible. Comparez à nouveau le fichier au catalogue avant de réessayer.",
      });
    }
    const mapped = mapDatabaseError(error, "Impossible d’importer les produits et les tarifs du fichier.");
    throw new CatalogueApiError({
      status: mapped.status,
      code: mapped.code,
      message: "Aucune ligne n'a été enregistrée. " + mapped.message,
      details: mapped.details,
    });
  }
  const result = templateImportResultSchema.parse(data);
  return { ...result, skipped_prices: plan.priceRows.length - result.created_prices };
}
