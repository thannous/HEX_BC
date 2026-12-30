import { selectedFoPriceOrigin, type FoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import {
  ESTIMATE_STATUS_REASON_CODES, asksStatusReason, isEstimateExcludedPricingStatus, normalizeStatusReason, readEstimateStatusReason,
  type EstimateExcludedPricingStatus, type EstimateStatusReason, type EstimateStatusReasonCode,
} from "@/lib/estimates/status-reason";
import { alternativePriceForLineUnit } from "@/lib/estimates/supplier-offer-purchase-unit";
import { ESTIMATE_LINE_PRICING_STATUS_LABELS } from "@/lib/units/normalize";

/**
 * The pricing round of a draft (TI-746, delivery 2): the lines to price, and the closed list of changes a proposal may
 * carry, one line at a time. Each change is the patch the editor already writes for that gesture: the round simulates it,
 * then writes it through the editor's own line path, so its undo undoes it.
 */

type RoundLine = { item_type: string; pricing_status?: string | null };

/** « Prix manquant » or « Non chiffrée »: the two kinds of line that block the send (owner's decision 1). */
export function isPricingRoundLine(item: RoundLine, flags: readonly string[] | undefined): boolean {
  return item.item_type === "line" && (item.pricing_status === "not_priced" || (flags ?? []).includes("missing_price"));
}

/** The offer a line retains: the fields the comparison reads of it. */
export type RetainableOffer = Parameters<typeof alternativePriceForLineUnit>[0] & {
  supplier_price_id: string;
  transport_mode?: "included" | "excluded" | null;
  /** The FO family of the offer's article, or none. */
  article_supply_type_id?: string | null;
};

export type OfferSelectionPatch = {
  /** v1 only: the unit of a v3 line is its referential unit_code (sub-lot 2.6, F26-20). */
  description?: string | null;
  unit_price_ht_cents: number;
  selected_supplier_price_id: string;
  fo_price_origin?: FoPriceOrigin | null;
  supply_type_id?: string;
};

/**
 * « Retenir cette offre »: the line's purchase price in the line's unit and the offer chosen, with the FO price origin on
 * a v3 line and the family of its article, or the offer's unit on a v1 line. One patch for the comparison panel and the pricing round: built once per
 * choice (its origin carries a new selection), it is the one the round simulates and then writes.
 */
export function offerSelectionPatch(offer: RetainableOffer, lineUnit: string | null, isV3: boolean): OfferSelectionPatch {
  // 2.9: a converted offer serves the line in the unit it is written in: per metre through the conversion, per bar for
  // a line already in bars; the line never takes the other unit by surprise.
  const linePrice = alternativePriceForLineUnit(offer, lineUnit);
  const selectedUnit = linePrice.unit?.trim() || lineUnit;
  return {
    // A v3 line keeps its unit_code; only its PR FO and the offer change.
    ...(isV3
      ? { fo_price_origin: selectedFoPriceOrigin({ product_id: "", supplier_price_id: offer.supplier_price_id, transport_mode: offer.transport_mode }),
        ...(offer.article_supply_type_id ? { supply_type_id: offer.article_supply_type_id } : {}) }
      : { description: selectedUnit || null }),
    unit_price_ht_cents: linePrice.priceCents,
    selected_supplier_price_id: offer.supplier_price_id,
  };
}

/** The statuses a proposal may set: the ones that exclude a line from the price while the client reads them. */
export const PRICING_ROUND_STATUSES = ["included", "for_memory", "out_of_scope", "not_applicable"] as const satisfies readonly EstimateExcludedPricingStatus[];
/** The reasons a proposal may carry: « Autre » needs a typed note, which the member writes in the editor. */
export const PRICING_ROUND_REASONS = [
  "other_trade", "client_supplied", "included_elsewhere", "not_required_after_check", "dpgf_memory_item",
] as const satisfies readonly EstimateStatusReasonCode[];
export type PricingRoundStatus = (typeof PRICING_ROUND_STATUSES)[number];
export type PricingRoundReason = (typeof PRICING_ROUND_REASONS)[number];

export const pricingRoundStatusLabel = (status: PricingRoundStatus) => ESTIMATE_LINE_PRICING_STATUS_LABELS[status];
export const pricingRoundReasonLabel = (reason: PricingRoundReason) => ESTIMATE_STATUS_REASON_CODES[reason];

export type StatusChangePatch = { pricing_status: PricingRoundStatus; status_reason?: EstimateStatusReason };

/**
 * A change of status with its reason, in one patch: one write, one undo, and the line never left without the reason the
 * editor asks for. The reason is required when the editor would ask for it (a line that is, or was, « Non chiffrée »,
 * without a readable reason yet); a line moving between excluded statuses keeps the reason it has.
 */
export function statusChangePatch(
  line: RoundLine & { was_not_priced?: boolean | null; status_reason?: unknown },
  status: PricingRoundStatus, reason: PricingRoundReason | null,
): { patch: StatusChangePatch } | { refusal: string } {
  if (!isEstimateExcludedPricingStatus(status)) return { refusal: "Ce statut ne fait pas partie de la tournée." };
  if (line.pricing_status === status) return { refusal: `La ligne est déjà en « ${pricingRoundStatusLabel(status)} ».` };
  const needsReason = asksStatusReason(line, status) && readEstimateStatusReason(line.status_reason) === null;
  if (needsReason && reason === null) {
    return { refusal: `Le passage en « ${pricingRoundStatusLabel(status)} » demande un motif : ${PRICING_ROUND_REASONS.map(pricingRoundReasonLabel).join(", ")}.` };
  }
  return { patch: { pricing_status: status, ...(reason ? { status_reason: normalizeStatusReason({ code: reason, note: null }) } : {}) } };
}

/** Upper bound of a K FO a proposal may set: the coefficient of a line, never an amount. */
export const PRICING_ROUND_K_FO_MAX = 10;
