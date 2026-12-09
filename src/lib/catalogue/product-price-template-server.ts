import { createHash, randomUUID } from "node:crypto";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { maxPriceValidTo } from "@/lib/catalogue/price-validity";
import {
  normalizedReference,
  type ProductPriceTemplateImportSummary,
  type ProductPriceTemplatePreview,
  type TemplateSupplierPricePreview,
  type TemplateUnresolvedName,
} from "@/lib/catalogue/product-price-template-client";
import { canAddToCatalogue } from "@/lib/catalogue/access";
import { workbookSupplierNameKey } from "@/lib/catalogue/costing-workbook";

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
    /** The file's name, shown in the history of imports. */
    source_name: z.string().trim().max(255).nullish(),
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

export type ProductPriceTemplateImportResult = ProductPriceTemplateImportSummary;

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
async function getImportContext() {
  try {
    const { supabase, tenantId, tenantRole } = await asCatalogueError(() => getAuthenticatedTenantContext());
    return { supabase: supabase as unknown as RuntimeSupabase, tenantId, tenantRole };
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

type SupplierAliasRow = { supplier_id: string; alias_key: string };

/** Unknown names of the file, in the order of the file, with the lines each one leaves out. */
class UnresolvedNames {
  private readonly names = new Map<string, TemplateUnresolvedName>();

  count(name: string, line: "product_lines" | "price_lines") {
    const entry = this.names.get(name) ?? { name, product_lines: 0, price_lines: 0 };
    entry[line] += 1;
    this.names.set(name, entry);
  }

  get size() {
    return this.names.size;
  }

  list() {
    return [...this.names.values()];
  }
}

async function planProductPriceTemplate(input: ProductPriceTemplateImportInput) {
  const { supabase, tenantId, tenantRole } = await getImportContext();

  const namesFamilies = input.products.some((product) => product.family);
  const [productsResult, suppliersResult, aliasesResult, supplyTypes] = await Promise.all([
    readAllRows(() => supabase.from("products").select(
      "id, reference, designation, unit, updated_at, supply_type_id, unit_price_cents, product_type, material, grade, dimensions, standard, is_active",
      { count: "exact" },
    ).eq("tenant_id", tenantId)),
    readAllRows(() => supabase.from("suppliers").select("id, name", { count: "exact" })
      .eq("tenant_id", tenantId).eq("is_active", true)),
    // The names the office's files use for a supplier (« ARCUS », « FDN »), recorded on the products page.
    input.prices.length > 0
      ? readAllRows(() => supabase.from("supplier_aliases").select("supplier_id, alias_key", { count: "exact" })
        .eq("tenant_id", tenantId))
      : { data: [] as SupplierAliasRow[], error: null },
    // Row policies show a member the supply types of every company they belong to: this read is the active one's.
    namesFamilies ? listSupplyTypes().then((answer) => answer.items) : [],
  ]);

  if (productsResult.error) {
    throw mapDatabaseError(productsResult.error, "Impossible de vérifier les produits existants.");
  }
  if (suppliersResult.error) {
    throw mapDatabaseError(suppliersResult.error, "Impossible de vérifier les fournisseurs existants.");
  }
  if (aliasesResult.error) {
    throw mapDatabaseError(aliasesResult.error, "Impossible de lire les noms associés aux fournisseurs.");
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
  // An alias names an active supplier of this company; one naming an archived supplier resolves nothing.
  const activeSupplierById = new Map(existingSuppliers.map((supplier) => [supplier.id, supplier]));
  const aliasedSupplier = new Map(((aliasesResult.data ?? []) as SupplierAliasRow[]).flatMap(({ alias_key, supplier_id }) => {
    const supplier = activeSupplierById.get(supplier_id);
    return supplier ? [[alias_key, supplier] as const] : [];
  }));
  /** The supplier's own name first, so a file that already resolves keeps the same supplier; then its alias. */
  const resolveSupplier = (name: string): ExistingSupplier | "ambiguous" | null => {
    const token = normalizedSupplierName(name);
    if (!supplierLookup.ambiguous.has(token)) {
      const named = supplierLookup.values.get(token);
      if (named) return named;
    }
    return aliasedSupplier.get(workbookSupplierNameKey(name)) ?? (supplierLookup.ambiguous.has(token) ? "ambiguous" : null);
  };

  const ambiguousProducts = new Set<string>();
  const unknownProducts = new Set<string>();
  const ambiguousSuppliers = new Set<string>();
  const ambiguousFamilies = new Set<string>();
  const unknownSuppliers = new UnresolvedNames();
  const unknownFamilies = new UnresolvedNames();
  // The family a row names is one of the company's supply types.
  const supplyTypeIdByFamily = new Map<string, string>();
  // Products of the file whose family the catalogue does not have, by reference token: they are left out.
  const excludedFamilyByProduct = new Map<string, string>();

  for (const product of input.products) {
    if (product.family && !supplyTypeIdByFamily.has(product.family)) {
      const match = matchSupplyTypeByName(supplyTypes, product.family);
      if (match.status === "found") supplyTypeIdByFamily.set(product.family, match.id);
      else if (match.status === "ambiguous") ambiguousFamilies.add(product.family);
    }
    if (product.family && !supplyTypeIdByFamily.has(product.family) && !ambiguousFamilies.has(product.family)) {
      unknownFamilies.count(product.family, "product_lines");
      excludedFamilyByProduct.set(normalizedReference(product.reference), product.family);
    }
    const productToken = normalizedReference(product.reference);
    if (
      incomingProductLookup.ambiguous.has(productToken) ||
      productLookup.ambiguous.has(productToken)
    ) {
      ambiguousProducts.add(product.reference);
    }
  }

  const resolvedSuppliers = input.prices.map((price) => {
    const productToken = normalizedReference(price.product_reference);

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

    const supplier = resolveSupplier(price.supplier_name);
    if (supplier === "ambiguous") ambiguousSuppliers.add(price.supplier_name);
    else if (supplier === null) unknownSuppliers.count(price.supplier_name, "price_lines");
    const excludedFamily = excludedFamilyByProduct.get(productToken);
    if (excludedFamily) unknownFamilies.count(excludedFamily, "price_lines");
    return supplier === "ambiguous" ? null : supplier;
  });

  // What no creation from the preview can settle still refuses the file: a price for a product nobody has, a name
  // that matches two records. An unknown family or supplier only leaves out its lines, listed by the preview.
  if (
    ambiguousProducts.size > 0 ||
    unknownProducts.size > 0 ||
    ambiguousSuppliers.size > 0 ||
    ambiguousFamilies.size > 0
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
        ambiguousSuppliers.size > 0
          ? `Fournisseurs ambigus: ${Array.from(ambiguousSuppliers).join(", ")}`
          : null,
        ambiguousFamilies.size > 0
          ? `Familles ambiguës: ${Array.from(ambiguousFamilies).join(", ")}`
          : null,
      ]
        .filter(Boolean)
        .join(". "),
    });
  }

  const includedProducts = input.products.filter((product) => !excludedFamilyByProduct.has(normalizedReference(product.reference)));
  await refuseUnitChangesOfArticlesWithPackagings(supabase, includedProducts, productLookup.values);

  const productPlans = input.products.map((product) => {
    const existing = productLookup.values.get(normalizedReference(product.reference));
    const excludedFamily = excludedFamilyByProduct.get(normalizedReference(product.reference));
    if (excludedFamily) {
      return {
        payload: null,
        preview: {
          reference: existing?.reference ?? product.reference,
          designation: product.designation,
          kind: "excluded",
          changes: [],
          price_proposal: null,
          message: `Famille « ${excludedFamily} » absente du catalogue : produit non importé.`,
        } satisfies ProductPriceTemplatePreview["products"][number],
      };
    }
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

  // In the order of the file: a line is either a row for the database or the reason it is left out.
  const priceEntries = input.prices.map((price, index) => {
    const token = normalizedReference(price.product_reference);
    const excludedFamily = excludedFamilyByProduct.get(token);
    if (excludedFamily) {
      return { row: null, exclusion: `Produit non importé (famille « ${excludedFamily} » absente du catalogue) : tarif non importé.` };
    }
    const supplier = resolvedSuppliers[index];
    if (!supplier) {
      return { row: null, exclusion: `Fournisseur « ${price.supplier_name} » absent du catalogue : tarif non importé.` };
    }
    // The references were checked above. A price for a new product receives its ID just before the write.
    const existing = productLookup.values.get(token);
    const incoming = incomingProductLookup.values.get(token);
    if (!existing && !incoming) throw templateReferenceLost();

    return {
      row: {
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
      },
      exclusion: null,
    };
  });
  const priceRows = priceEntries.flatMap((entry) => entry.row ? [entry.row] : []);

  const comparedPrices = await compareSupplierPrices(supabase, tenantId, priceRows);
  let comparedIndex = 0;
  const pricePlans = priceEntries.map((entry) => entry.row
    ? { ...comparedPrices[comparedIndex++], row: entry.row }
    : {
      preview: { kind: "excluded" as const, message: entry.exclusion, current_cents: null, current_unit: null },
      row: null,
    });
  const unresolved = { suppliers: unknownSuppliers.list(), families: unknownFamilies.list() };
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([tenantId, productPlans, priceEntries, pricePlans]))
    .digest("hex");
  return {
    tenantId,
    supabase,
    productPlans,
    priceRows,
    pricePlans,
    unresolved,
    canCreateSuppliers: canAddToCatalogue(tenantRole),
    canCreateFamilies: tenantRole === "admin",
    fingerprint,
  };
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
    price_count: plan.pricePlans.length,
    prices: plan.pricePlans.map((price) => price.preview),
    unresolved: plan.unresolved,
    can_create_suppliers: plan.canCreateSuppliers,
    can_create_families: plan.canCreateFamilies,
  };
}

const templateImportResultSchema = z.object({
  created_products: z.number().int().nonnegative(),
  updated_products: z.number().int().nonnegative(),
  created_prices: z.number().int().nonnegative(),
  skipped_prices: z.number().int().nonnegative(),
  batch_id: z.uuid(),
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
      code: "pendingReference" in rejected && rejected.pendingReference ? "SUPPLIER_REFERENCE_REVIEW_REQUIRED" : "TEMPLATE_PRICE_CONFLICT",
      message: "Aucune ligne n'a été enregistrée. " + rejected.preview.message,
    });
  }

  const newIds = new Map<string, string>();
  // Lines the preview listed as left out (unknown family or supplier) are not sent: the rest commits as one.
  const products = plan.productPlans.flatMap(({ payload, preview }) => {
    if (!payload || preview.kind === "unchanged") return [];
    const id = payload.id ?? randomUUID();
    if (payload.is_new) newIds.set(normalizedReference(payload.reference), id);
    return [{ ...payload, id }];
  });
  const prices = plan.pricePlans.flatMap(({ row, preview }) => row && preview.kind === "create" ? [{
    ...row,
    product_id: row.product_id ?? newIds.get(normalizedReference(row.product_reference)),
  }] : []);
  const retainedPrices = [...new Map(plan.pricePlans.flatMap((price) =>
    "retained" in price && price.retained ? [[price.retained.id, price.retained] as const] : [])).values()];
  // public.apply_product_price_template, recorded as a batch of the history that can be undone.
  const { data, error } = await plan.supabase.rpc("import_product_price_template_batch", {
    product_rows: products,
    price_rows: prices,
    target_tenant_id: plan.tenantId,
    expected_created_prices: prices.length,
    expected_retained_prices: retainedPrices,
    source_name: input.source_name || null,
    file_price_count: plan.priceRows.length,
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
  return {
    ...result,
    skipped_prices: plan.priceRows.length - result.created_prices,
    excluded_products: plan.productPlans.filter(({ preview }) => preview.kind === "excluded").length,
    excluded_prices: plan.pricePlans.filter(({ preview }) => preview.kind === "excluded").length,
  };
}
