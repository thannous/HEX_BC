import type { Study, StudyPlan } from "./study";
import type { Card } from "./contract";

// Offsets refer to the full, fingerprinted report, including cards outside the first page.
export type PriceGroup = "quantified" | "zero";
export type ReviewGroup = "overview" | PriceGroup | "estimated" | "unknown" | "information";
export type ReviewCoverage = {
  plans?: StudyPlan[];
  excluded: string[];
  unread: string[];
  dpgf?: { options: { id: string; label: string }[]; selected?: string; explicit: boolean;
    status: "unread" | "partial" | "compared"; reason?: string };
};

export function dpgfSummary(dpgf: ReviewCoverage["dpgf"]) {
  const source = dpgf?.options.find(o => o.id === dpgf.selected);
  const label = dpgf?.status === "compared" ? "DPGF comparée" :
    dpgf?.status === "partial" ? "DPGF partiellement comparée" : "DPGF non contrôlée";
  return [label, source?.label, dpgf?.reason].filter(Boolean).join(" · ");
}
export type BeforeSendDetails = ReviewCoverage & {
  study?: Study;
  groups: Record<ReviewGroup, { start: number; count: number }>;
  largest?: number;
  pairs: number;
};

const rank = { alerte: 0, controle: 1, info: 2 };
const bySeverity = (a: Card, b: Card) => rank[a.niveau] - rank[b.niveau] ||
  (b.impactHtCentimes ?? -1) - (a.impactHtCentimes ?? -1);

export function groupObservations(cards: Card[], prices: Map<Card, PriceGroup>, local: boolean) {
  const grouped = Map.groupBy(cards, card => prices.get(card) ?? (card.niveau === "info" ? "information"
    : card.impactHtCentimes != null ? "estimated" : "unknown"));
  const estimated = grouped.get("estimated") ?? [];
  estimated.sort((a, b) => b.impactHtCentimes! - a.impactHtCentimes! || bySeverity(a, b));
  const unknown = (grouped.get("unknown") ?? []).sort(bySeverity);
  const information = grouped.get("information") ?? [];
  const quantified = grouped.get("quantified") ?? [];
  const zero = grouped.get("zero") ?? [];
  // Keep the tool's severity order for the other checks. Only the editor offers group navigation.
  const rest = [...estimated, ...unknown, ...information];
  const all = [...quantified, ...(local ? rest : rest.sort(bySeverity)), ...zero];
  const groups = {
    overview: { start: 0, count: all.length - zero.length },
    quantified: { start: 0, count: quantified.length },
    estimated: { start: quantified.length, count: estimated.length },
    unknown: { start: quantified.length + estimated.length, count: unknown.length },
    information: { start: all.length - zero.length - information.length, count: information.length },
    zero: { start: all.length - zero.length, count: zero.length },
  };
  return { all, groups, largest: estimated[0]?.impactHtCentimes };
}
