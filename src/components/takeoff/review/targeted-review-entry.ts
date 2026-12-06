import type { StateSignKind } from "@/components/ui/state-sign";
import { TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS, isUndecidedHypothesis } from "@/lib/takeoff/hypothesis";
import { requiresEquippedSurface } from "@/lib/takeoff/quantity-policy";
import type { TargetedReviewLine } from "@/lib/takeoff/targeted-review";
import type { TakeoffJobItem } from "@/lib/takeoff/types";
import { asRecord } from "@/lib/value-guards";

// The targeted review's quantities as the reviewer types and reads them, and the state each line to review is in.

export type TargetedLine = TargetedReviewLine<TakeoffJobItem>;

export const metres = (value: number) =>
  `${new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3 }).format(value)} m`;

/** A quantity as the field shows it: fr-FR decimal comma, no grouping. */
export function quantityInput(value: number) {
  return String(value).replace(".", ",");
}

/**
 * A quantity a plan cannot show: the rule says so, and so does an hypothesis that arrived excluded for it (TI-682),
 * even before its rules were computed.
 */
export function hasToEnter(item: TakeoffJobItem) {
  const nonObservable = asRecord(asRecord(item.metadata)?.rule_inputs)?.non_observable;
  return requiresEquippedSurface(item) || (typeof nonObservable === "string" && nonObservable.length > 0)
    || (item.rule_results ?? []).some((entry) => entry.rule === "non_observable")
    || (item.is_excluded && item.exclusion_reason === TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable);
}

/** The quantity the field starts from: empty while an equipped surface waits for its first entry. */
export function reviewQuantityInput(item: TakeoffJobItem) {
  return requiresEquippedSurface(item) && !item.rule_results?.some(entry => entry.code === "AREA_EQUIPPED_ENTERED")
    ? "" : quantityInput(item.quantity);
}

/** A typed quantity: a positive number, with a comma or a dot. */
export function parseQuantity(text: string) {
  const value = Number(text.trim().replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) / 1000 : null;
}

/**
 * Where a line to review stands, in a word and its sign: rejected by the apply guard (blocking), or to look at —
 * a line that arrived excluded to include, an hypothesis, an uncertain reading (proposed).
 */
export function targetedLineState(line: TargetedLine): { word: string; sign: StateSignKind } {
  if (line.tier === "rejected") return { word: "Rejetée", sign: "blocking" };
  if (line.arrival) return { word: "À inclure", sign: "proposed" };
  if (isUndecidedHypothesis(line.item)) return { word: "Hypothèse", sign: "proposed" };
  return { word: "Incertaine", sign: "proposed" };
}

/**
 * The address with other parameters, in place: no navigation, nothing read again. The history state stays the
 * router's own, so the router takes no part (with another state it would restore the page, and drop a navigation
 * under way); a browser that refuses (too many writes in a row) leaves the address as it was.
 */
export function replaceAddress(change: (params: URLSearchParams) => URLSearchParams, pathname = window.location.pathname) {
  // Scheduled on this page and run after a navigation away: the next page's address is not this page's.
  if (window.location.pathname !== pathname) return;
  const query = change(new URLSearchParams(window.location.search)).toString();
  const next = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
  if (next === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  try {
    window.history.replaceState(window.history.state, "", next);
  } catch {
    // The address is a convenience: the page holds the filters and the line.
  }
}
