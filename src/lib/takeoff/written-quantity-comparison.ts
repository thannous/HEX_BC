import type { ItemTableResponseLine } from "./item-table-contracts";
import { isSupportingView } from "./drawing-view";
import { checkUnit, writtenMethod } from "./written-quantity";
import { isTakeoffCountUnit } from "./units";
import { formatItemPercent, formatItemQuantity } from "./item-table-labels";

type Reading = ItemTableResponseLine["readings"][number];
type Answer = NonNullable<Reading["answer"]>;
type Observation = Answer["observations"][number];
type Figure = { quantity: number; unit: string };
export type QuantityProof = Figure & {
  planKey: string; planName: string; jobId: string; answerId: string; page: number | null;
  observationId: string | null; evidence: string | null; method: string; basis?: string; control: boolean;
};
type Amount = Figure & { sources: QuantityProof[] };
export type QuantityCheck = {
  written: QuantityProof[]; drawing: QuantityProof[];
  printed: Amount | null; measured: Amount | null;
  gap: (Figure & { percent: number | null }) | null;
  label: string; caution: string | null; planKey: string; page: number | null;
};

const thousandths = (quantity: number) => Math.round(quantity * 1000);
const unique = <T,>(values: T[]) => new Set(values).size === 1;
function amount(sources: QuantityProof[], sum: boolean): Amount | null {
  if (!sources.length || !unique(sources.map(s => checkUnit(s.unit)))) return null;
  // Repeated labels describe the same amount. Never add two printed totals.
  if (!sum && !unique(sources.map(s => thousandths(s.quantity)))) return null;
  const quantity = sum ? sources.reduce((n, s) => n + thousandths(s.quantity), 0) / 1000 : sources[0].quantity;
  return { quantity, unit: sources[0].unit, sources };
}

function proof(reading: Reading, answer: Answer, row: Observation, control: boolean): QuantityProof {
  const live = row.row?.isVerified ? row.row : row;
  return { planKey: reading.planKey, planName: reading.planName, jobId: answer.jobId, answerId: answer.answerId,
    page: row.page, observationId: row.observationId, evidence: row.evidence, basis: row.measurementBasis,
    method: row.method ?? "", quantity: live.quantity, unit: live.unit, control };
}

function collect(reading: Reading, marksCurrent: boolean) {
  const answer = reading.answer;
  if (!answer?.compareWritten || answer.uncertainty?.planUnavailable || reading.decision?.kind === "set_aside") return null;
  const roles = new Map(answer.drawingPages?.map(p => [p.page, p.kind]));
  const written: QuantityProof[] = [], drawing: QuantityProof[] = [], vectors: QuantityProof[] = [];
  const reasons = new Set(answer.uncertainty?.reasons.map(r => r.code));
  if (answer.reasonCode) reasons.add(answer.reasonCode);
  const weak = answer.observations.some(row => row.lowConfidence || row.row?.isExcluded
    || !row.evidence?.trim() || row.quantity <= 0 || (isTakeoffCountUnit(row.unit) && !Number.isInteger(row.quantity)));
  let unreliable = false;
  for (const row of answer.observations) {
    if (row.row?.isExcluded) continue;
    const kind = row.page === null ? undefined : roles.get(row.page);
    const control = isSupportingView(kind) && !(kind === "mixte" && row.method === "scaled_measure" && /^Vue \d+ · /.test(row.evidence ?? ""));
    if (writtenMethod(row.method)) written.push(proof(reading, answer, row, control));
    else if (!control && row.role !== "alternative") {
      if (row.method === "vector_reading") vectors.push(proof(reading, answer, row, false));
      if (row.method === "scaled_measure" || row.method === "symbol_count") {
        if ((row.method === "symbol_count") !== isTakeoffCountUnit(row.unit)) unreliable = true;
        drawing.push(proof(reading, answer, row, false));
      }
    }
  }
  // A verified count supersedes automatic symbols. Never add the vector trace to a measurement of the same run.
  const marks = reading.verifiedMarks;
  if (marksCurrent && marks?.verified && marks.counted && marks.quantity != null && marks.unit && marks.pages.length === 1
    && !isSupportingView(roles.get(marks.pages[0]))) {
    drawing.splice(0, drawing.length, { planKey: reading.planKey, planName: reading.planName, jobId: answer.jobId,
      answerId: answer.answerId, page: marks.pages[0], observationId: null, evidence: "Repères vérifiés",
      method: "verified_count", quantity: marks.quantity, unit: marks.unit, control: false });
  } else {
    if (marks?.verified && marks.counted) unreliable = true;
    if (!drawing.length && vectors.length) drawing.push(...vectors);
    if (["UNIT_OR_BASIS_UNCLEAR", "READINGS_DISAGREE", "QUALIFIER_UNREADABLE", "OTHER", "DUPLICATE_READING", "MIXED_VIEWS", "SCALE_UNKNOWN", "UNIT_MISMATCH", "BASIS_MISMATCH", "BASIS_UNSTATED",
      "QUANTITY_OUT_OF_RANGE", "ESTIMATE", "NON_INTEGER_COUNT", "VECTOR_ONLY", "SAME_OBJECT_UNCLEAR",
      "CANDIDATE_PARTIAL", "FIGURE_UNUSABLE", "PARTIAL_QUANTITY"].some(code => reasons.has(code))) unreliable = true;
    if (drawing.length) {
      // Sum only distinct observations whose total the worker independently admits on this sheet.
      const total = answer.quantity ?? answer.candidate;
      const measured = amount(drawing, true);
      if (!total || !measured || !unique(drawing.map(s => s.method))
        || new Set(drawing.map(s => s.page + "/" + s.evidence?.trim().toLowerCase())).size !== drawing.length
        || checkUnit(total.unit) !== checkUnit(measured.unit) || thousandths(total.quantity) !== thousandths(measured.quantity)) unreliable = true;
    }
  }
  const partial = Boolean(weak || answer.anomalies.length || answer.unreadablePages.length || answer.uncertainty?.partial || reading.attempt?.unit === "running"
    || reading.attempt?.unit === "queued");
  // The worker deliberately holds a double reading for review. A model ambiguity (including
  // uncertain containment) has no such guarantee. Do not prefill in that case, even for equal values.
  const ambiguities = answer.uncertainty?.reasons.filter(r => r.code === "AMBIGUOUS_INDICATION");
  const verifySource = reasons.has("AMBIGUOUS_INDICATION")
    && (!ambiguities?.length || ambiguities.some(r => r.by !== "worker"));
  return { reading, written, drawing, unreliable, partial, verifySource, verifyOutline: answer.verifyOutline };
}

export function describeWrittenGap(gap: NonNullable<QuantityCheck["gap"]>) {
  return (gap.quantity > 0 ? "+" : "") + formatItemQuantity(gap.quantity, gap.unit)
    + (gap.percent === null ? "" : " (" + formatItemPercent(gap.percent) + ")");
}

// Reconcile separate sheets independently. A page amount must never prefill a plan total.
type Group = NonNullable<ReturnType<typeof collect>>;
function bySheet(group: Group): Array<Group & { page: number | null }> {
  const pages = new Set(group.drawing.map(s => s.page));
  if (pages.size < 2 || pages.has(null)) return [{ ...group, page: null }];
  const parts = new Map<number | null, Group & { page: number | null }>();
  for (const kind of ["written", "drawing"] as const) for (const source of group[kind]) {
    const page = source.page;
    let part = parts.get(page);
    if (!part) {
      part = { ...group, page, written: [], drawing: [] };
      parts.set(page, part);
    }
    part[kind].push(source);
  }
  return [...parts.values()];
}

// Each reading belongs to one sealed plan revision. A unique written-only source may corroborate
// another plan, never supply a second measurement. Ambiguous scopes have no synthetic total.
export function writtenQuantityChecks(line: Pick<ItemTableResponseLine, "readings" | "expectedUnit">,
  marksPlan?: string | null): QuantityCheck[] {
  const groups = line.readings.flatMap(reading => {
    const group = collect(reading, marksPlan === undefined || reading.planKey === marksPlan);
    return group ? [group] : [];
  });
  const singleWritten = groups.filter(g => g.written.length);
  const singleDrawing = groups.filter(g => g.drawing.length);
  const linked = singleWritten.length === 1 && singleDrawing.length === 1 && singleWritten[0] !== singleDrawing[0];
  const pair = linked && unique(singleDrawing[0].drawing.map(s => s.page));
  return groups.flatMap(bySheet).flatMap(group => {
    if (pair && group.reading === singleWritten[0].reading) return [];
    const other = pair && group.reading === singleDrawing[0].reading ? singleWritten[0] : group;
    const written = other.written, drawing = group.drawing;
    if (!written.length && !drawing.length && groups.length > 1) return [];
    const printed = amount(written, false);
    const measured = group.unreliable ? null : amount(drawing, true);
    const sources = [...written, ...drawing];
    const units = sources.map(s => checkUnit(s.unit));
    if (line.expectedUnit) units.push(checkUnit(line.expectedUnit));
    const bases = sources.flatMap(s => s.basis?.trim() ? [s.basis.trim().toLowerCase()] : []);
    let gap: QuantityCheck["gap"] = null;
    let label: string;
    if (!written.length) label = drawing.length ? "Quantité écrite non trouvée" : "Aucun relevé comparable";
    else if (!drawing.length) label = "Relevé sur plan manquant";
    else if (units.includes(null) || !unique(units)) label = "Unités incompatibles";
    else if (bases.length > 1 && !unique(bases)) label = "Bases de mesure différentes";
    else if (!printed) label = "Plusieurs quantités écrites à départager";
    else if (!measured || group.partial || other.partial || sources.some(s => !s.page)) label = "Relevé à vérifier";
    else {
      const quantity = (thousandths(measured.quantity) - thousandths(printed.quantity)) / 1000;
      gap = { quantity, unit: measured.unit, percent: printed.quantity ? quantity / printed.quantity * 100 : null };
      label = quantity === 0 ? "Même quantité" : "Écart " + describeWrittenGap(gap);
    }
    const cross = sources.length > 1 && !unique(sources.map(s => s.planKey + "/" + s.page));
    const caution = group.verifyOutline || other.verifyOutline ? "Vérifiez que les deux quantités concernent bien la zone délimitée."
      : group.verifySource || other.verifySource ? "La lecture est ambiguë. Vérifiez les deux sources avant de saisir la quantité."
      : group.page !== null ? "Contrôle de cette page uniquement. Vérifiez le total du plan."
      : drawing.some(s => s.method === "verified_count") ? "Utilisez la validation des repères vérifiés."
      : cross ? "Sources distinctes. Vérifiez que les repères et le périmètre correspondent."
      : written.some(s => s.control) ? "Référence de contrôle uniquement." : null;
    return [{ written, drawing, printed, measured, gap, label, caution, page: group.page, planKey: group.reading.planKey }];
  });
}
