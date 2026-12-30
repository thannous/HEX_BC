import {
  type CataloguePriceSuggestion,
  type SupplierAlternative,
  type SupplierAlternativeKind,
} from "@/lib/estimates/catalogue-suggestions";

import { isSupplierAlternativeCurrencyCompatible } from "@/lib/estimates/supplier-preselection";

import { type SupplierOfferConditions } from "@/lib/estimates/supplier-offer-conditions";

import { supplierOfferIneligibility } from "@/lib/estimates/supplier-offer-eligibility";

import { isSupplierOfferPriceEligible } from "@/lib/estimates/supplier-offer-price";

import { alternativePriceForLineUnit } from "@/lib/estimates/supplier-offer-purchase-unit";

import type {
  EstimateSupplierPreselectionException,
  EstimateSupplierPreselectionExceptionReason,
  EstimateSupplierPreselectionPatch,
  EstimateSupplierPreselectionProposal,
  EstimateSupplierPreselectionReview,
  EstimateSupplierPreselectionSummary,
} from "@/lib/estimates/supplier-preselection";

export type SupplierComparisonAlternativeKind =
  | SupplierAlternativeKind
  | "selected_current"
  | "other";

type SuggestedSupplierAlternative = SupplierAlternative;

export type SuggestedCataloguePrice = CataloguePriceSuggestion;

export type SupplierPricebookRow = {
  transport_mode?: "included" | "excluded" | null;
  id: string;
  supplier_id: string;
  product_id: string;
  supplier_sku: string | null;
  unit: string;
  unit_price_cents: number;
  zero_price_kind?: string | null;
  estimate_unit_code?: string | null;
  estimate_units_per_purchase_unit?: number | string | null;
  purchase_rounding?: string | null;
  currency: string;
  updated_at: string;
  created_at: string;
  notes: string | null;
  is_active: boolean;
  product_url?: string | null;
  supplier_catalog_items?:
    | {
        supplier_sku: string | null;
        product_url: string | null;
        /** TI-691: false once the supplier is withdrawn from the article; its prices are then not proposed. */
        is_active?: boolean;
      }
    | Array<{
        supplier_sku: string | null;
        product_url: string | null;
        is_active?: boolean;
      }>
    | null;
};

export type HydratedSuggestedCatalogueCandidate = Omit<
  SuggestedCataloguePrice,
  "alternatives" | "supplier_offer_count"
> & {
  price_source: "supplier";
  transport_mode?: "included" | "excluded" | null;
  supplier_price_id: string;
  supplier_id: string;
  supplier_name: string;
};

export type EstimateSupplierComparisonAlternative = SupplierOfferConditions & {
  kind: SupplierComparisonAlternativeKind;
  transport_mode?: "included" | "excluded" | null;
  /** The FO family of the offer's article, declared or named by its type, or none: choosing the offer gives it. */
  article_supply_type_id?: string | null;
  supplier_price_id: string;
  supplier_id: string;
  supplier_name: string;
  adjusted_unit_price_cents: number;
  /** 2.9: price per purchase unit, for a line written in it. */
  adjusted_purchase_unit_price_cents?: number | null;
  /** Devise du prix fournisseur ; null = déjà dans la devise du devis. */
  currency: string | null;
  supplier_reference: string | null;
  catalogue_url: string | null;
  updated_at: string | null;
  is_stale: boolean;
  product_designation: string;
  is_selected: boolean;
};

export type EstimateSupplierComparisonCoverageStatus =
  | "covered"
  | "ambiguous"
  | "no_price"
  | "stale";

export type EstimateSupplierComparisonRiskFlag =
  | "multiple_alternatives"
  | "selection_missing"
  | "selected_stale"
  | "selected_not_best_price";

export type EstimateSupplierComparison = {
  item_id: string;
  quantity?: number;
  unit_price_ht_cents?: number | null;
  versionUpdatedAt?: string;
  unit?: string | null;
  selected_supplier_price_id: string | null;
  best_supplier_price_id: string | null;
  coverage_status: EstimateSupplierComparisonCoverageStatus;
  risk_flags: EstimateSupplierComparisonRiskFlag[];
  selected_alternative: EstimateSupplierComparisonAlternative | null;
  alternatives: EstimateSupplierComparisonAlternative[];
};

export type EstimateSupplierComparisonCoverageSummary = {
  total_items: number;
  covered_items: number;
  ambiguous_items: number;
  no_price_items: number;
  stale_items: number;
};

export function buildSuggestedCatalogueAlternatives(input: {
  productCandidates: HydratedSuggestedCatalogueCandidate[];
  preferredSupplierId: string | null;
}) {
  const alternatives: SuggestedSupplierAlternative[] = [];
  const pushAlternative = (
    kind: SupplierAlternativeKind,
    selected: HydratedSuggestedCatalogueCandidate | null
  ) => {
    if (!selected) return;
    if (alternatives.some((existing) => existing.supplier_price_id === selected.supplier_price_id)) {
      return;
    }
    alternatives.push({
      kind,
      supplier_price_id: selected.supplier_price_id,
      transport_mode: selected.transport_mode ?? null,
      supplier_id: selected.supplier_id,
      supplier_name: selected.supplier_name,
      unit_price_cents: selected.unit_price_cents,
      adjusted_unit_price_cents: selected.adjusted_unit_price_cents,
      currency: selected.currency,
      supplier_reference: selected.supplier_reference,
      unit: selected.unit,
      updated_at: selected.updated_at,
      is_stale: selected.is_stale,
      catalogue_url: selected.catalogue_url,
      zero_price_kind: selected.zero_price_kind ?? null,
      purchase_unit: selected.purchase_unit ?? null,
      adjusted_purchase_unit_price_cents: selected.adjusted_purchase_unit_price_cents ?? null,
      estimate_unit_code: selected.estimate_unit_code ?? null,
      estimate_units_per_purchase_unit: selected.estimate_units_per_purchase_unit ?? null,
      purchase_rounding: selected.purchase_rounding ?? null,
    });
  };

  const bestPrice = [...input.productCandidates].sort((left, right) => compareSupplierPrices(
    left.adjusted_unit_price_cents, right.adjusted_unit_price_cents, left.updated_at, right.updated_at,
  ))[0] ?? null;
  const mostRecent = getMostRecentRecord(input.productCandidates);
  const preferredSupplier = input.preferredSupplierId
    ? getMostRecentRecord(
        input.productCandidates.filter(
          (entry) => entry.supplier_id === input.preferredSupplierId
        )
      )
    : null;

  pushAlternative("best_price", bestPrice);
  pushAlternative("most_recent", mostRecent);
  pushAlternative("preferred_supplier", preferredSupplier);

  return alternatives;
}

/** One product, before the catalogue search shortens it to its display badges. */
export type ComparisonProduct = {
  candidates: HydratedSuggestedCatalogueCandidate[];
  preferredSupplierId: string | null;
  /** The FO family of the article, or none. */
  articleSupplyTypeId?: string | null;
};

/**
 * Rank every offer for THIS line before shortening the list. In particular a cheap
 * price per box must never displace a usable unit price. Keep the current choice
 * even if withdrawn, and show rejected prices so their refusal can be explained.
 */
export function buildEstimateSupplierComparisonAlternatives(input: {
  product: ComparisonProduct;
  selectedSupplierPriceId: string | null;
  conditions: ReadonlyMap<string, SupplierOfferConditions>;
  line: { currency: string; quantity: number; unit: string | null };
}): EstimateSupplierComparisonAlternative[] {
  const { candidates, preferredSupplierId } = input.product;
  const rows = candidates.map((candidate): EstimateSupplierComparisonAlternative => ({
    ...(input.conditions.get(candidate.supplier_price_id) ?? { is_active: false }),
    kind: "other",
    supplier_price_id: candidate.supplier_price_id,
    supplier_id: candidate.supplier_id,
    supplier_name: candidate.supplier_name,
    supplier_reference: candidate.supplier_reference,
    product_designation: candidate.product_designation,
    adjusted_unit_price_cents: candidate.adjusted_unit_price_cents,
    adjusted_purchase_unit_price_cents: candidate.adjusted_purchase_unit_price_cents ?? null,
    transport_mode: candidate.transport_mode ?? null,
    article_supply_type_id: input.product.articleSupplyTypeId ?? null,
    currency: candidate.currency ?? null,
    updated_at: candidate.updated_at,
    catalogue_url: candidate.catalogue_url,
    is_stale: candidate.is_stale,
    is_selected: candidate.supplier_price_id === input.selectedSupplierPriceId,
  }));
  const active = rows.filter(row => row.is_active !== false && isSupplierOfferPriceEligible(row));
  const ranked = active.map(offer => ({
    offer, price: alternativePriceForLineUnit(offer, input.line.unit).priceCents,
    refusal: supplierOfferIneligibility(offer, input.line),
  })).sort((a, b) => compareSupplierPrices(a.price, b.price, a.offer.updated_at, b.offer.updated_at,
    a.offer.supplier_price_id, b.offer.supplier_price_id));
  const result = new Map<string, EstimateSupplierComparisonAlternative>();
  function add(kind: SupplierComparisonAlternativeKind, offer?: EstimateSupplierComparisonAlternative | null) {
    if (offer && !result.has(offer.supplier_price_id)) result.set(offer.supplier_price_id, { ...offer, kind });
  }
  add("best_price", ranked.find(row => !row.refusal)?.offer);
  add("most_recent", getMostRecentRecord(active));
  add("selected_current", rows.find(row => row.is_selected));
  add("preferred_supplier", getMostRecentRecord(active.filter(row => row.supplier_id === preferredSupplierId)));
  // Bound the response, not the ranking. Preserve the cheapest rejected offer too.
  add("other", ranked.find(row => row.refusal)?.offer);
  for (const { offer } of ranked) {
    if (result.size >= 8) break;
    add("other", offer);
  }
  return [...result.values()];
}

export function findSelectedSupplierComparisonAlternative(
  alternatives: EstimateSupplierComparisonAlternative[],
  selectedSupplierPriceId: string | null
) {
  if (!selectedSupplierPriceId) {
    return null;
  }

  return (
    alternatives.find(
      (alternative) => alternative.supplier_price_id === selectedSupplierPriceId
    ) ?? null
  );
}

export function computeEstimateSupplierComparisonRiskFlags(input: {
  alternatives: EstimateSupplierComparisonAlternative[];
  selectedSupplierPriceId: string | null;
  bestSupplierPriceId: string | null;
  selectedAlternative: EstimateSupplierComparisonAlternative | null;
}) {
  const riskFlags: EstimateSupplierComparisonRiskFlag[] = [];

  if (input.alternatives.length > 1) {
    riskFlags.push("multiple_alternatives");
  }

  if (input.alternatives.length > 0 && input.selectedSupplierPriceId === null) {
    riskFlags.push("selection_missing");
  }

  if (input.selectedAlternative?.is_stale === true) {
    riskFlags.push("selected_stale");
  }

  if (
    input.selectedSupplierPriceId !== null &&
    input.bestSupplierPriceId !== null &&
    input.selectedSupplierPriceId !== input.bestSupplierPriceId
  ) {
    riskFlags.push("selected_not_best_price");
  }

  return riskFlags;
}

export function computeEstimateSupplierComparisonCoverageStatus(input: {
  line: { currency: string; unit: string | null; quantity: number };
  alternatives: EstimateSupplierComparisonAlternative[];
  selectedAlternative: EstimateSupplierComparisonAlternative | null;
  riskFlags: EstimateSupplierComparisonRiskFlag[];
}) {
  if (input.alternatives.length === 0) {
    return "no_price" satisfies EstimateSupplierComparisonCoverageStatus;
  }

  if (input.selectedAlternative?.is_stale === true) {
    return "stale" satisfies EstimateSupplierComparisonCoverageStatus;
  }

  // A historical choice can be displayed but cannot cover a line it cannot price.
  if (!input.selectedAlternative || supplierOfferIneligibility(input.selectedAlternative, input.line)) {
    return "ambiguous" satisfies EstimateSupplierComparisonCoverageStatus;
  }

  return "covered" satisfies EstimateSupplierComparisonCoverageStatus;
}

export function summarizeEstimateSupplierComparisonCoverage(
  comparisons: EstimateSupplierComparison[]
): EstimateSupplierComparisonCoverageSummary {
  const summary: EstimateSupplierComparisonCoverageSummary = {
    total_items: comparisons.length,
    covered_items: 0,
    ambiguous_items: 0,
    no_price_items: 0,
    stale_items: 0,
  };

  comparisons.forEach((comparison) => {
    if (comparison.coverage_status === "covered") {
      summary.covered_items += 1;
      return;
    }
    if (comparison.coverage_status === "ambiguous") {
      summary.ambiguous_items += 1;
      return;
    }
    if (comparison.coverage_status === "stale") {
      summary.stale_items += 1;
      return;
    }

    summary.no_price_items += 1;
  });

  return summary;
}

function createEmptyEstimateSupplierPreselectionSummary(): EstimateSupplierPreselectionSummary {
  return {
    total_items: 0,
    proposed_items: 0,
    exception_items: 0,
    already_selected_items: 0,
    divergence_items: 0,
    stale_items: 0,
    ambiguous_items: 0,
    no_price_items: 0,
    currency_mismatch_items: 0,
  };
}

/**
 * Un prix fournisseur n'est comparable/injectable que s'il est libellé dans la
 * devise du devis. Une devise absente correspond aux données historiques,
 * réputées déjà dans la devise du devis.
 */
function findEstimateSupplierPreselectionProposalAlternative(
  comparison: EstimateSupplierComparison,
  estimateCurrency: string
) {
  if (comparison.selected_supplier_price_id !== null) {
    return null;
  }

  if (comparison.alternatives.length !== 1) {
    return null;
  }

  const [proposedAlternative] = comparison.alternatives;
  if (!proposedAlternative || proposedAlternative.is_stale) {
    return null;
  }

  // Ne jamais préselectionner un prix dans une autre devise : son montant
  // serait écrit tel quel dans unit_price_ht_cents, donc interprété comme un
  // montant dans la devise du devis.
  if (
    supplierOfferIneligibility(proposedAlternative, {
      currency: estimateCurrency, quantity: comparison.quantity, unit: comparison.unit,
    })
  ) {
    return null;
  }

  return proposedAlternative;
}

function resolveEstimateSupplierPreselectionExceptionReason(
  comparison: EstimateSupplierComparison,
  estimateCurrency: string
): EstimateSupplierPreselectionExceptionReason | null {
  if (comparison.alternatives.length === 0) {
    return "no_price";
  }

  // Des prix existent mais aucun dans la devise du devis : arbitrage humain
  // requis. Sans ce cas, la ligne retomberait à tort dans already_selected.
  if (
    comparison.selected_supplier_price_id === null &&
    !comparison.alternatives.some((alternative) =>
      isSupplierAlternativeCurrencyCompatible(alternative, estimateCurrency)
    )
  ) {
    return "currency_mismatch";
  }

  if (comparison.selected_alternative?.is_stale === true) {
    return "stale";
  }

  if (!comparison.alternatives.some((alternative) => !supplierOfferIneligibility(alternative, {
    currency: estimateCurrency, quantity: comparison.quantity, unit: comparison.unit,
  }))) return "ambiguous";

  if (comparison.risk_flags.includes("selected_not_best_price")) {
    return "divergence";
  }

  if (comparison.coverage_status === "ambiguous") {
    return "ambiguous";
  }

  return null;
}

export function buildEstimateSupplierPreselectionReview(input: {
  comparisons: EstimateSupplierComparison[];
  itemTitleById: Map<string, string>;
  /** Devise du devis : un prix dans une autre devise n'est jamais préselectionné. */
  estimateCurrency?: string | null;
  /** TI-541 : lignes portant un coût chantier. Leur coût est déjà choisi : ni proposition, ni exception. */
  siteCostItemIds?: ReadonlySet<string>;
}): EstimateSupplierPreselectionReview {
  const estimateCurrency = input.estimateCurrency?.trim() || "EUR";
  const summary = createEmptyEstimateSupplierPreselectionSummary();
  const proposals: EstimateSupplierPreselectionProposal[] = [];
  const exceptions: EstimateSupplierPreselectionException[] = [];

  input.comparisons.forEach((comparison) => {
    summary.total_items += 1;
    if (input.siteCostItemIds?.has(comparison.item_id)) {
      summary.already_selected_items += 1;
      return;
    }

    const itemTitle = input.itemTitleById.get(comparison.item_id) ?? "Ligne";
    const proposedAlternative =
      findEstimateSupplierPreselectionProposalAlternative(
        comparison,
        estimateCurrency
      );

    if (proposedAlternative) {
      // 2.9: a converted offer gives a line written in bars the bar price, any other line the converted price.
      const patch: EstimateSupplierPreselectionPatch = {
        unit_price_ht_cents: alternativePriceForLineUnit(proposedAlternative, comparison.unit).priceCents,
        selected_supplier_price_id: proposedAlternative.supplier_price_id,
      };

      proposals.push({
        item_id: comparison.item_id,
        item_title: itemTitle,
        item_unit: comparison.unit ?? null,
        current_alternative: comparison.selected_alternative,
        proposed_alternative: proposedAlternative,
        patch,
        reason: "single_clear_option",
        explanation:
          "Une seule option fournisseur non obsolete couvre cette ligne. La preselection reste modifiable avant confirmation.",
        is_reversible: true,
      });
      summary.proposed_items += 1;
      return;
    }

    const exceptionReason =
      resolveEstimateSupplierPreselectionExceptionReason(
        comparison,
        estimateCurrency
      );

    if (exceptionReason) {
      exceptions.push({
        item_id: comparison.item_id,
        item_title: itemTitle,
        item_unit: comparison.unit ?? null,
        reason: exceptionReason,
        coverage_status: comparison.coverage_status,
        risk_flags: comparison.risk_flags,
        selected_alternative: comparison.selected_alternative,
        alternatives: comparison.alternatives,
      });
      summary.exception_items += 1;

      if (exceptionReason === "divergence") {
        summary.divergence_items += 1;
      } else if (exceptionReason === "stale") {
        summary.stale_items += 1;
      } else if (exceptionReason === "ambiguous") {
        summary.ambiguous_items += 1;
      } else if (exceptionReason === "no_price") {
        summary.no_price_items += 1;
      } else if (exceptionReason === "currency_mismatch") {
        summary.currency_mismatch_items += 1;
      }
      return;
    }

    summary.already_selected_items += 1;
  });

  return {
    summary,
    proposals,
    exceptions,
  };
}

/** Lowest unit cost, then most recently updated offer at that price. */
export function compareSupplierPrices(
  leftCents: number, rightCents: number, leftDate: string | null, rightDate: string | null, leftId = "", rightId = "",
) {
  return leftCents - rightCents || toTimestamp(rightDate) - toTimestamp(leftDate) || leftId.localeCompare(rightId);
}

export function toTimestamp(value: string | null | undefined) {
  if (!value) return 0;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

function getMostRecentRecord<T extends { updated_at: string | null }>(rows: T[]) {
  if (rows.length === 0) return null;
  return [...rows].sort((left, right) => {
    return toTimestamp(right.updated_at) - toTimestamp(left.updated_at);
  })[0];
}
