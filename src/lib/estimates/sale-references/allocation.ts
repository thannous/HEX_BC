import Decimal from "decimal.js";
import { MAX_CENTS, quantityAmountCents } from "@/lib/money";
import { sourceIdentity } from "../consultation/identity";
import type { SaleSubject } from "../review/sales-history";

export function saleTotal(quantity: number, cents: number) {
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_CENTS || !(quantity > 0 && quantity < 1e9)
      || Number(quantity.toFixed(3)) !== quantity) return null;
  try {
    const result = quantityAmountCents(quantity, cents);
    return result > 0 && result <= MAX_CENTS ? result : null;
  } catch {
    return null;
  }
}

// Only the leaves of an ouvrage have a sale price. Preserve each positive
// component's share, absorbing cent rounding on one line only when exact.
// Never manufacture a distribution from unknown weights or zero out a sale.
function allocate(subject: SaleSubject, cents: number) {
  const target = saleTotal(subject.quantity, cents);
  if (!target) return null;
  if (!subject.kit) return [cents];
  const parts = subject.lines.map(line => ({ quantity: line.quantity ?? 0, pu: line.pu_ht_cents ?? 0 }));
  if (parts.length === 1 && parts[0].quantity === subject.quantity) return [cents];
  if (!parts.length || parts.some(p => !saleTotal(p.quantity, p.pu))) return null;
  const base = parts.reduce((sum, p) => sum + quantityAmountCents(p.quantity, p.pu), 0);
  if (!Number.isSafeInteger(base) || !base) return null;
  const prices = parts.map(p => new Decimal(p.pu).mul(target).div(base).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber());
  const amounts = parts.map((p, i) => saleTotal(p.quantity, prices[i]));
  if (amounts.some(value => value == null)) return null;
  const delta = target - amounts.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  if (!delta) return prices;
  const byAmount = parts.map((_, i) => i).sort((a, b) => (amounts[b] ?? 0) - (amounts[a] ?? 0));
  for (const i of byAmount) {
    const p = parts[i];
    const required = (amounts[i] ?? 0) + delta;
    const adjusted = new Decimal(required).div(p.quantity).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
    if (saleTotal(p.quantity, adjusted) === required) {
      prices[i] = adjusted;
      return prices;
    }
  }
  return null;
}

export function salePatches(subject: SaleSubject, cents: number | null, token: string) {
  const prices = cents === null ? subject.lines.map(() => null) : allocate(subject, cents);
  if (!prices || prices.length !== subject.lines.length) return null;
  return subject.lines.map((line, i) => ({
    itemId: line.id,
    expectedVersion: { id: line.version_id, token },
    expectedIdentity: sourceIdentity(line),
    patch: { imposed_pu_ht_cents: prices[i] },
  }));
}
