import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import type { EstimateItem } from "./shared";

// Use the editor's projected net. A discount or engine rounding can make quantity × displayed PU differ.
export function mobileSale(item: Pick<EstimateItem, "pricing_status" | "imposed_pu_ht_cents" | "pu_ht_cents" | "line_total_ht_cents">,
  isV3: boolean, currency: SupportedEstimateCurrency, amountsUnavailable = false) {
  if (isV3 && (item.pricing_status ?? "priced") !== "priced") return { price: null, total: null };
  if (amountsUnavailable) return { price: "-", total: "-" };
  const imposed = isV3 && item.imposed_pu_ht_cents != null;
  if (item.pu_ht_cents == null || (isV3 && !imposed && item.pu_ht_cents === 0)) {
    return { price: "Prix à saisir", total: null };
  }
  return {
    price: (imposed ? "PU imposé HT " : "PU vendu HT ") + formatCurrency(item.pu_ht_cents, currency),
    total: item.line_total_ht_cents == null ? null : formatCurrency(item.line_total_ht_cents, currency),
  };
}
