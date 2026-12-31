"use client";

import { useCallback, useState } from "react";

import type { OrderItemData } from "@/components/PurchaseOrderDocument";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import {
  PURCHASE_ORDER_AMOUNT_LINE_UNIT,
  PURCHASE_ORDER_DEFAULT_TAX_RATE_BP,
  type PurchaseOrderAmountKind,
} from "@/lib/purchase-orders/line-kinds";

import { computeDraftOrder, newDraftItem, type DraftItem } from "./draft-lines";

const AMOUNT_LINE_DESIGNATIONS: Record<PurchaseOrderAmountKind, string> = {
  shipping: "Frais de port",
  discount: "Remise",
};

/** The supplier's shipping, or a global discount: an amount imputed to the order's affaire, typed by the office. */
function newAmountItem(kind: PurchaseOrderAmountKind, taxRateBp: number): DraftItem {
  return {
    ...newDraftItem(taxRateBp),
    designation: AMOUNT_LINE_DESIGNATIONS[kind],
    lineKind: kind,
    imputation: "Affaire",
  };
}

/**
 * The lines being typed in the new-order and edit-order forms: their changes, their amounts, how the document shows
 * them and what the save sends. They start as one blank line; the edit form replaces it once its order is read.
 */
export function useDraftLines() {
  const [items, setItems] = useState<DraftItem[]>(() => [newDraftItem()]);
  const [newLineTaxRateBp, setNewLineTaxRateBp] = useState(PURCHASE_ORDER_DEFAULT_TAX_RATE_BP);

  const resetLines = useCallback((lines: DraftItem[], taxRateBp: number) => {
    setItems(lines);
    setNewLineTaxRateBp(taxRateBp);
  }, []);

  function handleItemChange(key: string, field: string, value: string | number) {
    setItems((prev) =>
      prev.map((item) => {
        if (item.key !== key || item.checkoutCharge) return item;
        const amount = item.lineKind !== "article";
        if (field === "designation") return { ...item, designation: String(value) };
        if (field === "quantity" && !amount) return { ...item, quantityInput: String(value) };
        if (field === "unit" && !amount && !item.fromRequest && !(item.sourceLinked && item.originalUnit !== null)) return { ...item, unitInput: String(value) };
        // A request line costs the retained quote's price: it is not typed again here.
        if (field === "unitPriceEuros" && !item.fromRequest) return { ...item, unitPriceEuros: String(value) };
        if (field === "taxRateInput") return { ...item, taxRateInput: String(value) };
        return item;
      })
    );
  }

  function removeItem(itemKey: string) {
    setItems((prev) => {
      const next = prev.filter((i) => i.key !== itemKey || i.checkoutCharge);
      return next.length === 0 ? [newDraftItem(newLineTaxRateBp)] : next;
    });
  }

  function addItem() {
    setItems((prev) => [...prev, newDraftItem(newLineTaxRateBp)]);
  }

  function addAmountItem(kind: PurchaseOrderAmountKind) {
    setItems((prev) => [...prev, newAmountItem(kind, newLineTaxRateBp)]);
  }

  function applyTaxRate(taxRateBp: number) {
    const taxRateInput = formatDecimalInput(taxRateBp / 100);
    setNewLineTaxRateBp(taxRateBp);
    setItems((prev) => prev.map((item) => item.checkoutCharge ? item : { ...item, taxRateInput }));
  }

  // Keep every row, including invalid input, until the user corrects or removes it.
  const { computed, orderTotals, totalsError } = computeDraftOrder(items);

  const documentItems: OrderItemData[] = items.map((item, index) => ({
    key: item.key,
    designation: item.designation,
    reference: item.reference,
    unitReadOnly: (item.sourceLinked && item.originalUnit !== null) || item.fromRequest,
    priceReadOnly: item.fromRequest,
    checkoutCharge: item.checkoutCharge,
    pricePer: item.pricePer,
    lineKind: item.lineKind,
    origin: item.origin,
    imputation: item.imputation,
    quantity: computed[index].quantity ?? 0,
    quantityInput: item.quantityInput,
    unit: item.unitInput || null,
    priceUnit: item.unitInput === item.originalUnit ? item.originalPriceUnit : item.unitInput.trim() || null,
    unitPriceInput: item.unitPriceEuros,
    unitPriceHtCents: computed[index].unitPriceCents ?? 0,
    taxRateInput: item.taxRateInput,
    taxRateBp: computed[index].taxRateBp ?? undefined,
    lineTotalHtCents: computed[index].lineTotalHtCents,
    validationError: computed[index].error,
  }));

  /** The lines the save sends, once `totalsError` is null: every quantity, rate and price is then read. */
  function orderLines() {
    // A request line goes back with its id, as quoted: the server keeps its request link, imputation and lot.
    return items.map((item, index) => ({
      ...(item.id ? { id: item.id } : {}),
      productId: item.productId,
      reference: item.reference,
      designation: item.designation.trim(),
      quantity: computed[index].quantity!,
      // Every stored line has a unit: shipping and discount are one lump sum.
      unit: item.lineKind !== "article"
        ? item.originalUnit ?? PURCHASE_ORDER_AMOUNT_LINE_UNIT
        : item.unitInput === item.originalUnit ? item.originalUnit : item.unitInput.trim() || null,
      taxRateBp: computed[index].taxRateBp!,
      unitPriceCents: computed[index].unitPriceCents!,
      ...(item.lineKind !== "article" ? { lineKind: item.lineKind } : {}),
    }));
  }

  return {
    items, computed, orderTotals, totalsError, documentItems, orderLines, resetLines,
    handleItemChange, removeItem, addItem, addAmountItem, applyTaxRate,
  };
}
