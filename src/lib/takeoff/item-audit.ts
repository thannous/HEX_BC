import { z } from "zod";

import { labelExcerpt } from "./label-excerpt";
import { sameTakeoffDpgfUnit } from "./dpgf-unit";
import type { ItemTableLine } from "./item-table";
import { itemTableSectionTitleSchema } from "./item-table-address-contracts";

export const auditInput = z.strictObject({
  section: z.string().trim().pipe(itemTableSectionTitleSchema).optional().describe("Nom du lot. Sans section, toute l’affaire, même depuis une vue filtrée."),
});

const count = z.int().nonnegative();
export const auditSummary = z.strictObject({
  total: count, sansDpgf: count, ecarts: count, ecartsEnAttente: count, ecartsSansPourcentage: count,
  sansMesure: count, lecturesIncompletes: count, incertains: count, anomalies: count, conflitsUnites: count,
  preuvesIncompletes: count,
  exemplePreuveIncomplete: z.string().nullable(), exempleIncertain: z.string().nullable(),
  exempleAnomalie: z.string().nullable(), exempleConflitUnites: z.string().nullable(),
  plusGrandEcartEnAttente: z.strictObject({ libelle: z.string(), lot: z.string().nullable(), ecartPct: z.number() }).nullable(),
});

export const itemAuditResponse = z.strictObject({
  projectId: z.uuid(), revisionId: z.uuid().nullable(), section: itemTableSectionTitleSchema.nullable(), bilan: auditSummary,
});

type AuditLine = Pick<ItemTableLine, "label" | "sectionPath" | "expectedUnit" | "gap" | "reference" | "state" | "coverage" | "observed" |
  "readings" | "reasons" | "decision" | "verticalPart">;

// The numeric guard may still flag an incompatible pair. As in the table, never display or rank its difference.
export function comparableGap(line: Pick<ItemTableLine, "gap" | "expectedUnit">) {
  return line.gap?.unit != null && !sameTakeoffDpgfUnit(line.gap.unit, line.expectedUnit) ? null : line.gap;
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

export function summarizeItemAudit(lines: readonly AuditLine[]): z.infer<typeof auditSummary> {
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
      largest = { libelle: label(line.label), lot: line.sectionPath.length ? label(line.sectionPath[0]) : null, ecartPct: pct };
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
