import type { ItemTableResponseLine } from "./item-table-contracts";
import { detectDrawingKind, drawingLabels, isSupportingView, type DrawingKind } from "./drawing-view";
import { isTakeoffCountUnit, toUnitToken } from "./units";

type Reading = ItemTableResponseLine["readings"][number];
type Answer = NonNullable<Reading["answer"]>;
type ComparisonReading = Pick<Reading, "planName"> & {
  answer: Pick<Answer, "outcome" | "drawingPages" | "uncertainty" | "quantity" | "candidate" | "reasonCode"> & {
    observations: Pick<Answer["observations"][number], "page" | "evidence" | "role" | "quantity" | "unit">[];
  } | null;
};

function countUnit(unit: string) {
  if (!isTakeoffCountUnit(unit)) return null;
  const token = toUnitToken(unit);
  return token === "lot" ? "lot" : ["ens", "ensemble"].includes(token) ? "ensemble" : "pièce";
}

// Compare original readings of the same requested item, never the member's retained quantities.
// The two drawings may cover different zones. These indications are for review only.
export function compareItemViews(readings: ComparisonReading[]) {
  if (readings.length < 2 && !readings[0]?.answer?.drawingPages?.length) return null;
  const sources = readings.flatMap(({ planName, answer }) => {
    if (!answer || answer.uncertainty?.planUnavailable) return [];
    const reasons = answer.uncertainty?.reasons.filter(row => row.by === "worker").map(row => row.code) ?? [];
    const has = (code: string) => answer.reasonCode === code || reasons.includes(code);
    const fallback = has("SCHEMATIC_REFERENCE") ? "synoptique" : has("SECTION_REFERENCE") ? "coupe"
      : has("MIXED_VIEWS") ? "mixte" : detectDrawingKind(planName);
    const byPage = new Map<number, DrawingKind | undefined>(answer.drawingPages?.map(row => [row.page, row.kind]));
    const roles = new Set(byPage.values());
    if (!roles.size) roles.add(fallback);
    return [...roles].flatMap(kind => {
      const observations = answer.observations.filter(o => {
        if (byPage.size && (o.page === null || byPage.get(o.page) !== kind)) return false;
        return o.role !== "alternative" || isSupportingView(kind);
      });
      const inMixed = roles.size > 1;
      // Do not add a quantity across control pages. Only show an isolated reading on a secondary view.
      const one = observations.length === 1 ? observations[0] : null;
      const figure = !inMixed ? answer.quantity ?? answer.candidate
        : one ? { quantity: one.quantity, unit: one.unit } : null;
      const diameters = new Set(observations.flatMap(o =>
        [...(o.evidence ?? "").matchAll(/\bDN\s*[:=]?\s*(\d{1,4})\b/gi)].map(match => match[1])));
      const diameter = diameters.size === 1 ? [...diameters][0] : null;
      const pages = [...new Set(observations.flatMap(row => row.page ?? []))];
      const present = observations.length > 0 || answer.drawingPages?.some(row => row.kind === kind && row.observed);
      const missing = answer.outcome === "not_found" || (inMixed && !present && answer.outcome === "measured");
      const text = [kind && drawingLabels[kind], planName, pages.length && "p. " + pages.join(", "),
        figure ? figure.quantity + " " + figure.unit : missing ? "non repéré" : "à vérifier",
        diameter && "DN " + diameter].filter(Boolean).join(" · ");
      return [{ kind, text, figure, diameter, missing }];
    });
  });
  const primary = sources.filter(row => row.kind === "implantation" || (!row.kind && row.figure));
  const controls = sources.filter(row => isSupportingView(row.kind));
  if (!primary.length || !controls.length) return null;
  const differences = new Set<string>();
  for (const a of primary) for (const b of controls) {
    if ((a.missing && (b.figure || b.diameter)) || (b.missing && (a.figure || a.diameter))) differences.add("Poste repéré sur une seule vue");
    if (a.diameter && b.diameter && a.diameter !== b.diameter) differences.add("DN différents");
    if (a.figure && b.figure && a.figure.quantity !== b.figure.quantity &&
      countUnit(a.figure.unit) && countUnit(a.figure.unit) === countUnit(b.figure.unit)) differences.add("Comptages différents");
  }
  if (!differences.size && !controls.some(row => row.figure || row.diameter)) return null;
  return { differences: [...differences], evidence: [...primary, ...controls].map(row => row.text) };
}
