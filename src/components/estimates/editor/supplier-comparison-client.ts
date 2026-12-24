import type { SupplierComparisonAlternative } from "../SupplierComparisonPanel";
import type { SupplierComparisonResult } from "../hooks/useEstimateSupplierComparison";
import { resolveApiErrorMessage } from "../components/estimate-editor-row/shared";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";
import { toFiniteNumber } from "@/lib/estimates/editor-values";

function toSupplierComparisonAlternativeKind(value: unknown) {
  switch (value) {
    case "best_price":
    case "most_recent":
    case "preferred_supplier":
    case "selected_current":
    case "other":
      return value;
    default:
      return null;
  }
}

function toSupplierComparisonAlternative(
  source: unknown
): SupplierComparisonAlternative | null {
  const record = asRecord(source);
  if (!record) return null;

  const kind =
    toSupplierComparisonAlternativeKind(record.kind) ??
    toSupplierComparisonAlternativeKind(record.alternative_kind) ??
    "best_price";
  const supplierPriceId =
    toNonEmptyString(record.supplier_price_id) ?? toNonEmptyString(record.supplierPriceId);
  const supplierName =
    toNonEmptyString(record.supplier_name) ?? toNonEmptyString(record.supplierName);
  if (!supplierPriceId || !supplierName) return null;
  const supplierId =
    toNonEmptyString(record.supplier_id) ??
    toNonEmptyString(record.supplierId) ??
    supplierPriceId;

  const adjustedUnitPriceCents = toFiniteNumber(
    record.adjusted_unit_price_cents,
    toFiniteNumber(record.unit_price_cents, 0)
  );
  const currency = toNonEmptyString(record.currency);
  const supplierReference =
    toNonEmptyString(record.supplier_reference) ?? toNonEmptyString(record.supplierReference);
  const updatedAt = toNonEmptyString(record.updated_at) ?? toNonEmptyString(record.updatedAt);
  const catalogueUrl =
    toNonEmptyString(record.catalogue_url) ?? toNonEmptyString(record.catalogueUrl);
  const productDesignation =
    toNonEmptyString(record.product_designation) ??
    toNonEmptyString(record.productDesignation) ??
    toNonEmptyString(record.designation) ??
    null;
  const isStale = record.is_stale === true || record.isStale === true;
  const isSelected = record.is_selected === true || record.isSelected === true;

  return {
    kind,
    supplier_price_id: supplierPriceId,
    supplier_id: supplierId,
    supplier_name: supplierName,
    transport_mode: record.transport_mode === "included" || record.transport_mode === "excluded" ? record.transport_mode : null,
    article_supply_type_id: toNonEmptyString(record.article_supply_type_id),
    adjusted_unit_price_cents: adjustedUnitPriceCents,
    adjusted_purchase_unit_price_cents: typeof record.adjusted_purchase_unit_price_cents === "number" &&
      Number.isFinite(record.adjusted_purchase_unit_price_cents) ? record.adjusted_purchase_unit_price_cents : null,
    currency,
    supplier_reference: supplierReference,
    updated_at: updatedAt,
    is_stale: isStale,
    catalogue_url: catalogueUrl,
    product_designation: productDesignation,
    is_selected: isSelected,
    unit: toNonEmptyString(record.unit),
    min_quantity: typeof record.min_quantity === "number" && Number.isFinite(record.min_quantity)
      ? record.min_quantity : null,
    valid_from: toNonEmptyString(record.valid_from),
    valid_to: toNonEmptyString(record.valid_to),
    is_withdrawn: record.is_withdrawn === true,
    is_active: typeof record.is_active === "boolean" ? record.is_active : undefined,
    // Raw price and A7 marking: the eligibility check refuses an offer whose price is unknown.
    unit_price_cents: typeof record.unit_price_cents === "number" && Number.isFinite(record.unit_price_cents)
      ? record.unit_price_cents : null,
    zero_price_kind: toNonEmptyString(record.zero_price_kind),
    // Purchase unit conversion (2.9): the eligibility check compares the estimate unit of the offer.
    estimate_unit_code: toNonEmptyString(record.estimate_unit_code),
    estimate_units_per_purchase_unit: typeof record.estimate_units_per_purchase_unit === "number" ||
      typeof record.estimate_units_per_purchase_unit === "string" ? record.estimate_units_per_purchase_unit : null,
    purchase_rounding: toNonEmptyString(record.purchase_rounding),
  };
}

export function parseSupplierComparisonResult(payload: unknown, fallbackItemId: string) {
  const envelopeRecord = asRecord(payload);
  const dataRecord = asRecord(envelopeRecord?.data);
  const directComparisonRecord =
    asRecord(dataRecord?.comparison) ?? asRecord(envelopeRecord?.comparison);
  const comparisonsArray =
    (Array.isArray(dataRecord?.comparisons) ? dataRecord.comparisons : null) ??
    (Array.isArray(envelopeRecord?.comparisons) ? envelopeRecord.comparisons : null);
  const selectedFromArray =
    comparisonsArray
      ?.map((entry) => asRecord(entry))
      .find((entry) => {
        if (!entry) return false;
        const itemId =
          toNonEmptyString(entry.item_id) ?? toNonEmptyString(entry.itemId);
        return itemId === fallbackItemId;
      }) ??
    comparisonsArray?.map((entry) => asRecord(entry)).find(Boolean) ??
    null;
  const comparisonRecord =
    directComparisonRecord ?? selectedFromArray ?? dataRecord ?? envelopeRecord ?? {};
  const alternativesSource = Array.isArray(comparisonRecord.alternatives)
    ? comparisonRecord.alternatives
    : Array.isArray(dataRecord?.alternatives)
      ? dataRecord.alternatives
      : [];

  const alternatives = alternativesSource
    .map((entry) => toSupplierComparisonAlternative(entry))
    .filter((entry): entry is SupplierComparisonAlternative => entry !== null);

  const stalePriceDays = toFiniteNumber(
    dataRecord?.stale_price_days,
    toFiniteNumber(envelopeRecord?.stale_price_days, Number.NaN)
  );

  return {
    unit_price_ht_cents: typeof comparisonRecord.unit_price_ht_cents === "number" || comparisonRecord.unit_price_ht_cents === null
      ? comparisonRecord.unit_price_ht_cents : undefined,
    versionUpdatedAt: toNonEmptyString(comparisonRecord.versionUpdatedAt) ?? undefined,
    quantity: typeof comparisonRecord.quantity === "number" ? comparisonRecord.quantity : undefined,
    unit: toNonEmptyString(comparisonRecord.unit),
    stale_price_days:
      Number.isInteger(stalePriceDays) && stalePriceDays > 0 && stalePriceDays <= 3650
        ? stalePriceDays
        : null,
    item_id:
      toNonEmptyString(comparisonRecord.item_id) ??
      toNonEmptyString(comparisonRecord.itemId) ??
      fallbackItemId,
    best_supplier_price_id:
      toNonEmptyString(comparisonRecord.best_supplier_price_id) ??
      toNonEmptyString(comparisonRecord.bestSupplierPriceId),
    selected_supplier_price_id:
      toNonEmptyString(comparisonRecord.selected_supplier_price_id) ??
      toNonEmptyString(comparisonRecord.selectedSupplierPriceId),
    alternatives,
  } satisfies SupplierComparisonResult;
}

export async function fetchSupplierComparisons(
  versionId: string,
  itemId: string,
  signal: AbortSignal
): Promise<SupplierComparisonResult> {
  const response = await fetch(`/api/estimates/${versionId}/supplier-comparisons`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    cache: "no-store",
    signal,
    body: JSON.stringify({
      item_ids: [itemId],
    }),
  });

  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw Object.assign(new Error(
      resolveApiErrorMessage(payload, "Impossible de charger la comparaison fournisseurs.")
    ), { status: response.status });
  }

  return parseSupplierComparisonResult(payload, itemId);
}
