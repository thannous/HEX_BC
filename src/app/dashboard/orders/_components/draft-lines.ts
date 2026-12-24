import { PURCHASE_ORDER_TAX_RATE_ERROR } from "@/components/PurchaseOrderDocument";
import { parseEuroToCents } from "@/lib/money";
import { formatDecimalInput, parseRateBp } from "@/lib/numeric-input/parsers";
import { PURCHASE_ORDER_DEFAULT_TAX_RATE_BP, type PurchaseOrderLineKind } from "@/lib/purchase-orders/line-kinds";
import { orderLineTotals, orderTotalsOf } from "@/lib/purchase-orders/order-lines";
import { parseOrderQuantityInput } from "@/lib/purchase-orders/quantities";

/** A line as typed in the new-order and edit-order forms. */
export type DraftItem = {
  key: string;
  id: string | null;
  productId: string | null;
  reference: string | null;
  sourceLinked: boolean;
  checkoutCharge: boolean;
  originalQuantity: number | null;
  originalUnitPriceCents: number | null;
  originalUnit: string | null;
  originalPriceUnit: string | null;
  designation: string;
  quantityInput: string;
  unitInput: string;
  unitPriceEuros: string;
  taxRateInput: string;
  /** TI-691: an article, the supplier's shipping, or a global discount (an amount, without quantity or unit). */
  lineKind: PurchaseOrderLineKind;
  /** TI-691: the price is for this many units. */
  pricePer: number;
  /** TI-691: a line of a material request; its price is the retained quote's and its unit the request's. */
  fromRequest: boolean;
  origin: { href: string; label: string } | null;
  imputation: string | null;
};

/** A plain article, not stored yet. */
export function newDraftItem(taxRateBp = PURCHASE_ORDER_DEFAULT_TAX_RATE_BP): DraftItem {
  return {
    key: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    id: null,
    productId: null,
    reference: null,
    sourceLinked: false,
    checkoutCharge: false,
    originalQuantity: null,
    originalUnitPriceCents: null,
    originalUnit: null,
    originalPriceUnit: null,
    designation: "",
    quantityInput: "1",
    unitInput: "",
    unitPriceEuros: "",
    taxRateInput: formatDecimalInput(taxRateBp / 100),
    lineKind: "article",
    pricePer: 1,
    fromRequest: false,
    origin: null,
    imputation: null,
  };
}

/** The blank line a new order opens on, still as it was given: nothing in it is to check yet. */
export function isBlankDraftItem(item: DraftItem) {
  return item.id === null && item.lineKind === "article" && !item.fromRequest &&
    !item.designation.trim() && item.quantityInput === "1" && !item.unitInput.trim() && !item.unitPriceEuros.trim();
}

/** The amounts of the typed lines and of the order, and the first message that keeps the order from being saved. */
export function computeDraftOrder(items: readonly DraftItem[]) {
  const computed = items.map((item) => {
    // Shipping and discount are one amount each: no quantity to count, no unit.
    const amount = item.lineKind !== "article";
    const quantity = amount ? 1 : parseOrderQuantityInput(item.quantityInput);
    const unitPriceCents = parseEuroToCents(item.unitPriceEuros);
    const taxRateBp = parseRateBp(item.taxRateInput);
    const needsUnitConfirmation = item.originalQuantity !== null &&
      (quantity !== item.originalQuantity || unitPriceCents !== item.originalUnitPriceCents);
    const unitRequired = !amount && (item.id === null || item.originalUnit !== null || needsUnitConfirmation);
    let error: string | null = taxRateBp === null
      ? PURCHASE_ORDER_TAX_RATE_ERROR
      : !item.designation.trim()
      ? "renseignez la désignation."
      : quantity === null
        ? "saisissez une quantité de 0,001 à 2 147 483 647, avec au maximum trois décimales."
        : unitRequired && !item.unitInput.trim()
          ? "confirmez l’unité avant de créer la ligne ou de modifier sa quantité ou son prix."
          : amount && (unitPriceCents === null || unitPriceCents <= 0)
            ? "renseignez le montant HT."
            : unitPriceCents === null || unitPriceCents < 0
              ? "renseignez un prix unitaire HT valide."
              : null;
    let totals = { lineTotalHtCents: 0, lineTaxCents: 0, lineTotalTtcCents: 0 };
    if (!error && quantity !== null && unitPriceCents !== null && taxRateBp !== null) {
      try {
        totals = orderLineTotals({
          quantity,
          unitPriceHtCents: unitPriceCents,
          taxRateBp,
          pricePer: item.pricePer,
          kind: item.lineKind,
        });
      } catch {
        error = "le montant dépasse la limite autorisée. Réduisez la quantité ou le prix.";
      }
    }
    return { quantity, unitPriceCents, taxRateBp, error, ...totals };
  });

  const invalidLineIndex = computed.findIndex((line) => line.error);
  let totalsError = invalidLineIndex >= 0
    ? `Ligne ${invalidLineIndex + 1} : ${computed[invalidLineIndex].error}`
    : null;
  let orderTotals = { totalHtCents: 0, totalTaxCents: 0, totalTtcCents: 0 };
  if (!totalsError) {
    try {
      orderTotals = orderTotalsOf(computed);
    } catch (error) {
      totalsError = error instanceof RangeError && error.message.startsWith("La remise")
        ? error.message
        : "Le total de la commande dépasse la limite autorisée.";
    }
  }

  return { computed, orderTotals, totalsError };
}
