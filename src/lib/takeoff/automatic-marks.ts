import { z } from "zod";
import { checkUnit } from "./written-quantity";

export const controlMark = z.strictObject({
  tag: z.string().trim().min(1).max(80),
  evidence: z.string().trim().min(1).max(180),
  dn: z.int().positive().nullable(),
  quantity: z.number().positive().nullable(),
  unit: z.string().trim().min(1).max(40).nullable(),
});

const observedPage = z.strictObject({ page: z.int().positive(), reference: z.boolean(), marks: z.array(controlMark) });
export type ObservedPage = z.infer<typeof observedPage>;
type Plan = { request: string; fileId: string; file: string; pages: unknown };
type Match = z.infer<typeof controlMark> & Pick<ObservedPage, "reference" | "page"> & Pick<Plan, "fileId" | "file">;

/** Exact printed identifiers only. Never total across drawings, even when the same identifier is measured twice. */
export function compareAutomaticPlans(plans: Plan[]) {
  const groups = new Map<string, { measured: boolean; marks: Map<string, Match[]> }>();
  const files = new Map<string, Set<string>>();
  for (const { request, fileId, file, pages } of plans) {
    const parsed = z.array(observedPage).safeParse(pages);
    if (!parsed.success) continue;
    const ids = files.get(file) ?? new Set<string>();
    ids.add(fileId);
    files.set(file, ids);
    const group = groups.get(request) ?? { measured: false, marks: new Map<string, Match[]>() };
    groups.set(request, group);
    for (const { page, reference, marks } of parsed.data) {
      if (!reference) group.measured = true;
      for (const mark of marks) {
        const key = mark.tag.normalize("NFKC").toUpperCase().replace(/\s+/gu, "");
        const hits = group.marks.get(key) ?? [];
        hits.push({ ...mark, fileId, file, page, reference });
        group.marks.set(key, hits);
      }
    }
  }
  function sourceLabel({ fileId, file, page }: Match) {
    const ids = files.get(file)!;
    const label = ids.size > 1 ? file + " (document " + ([...ids].indexOf(fileId) + 1) + ")" : file;
    return label + " · p. " + page;
  }
  const checks: { tag: string; reasons: string[]; sources: string[] }[] = [];
  for (const group of groups.values()) {
    if (!group.measured) continue;
    for (const rows of group.marks.values()) {
      const reasons: string[] = [];
      const measured = rows.filter(row => !row.reference);
      if (!measured.length) reasons.push("Repère de référence à retrouver sur le plan");
      if (new Set(measured.map(row => JSON.stringify([row.fileId, row.page]))).size > 1) reasons.push("Double comptage possible");
      if (new Set(rows.flatMap(row => row.dn === null ? [] : [row.dn])).size > 1) reasons.push("DN différents");
      const figures = new Map<string, Set<number>>();
      for (const row of rows) {
        const unit = row.unit && checkUnit(row.unit);
        if (unit && row.quantity !== null) {
          const values = figures.get(unit) ?? new Set<number>();
          values.add(row.quantity);
          figures.set(unit, values);
        }
      }
      if ([...figures.values()].some(values => values.size > 1)) reasons.push("Quantités différentes");
      if (reasons.length) checks.push({ tag: rows[0].tag, reasons, sources: rows.map(row =>
        [sourceLabel(row), row.reference && "référence sans cumul", row.dn && "DN " + row.dn,
          row.quantity && row.unit && row.quantity + " " + row.unit, row.evidence].filter(Boolean).join(" · ")) });
    }
  }
  return checks;
}
