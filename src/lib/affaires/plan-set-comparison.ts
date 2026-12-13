import Decimal from "decimal.js";
import { z } from "zod";

import { parseDecimalFactor, roundCentsByParsedFactor } from "@/lib/estimate-decimal-cents";
import { MAX_CENTS } from "@/lib/money";
import { readPlanFilenameMatchKeys } from "@/lib/takeoff/plan-revision-identity";

const uuid = z.uuid();
const page = z.strictObject({ fileId: uuid, page: z.number().int().min(1) });
const point = z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
const label = (max: number) => z.string().trim().min(1).max(max);
export const MAX_PLAN_COMPARISON_POSTS = 200;
const OuvrageDecimal = Decimal.clone({ precision: 40 });

const proofSchema = z.strictObject({
  before: page.nullable(),
  after: page,
  anchors: z.tuple([point, point, point, point]).nullable(),
});
const rowFields = {
  id: uuid,
  quantity: z.number().min(0).max(999_999_999.999).refine(qty => Number(qty.toFixed(3)) === qty),
  proof: proofSchema,
  decision: z.enum(["pending", "retained", "excluded"]),
};
const row = z.discriminatedUnion("kind", [
  z.strictObject({ ...rowFields, kind: z.literal("existing") }),
  z.strictObject({ ...rowFields, kind: z.literal("new"), title: label(180), unit: label(24) }),
]);
export const planComparisonDraftSchema = z.strictObject({
  partial: z.boolean(),
  referenceConfirmed: z.boolean(),
  pairings: z.array(z.strictObject({ beforeId: uuid, afterId: uuid.nullable() })).max(500),
  rows: z.array(row).max(MAX_PLAN_COMPARISON_POSTS),
});
export const planComparisonSelectionSchema = z.strictObject({
  estimateId: uuid,
  referenceId: uuid,
  revisedId: uuid,
  referenceFileId: uuid.optional(),
  revisedFileId: uuid.optional(),
}).refine(selection => selection.referenceId === selection.revisedId
  ? Boolean(selection.referenceFileId && selection.revisedFileId && selection.referenceFileId !== selection.revisedFileId)
  : !selection.referenceFileId && !selection.revisedFileId);
export const planComparisonSaveSchema = z.strictObject({
  selection: planComparisonSelectionSchema,
  sourceKey: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().nonnegative().max(2_147_483_646),
  draft: planComparisonDraftSchema,
});

export type ComparisonSelection = z.infer<typeof planComparisonSelectionSchema>;
export type ComparisonDraft = z.infer<typeof planComparisonDraftSchema>;
export type ComparisonRow = z.infer<typeof row>;
export type ComparisonProof = z.infer<typeof proofSchema>;
export type ComparisonAnchors = NonNullable<ComparisonProof["anchors"]>;
export type ComparisonFile = { id: string; setId: string; name: string; hash: string | null; pages: number | null };
export type ComparisonEstimateLine = {
  id: string;
  title: string;
  unit: string;
  quantity: number;
  priceCents: number | null;
  referenceGrossCents?: number;
  referenceSource?: string;
};

type CandidateGroup = { revisedIds: string[]; references: number };
type CandidateIndex = Map<string, CandidateGroup>;

function addCandidate(index: CandidateIndex, key: string | null, id: string) {
  if (!key) return;
  const group = index.get(key);
  if (group) group.revisedIds.push(id);
  else index.set(key, { revisedIds: [id], references: 0 });
}

/** Match only unambiguous candidates on both sides. A collision remains for the chiffreur to resolve. */
export function suggestPlanPairs(before: ComparisonFile[], after: ComparisonFile[]) {
  const byHash: CandidateIndex = new Map();
  const byNumber: CandidateIndex = new Map();
  const byName: CandidateIndex = new Map();
  const unnumberedByName: CandidateIndex = new Map();
  for (const file of after) {
    const { name, number } = readPlanFilenameMatchKeys(file.name);
    addCandidate(byHash, file.hash, file.id);
    addCandidate(byName, name, file.id);
    if (number) addCandidate(byNumber, number, file.id);
    else addCandidate(unnumberedByName, name, file.id);
  }

  const proposals: { beforeId: string; afterId: string }[] = [];
  for (const file of before) {
    const sameBytes = file.hash && byHash.get(file.hash);
    let primary: CandidateGroup | undefined;
    let fallback: CandidateGroup | undefined;
    if (sameBytes) {
      primary = sameBytes;
    } else {
      const { name, number } = readPlanFilenameMatchKeys(file.name);
      // Two numbered sheets match by number. If either is unnumbered, compare their normalized names.
      primary = number ? byNumber.get(number) : byName.get(name);
      if (number) fallback = unnumberedByName.get(name);
    }
    if (primary) primary.references++;
    if (fallback) fallback.references++;
    const only = primary ?? fallback;
    if (only?.revisedIds.length === 1 && !(primary && fallback)) {
      proposals.push({ beforeId: file.id, afterId: only.revisedIds[0] });
    }
  }

  // Count every claimant, including ambiguous references, without traversing a large collision group for each.
  const claims = new Map<string, number>();
  for (const index of [byHash, byNumber, byName, unnumberedByName]) {
    for (const { revisedIds, references } of index.values()) {
      if (!references) continue;
      for (const id of revisedIds) claims.set(id, (claims.get(id) ?? 0) + references);
    }
  }
  return proposals.filter(pair => claims.get(pair.afterId) === 1);
}

export function comparisonDraftError(
  draft: ComparisonDraft, before: ComparisonFile[], after: ComparisonFile[], estimateLines: ComparisonEstimateLine[],
  fixedPair = false,
) {
  if (new Set(draft.rows.map(row => row.id)).size !== draft.rows.length) return "Un poste figure plusieurs fois.";
  if (new Set(draft.pairings.map(pair => pair.beforeId)).size !== draft.pairings.length) return "Une feuille de référence est associée plusieurs fois.";
  const paired = draft.pairings.flatMap(pair => pair.afterId ?? []);
  if (new Set(paired).size !== paired.length) return "Une feuille révisée est associée plusieurs fois.";
  const beforeById = new Map(before.map(file => [file.id, file]));
  const afterById = new Map(after.map(file => [file.id, file]));
  if (draft.pairings.some(pair => !beforeById.has(pair.beforeId) || (pair.afterId && !afterById.has(pair.afterId)))) {
    return "Une feuille rapprochée n’appartient plus aux jeux choisis.";
  }
  if (fixedPair && draft.pairings.some(pair => pair.afterId !== after[0]?.id)) {
    return "Les deux indices choisis restent associés pour cette comparaison.";
  }
  if (draft.rows.length && !draft.referenceConfirmed) return "Confirmez les plans de référence du devis accepté.";
  const estimateIds = new Set(estimateLines.map(line => line.id));
  const pageExists = (file: ComparisonFile | undefined, page: number) => file && (file.pages === null || page <= file.pages);
  for (const row of draft.rows) {
    const { proof } = row;
    if (!pageExists(afterById.get(proof.after.fileId), proof.after.page)
      || (proof.before && !pageExists(beforeById.get(proof.before.fileId), proof.before.page))) {
      return "Une page justificative n’est plus disponible dans les jeux choisis.";
    }
    if (row.kind === "existing" && (!proof.before || !estimateIds.has(row.id))) {
      return "Un poste du devis doit être lié à une feuille sur chacun des deux jeux.";
    }
    if (fixedPair && !proof.before) return "Indiquez les deux pages justificatives pour cet écart.";
    if (fixedPair && proof.anchors) {
      const [oldA, newA, oldB, newB] = proof.anchors;
      if ((oldA.x === oldB.x && oldA.y === oldB.y) || (newA.x === newB.x && newA.y === newB.y)) {
        return "Les deux repères de calage doivent être distincts sur chaque page.";
      }
    }
    if (row.kind === "new" && row.quantity <= 0) return "Renseignez une quantité positive pour le poste ajouté.";
  }
  return null;
}

export function comparisonAmounts(row: ComparisonRow, line: ComparisonEstimateLine | undefined) {
  const before = row.kind === "existing" ? line?.quantity ?? null : 0;
  const delta = before === null ? null : Number((row.quantity - before).toFixed(3));
  if (before && line?.referenceGrossCents !== undefined) {
    // Ouvrages have a sold gross, without a stored unit price. Round the prorated
    // total once so that removing the whole ouvrage reverses its exact amount.
    const gross = line.referenceGrossCents;
    const updated = new OuvrageDecimal(gross).mul(row.quantity).div(before).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
    return { before, delta, impact: updated > MAX_CENTS ? null : updated - gross };
  }
  const price = row.kind === "existing" ? line?.priceCents : null;
  if (before === null || price == null) return { before, delta, impact: null };
  const initial = roundCentsByParsedFactor(price, parseDecimalFactor(before));
  const updated = roundCentsByParsedFactor(price, parseDecimalFactor(row.quantity));
  return { before, delta, impact: initial.isCapped || updated.isCapped ? null : updated.cents - initial.cents };
}

export function comparisonTotals(rows: ComparisonRow[], lines: Map<string, ComparisonEstimateLine>) {
  let plus = 0, minus = 0, review = 0, unpriced = 0;
  for (const row of rows) {
    if (row.decision === "excluded") continue;
    const { impact } = comparisonAmounts(row, lines.get(row.id));
    if (row.decision === "pending") review++;
    if (impact === null) unpriced++;
    else if (row.decision === "retained") {
      plus += Math.max(0, impact);
      minus += Math.min(0, impact);
    }
  }
  return { plus, minus, net: plus + minus, review, unpriced };
}
