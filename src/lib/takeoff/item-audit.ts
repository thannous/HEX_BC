import { z } from "zod";

import { labelExcerpt } from "./label-excerpt";
import { sameTakeoffDpgfUnit } from "./dpgf-unit";
import { itemPartsTotal, type ItemTableLine } from "./item-table";
import { itemTableSectionTitleSchema } from "./item-table-address-contracts";

export const auditInput = z.strictObject({
  section: z.string().trim().pipe(itemTableSectionTitleSchema).optional().describe("Nom du lot. Sans section, toute l’affaire, même depuis une vue filtrée."),
});

const count = z.int().nonnegative();
const quantity = z.number().nullable();
export const itemQuantityFields = {
  unite: z.string().nullable(), uniteMesure: z.string().optional(), uniteRetenu: z.string().optional(),
  dpgf: quantity, mesure: quantity, retenu: quantity, ecart: quantity, ecartPct: quantity,
  dontLiaisonsVerticales: z.number().optional(),
};
const maximum = z.strictObject({ libelle: z.string(), lot: z.string().nullable(), ecartPct: z.number() });

export const auditSummary = z.strictObject({
  total: count, sansDpgf: count, ecarts: count, ecartsEnAttente: count, ecartsSansPourcentage: count,
  sansMesure: count, lecturesIncompletes: count, incertains: count, anomalies: count, conflitsUnites: count,
  preuvesIncompletes: count,
  exemplePreuveIncomplete: z.string().nullable(), exempleIncertain: z.string().nullable(),
  exempleAnomalie: z.string().nullable(), exempleConflitUnites: z.string().nullable(),
  plusGrandEcartEnAttente: z.union([
    maximum,
    maximum.extend({ ...itemQuantityFields, ecartPct: z.number(), poste: z.uuid().optional(),
      quantiteComparee: z.number(), partiel: z.boolean(), retenuPartiel: z.boolean().optional() }),
  ]).nullable(),
});

export const itemAuditResponse = z.strictObject({
  projectId: z.uuid(), revisionId: z.uuid().nullable(), section: itemTableSectionTitleSchema.nullable(), bilan: auditSummary,
});

type AuditLine = Pick<ItemTableLine, "itemId" | "retained" | "label" | "sectionPath" | "expectedUnit" | "gap" | "reference" | "state" | "coverage" | "observed" |
  "readings" | "reasons" | "decision" | "verticalPart">;

// The numeric guard may still flag an incompatible pair. As in the table, never display or rank its difference.
export function comparableGap(line: Pick<ItemTableLine, "gap" | "expectedUnit">) {
  return line.gap?.unit != null && !sameTakeoffDpgfUnit(line.gap.unit, line.expectedUnit) ? null : line.gap;
}

// The difference can include a retained vertical part. Keep the unadjusted reading distinct.
export function itemQuantities(line: Pick<AuditLine, "gap" | "expectedUnit" | "observed" | "retained" | "reference" | "verticalPart">) {
  const gap = comparableGap(line);
  const unit = (value: string) => Array.from(value).slice(0, 32).join("");
  return {
    unite: line.expectedUnit === null ? null : unit(line.expectedUnit),
    ...(line.observed && line.observed.unit !== line.expectedUnit && { uniteMesure: unit(line.observed.unit) }),
    ...(line.retained && line.retained.unit !== line.expectedUnit && { uniteRetenu: unit(line.retained.unit) }),
    dpgf: line.reference?.quantity ?? null, mesure: line.observed?.quantity ?? null, retenu: line.retained?.quantity ?? null,
    ecart: gap?.quantity ?? null, ecartPct: gap?.percent ?? null,
    ...(line.verticalPart?.status === "counted" ? { dontLiaisonsVerticales: line.verticalPart.quantity } : {}),
  };
}

// A proof here is a page behind each measured contribution, regardless of vector geometry.
// A candidate, an alternative or a page on a different plan cannot fill a missing contribution.
function missingPage(line: AuditLine) {
  return line.readings.some(({ answer }) => {
    if (answer?.outcome !== "measured") return false;
    if (answer.anomalies.includes("missing_evidence")) return true;
    const parts = answer.observations.filter(obs => obs.role === "contribution");
    return !parts.length || parts.some(obs => obs.page === null);
  });
}

const label = (value: string) => labelExcerpt(value, 60);

export function auditMaximum(line: Pick<AuditLine, "itemId" | "label" | "sectionPath" | "gap" | "expectedUnit" | "observed" | "retained" | "reference" | "verticalPart" | "decision">) {
  const gap = comparableGap(line);
  if (!line.reference || line.decision !== "pending" || !gap?.requiresReview || gap.percent == null) return null;
  return {
    poste: line.itemId, libelle: labelExcerpt(line.label, 100), lot: line.sectionPath.length ? label(line.sectionPath[0]) : null,
    ...itemQuantities(line), ecartPct: gap.percent, partiel: line.observed?.partial ?? true,
    ...(line.retained && { retenuPartiel: line.retained.partial }),
    // Invert the table's signed difference at its own precision. The reviewed rows can differ from both totals.
    quantiteComparee: itemPartsTotal([line.reference.quantity, gap.quantity]),
  };
}

export function summarizeItemAudit(lines: readonly AuditLine[], detail = false): z.infer<typeof auditSummary> {
  const countIf = (test: (line: AuditLine) => boolean) => lines.filter(test).length;
  const gaps = lines.filter(line => line.gap?.requiresReview);
  const pending = gaps.filter(line => line.decision === "pending");
  const missing = lines.filter(missingPage);
  const uncertain = lines.filter(line => line.state === "uncertain");
  const anomalies = lines.filter(line => line.reasons.some(reason => reason.startsWith("anomaly:")));
  const conflicts = lines.filter(line => (!!line.gap && !comparableGap(line)) || line.reasons.includes("anomaly:unit_mismatch") ||
    line.reasons.includes("unit_conflict") || line.verticalPart?.status === "unit_conflict" || line.verticalPart?.status === "unit_changed");
  const example = (rows: AuditLine[]) => rows.length ? label(rows[0].label) : null;
  let largest: z.infer<typeof auditSummary>["plusGrandEcartEnAttente"] = null;
  for (const line of pending) {
    const pct = comparableGap(line)?.percent;
    if (pct != null && (!largest || Math.abs(pct) > Math.abs(largest.ecartPct))) {
      largest = detail ? auditMaximum(line) : {
        libelle: label(line.label), lot: line.sectionPath.length ? label(line.sectionPath[0]) : null, ecartPct: pct,
      };
    }
  }
  return {
    total: lines.length, sansDpgf: countIf(line => !line.reference),
    ecarts: gaps.length, ecartsEnAttente: pending.length, ecartsSansPourcentage: gaps.filter(line => comparableGap(line)?.percent == null).length,
    sansMesure: countIf(line => !line.readings.some(({ answer }) => answer?.outcome === "measured")),
    lecturesIncompletes: countIf(line => line.coverage.answered < line.coverage.expected || !!line.observed?.partial ||
      line.reasons.includes("unreadable_pages") || line.readings.some(({ answer }) => answer?.uncertainty?.partial === true)),
    incertains: uncertain.length, exempleIncertain: example(uncertain),
    anomalies: anomalies.length, exempleAnomalie: example(anomalies),
    conflitsUnites: conflicts.length, exempleConflitUnites: example(conflicts),
    preuvesIncompletes: missing.length, exemplePreuveIncomplete: example(missing),
    plusGrandEcartEnAttente: largest,
  };
}
