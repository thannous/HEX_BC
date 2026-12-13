import { itemRetainedByPlan } from "@/lib/takeoff/item-table";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";

type Plan = { name: string; index: string | null; generation: string; current: boolean; pages: number[]; pageCount: number | null };
export type Measure = {
  id: string;
  title: string;
  path: string[];
  unit: string;
  quantity: number;
  provisional: boolean;
  revision: string;
  href: string;
  plans: { name: string; index: string | null; quantity: number; unit: string; href: string }[];
  vertical: number | null;
  dpgf?: string;
};

// Use only the table's retained total. Observations, rejected readings, alternatives, DPGF and
// whole-affaire overrides are never added to it. A provisional part is visible but never proposed.
export function retainedMeasure(row: ItemTableResponseLine, input: {
  projectId: string; versionId: string; listRevision: string; plans: Map<string, Plan>;
  register?: { revision: number; stack_revision: number };
}): Measure | null {
  const { projectId, versionId, listRevision } = input;
  const retained = row.retained;
  if (!retained || row.decision === "set_aside") return null;
  const vertical = row.verticalPart;
  const base = { projectId, versionId, itemId: row.itemId };
  const whole = row.wholeEntry?.included || row.entry?.included;
  const parts = itemRetainedByPlan(row);
  let provisional = retained.partial || !["accepted", "entered"].includes(row.decision) ||
    row.entry?.category === "hypothesis" || (!whole && !parts) ||
    Boolean(!whole && vertical?.active && (vertical.status !== "counted" || vertical.leftOut ||
      vertical.registerRevision !== input.register?.revision || vertical.stackRevision !== input.register?.stack_revision));
  const generations: string[] = [];
  const readings = new Map(row.readings.map(reading => [reading.planKey, reading]));
  // A plan without a contribution still establishes coverage. A new copy or selection of
  // pages invalidates that proof even if the remaining quantities did not change.
  for (const reading of row.readings) {
    if (whole || reading.decision?.kind === "set_aside") continue;
    const answer = reading.answer;
    const origin = answer && input.plans.get(answer.answerId);
    generations.push(origin?.generation ?? "");
    if (!answer || !origin?.current || reading.attempt || reading.entry?.category === "hypothesis" ||
        answer.unreadablePages.length || answer.uncertainty?.partial ||
        answer.anomalies.some(a => ["rules_stale", "rule_failed", "unit_mismatch", "hypothesis"].includes(a))) {
      provisional = true;
      continue;
    }
    const searched = new Set(answer.searchedPages);
    if (origin.pages.length ? searched.size !== origin.pages.length || !origin.pages.every(p => searched.has(p))
      : !origin.pageCount || searched.size !== origin.pageCount || [...searched].some(p => p < 1 || p > origin.pageCount!)) provisional = true;
    const used = reading.quantityDecision?.source === "verified_count" ? reading.verifiedMarks?.pages ?? [] :
      answer.observations.filter(o => o.role === "contribution" && !o.row?.isExcluded).map(o => o.page);
    if (!reading.entry && ((answer.outcome === "measured" && !used.length) || used.some(p => !p || !searched.has(p)))) provisional = true;
  }
  const plans = (parts ?? []).map(part => {
    const reading = readings.get(part.planKey)!;
    const answer = reading.answer;
    const origin = answer && input.plans.get(answer.answerId);
    const pages = reading.quantityDecision?.source === "verified_count" ? reading.verifiedMarks?.pages :
      answer?.observations.flatMap(o => o.role === "contribution" && o.page && !o.row?.isExcluded ? [o.page] : []);
    return { name: origin?.name ?? reading.planName, index: origin?.index ?? null, quantity: part.quantity,
      unit: part.unit, href: takeoffItemDetailHref({ ...base, planKey: part.planKey, jobId: answer?.jobId,
        answerId: answer?.answerId, page: pages && new Set(pages).size === 1 ? pages[0] : null }) };
  });
  return { id: row.itemId, title: row.label, path: row.sectionPath, unit: retained.unit, quantity: retained.quantity,
    provisional, plans, href: takeoffItemDetailHref(base), vertical: vertical?.status === "counted" ? vertical.quantity : null,
    revision: JSON.stringify([listRevision, row.targets, generations, retained.source]) };
}
