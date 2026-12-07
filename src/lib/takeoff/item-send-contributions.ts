import { upgradeDpgfComposition, type DpgfContribution, type StoredDpgfComposition } from "./dpgf-composition";
import { round4 } from "./dpgf-quantity-policy";
import type { ItemSendDraftLine } from "./item-send-input-facts";

/** What a DPGF line holds of earlier takeoffs of the first format (its stored composition), other than this job's. */
export function storedParts(stored: StoredDpgfComposition, jobId: string): DpgfContribution[] {
  if (stored.version === 2) return stored.contributions.filter((part) => part.job_id !== jobId);
  if (stored.version === 1) return stored.job_id === jobId ? [] : upgradeDpgfComposition(stored, []).contributions;
  return [];
}

/** A deduction follows its measured source while that source still contributes to the base line. */
export function afterGeometryDeductions(line: ItemSendDraftLine, gross: number, groups: DpgfContribution[]) {
  if (!line.geometryDeductions?.length) return gross;
  const taken = new Set<string>();
  let deducted = 0;
  for (const group of groups) {
    let fromGroup = 0;
    for (const entry of line.geometryDeductions) {
      if (entry.job !== group.job_id || taken.has(entry.source) ||
          !(group.item_ids.includes(entry.source) || (entry.observation && group.item_ids.includes(entry.observation)))) continue;
      taken.add(entry.source);
      fromGroup += entry.quantity;
    }
    deducted += Math.min(group.quantity, fromGroup);
  }
  return Math.max(0, round4(gross - deducted));
}
