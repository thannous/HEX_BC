import useSWR from "swr";
import { fetchEstimateAssembly, type EstimateAssemblyDetail, type EstimateAssemblyLaborRole } from "@/lib/estimates/assemblies-client";
import { assemblyCostPreview } from "./assembly-cost-preview";
import { toDraftItems } from "./assembly-editor-draft";

// The library stores reference hours only. Load each distinct child once, up to
// the two permitted levels. A missing child must never be counted as zero hours.
async function loadChildren(ids: string[]) {
  const children = new Map<string, EstimateAssemblyDetail>();
  let level = ids;
  for (let depth = 0; depth < 2 && level.length; depth++) {
    const rows = await Promise.all(level.map(id => fetchEstimateAssembly(id)));
    for (const row of rows) children.set(row.id, row);
    level = Array.from(new Set(rows.flatMap(row =>
      (row.members ?? []).map(m => m.child_assembly_id).filter(id => !children.has(id)))));
  }
  return children;
}

export function useAssemblyKitTimes(ids: string[], version: string | undefined, roles: EstimateAssemblyLaborRole[]) {
  const unique = Array.from(new Set(ids.filter(Boolean))).sort();
  const { data, error, isLoading } = useSWR(unique.length ? ["assembly-kit-times", unique, version] : null,
    () => loadChildren(unique), { shouldRetryOnError: false, revalidateOnMount: true });

  function resolve(id: string, quantity: number, depth = 1): KitTime | null {
    const row = data?.get(id);
    if (!row || error || depth > 2 || quantity <= 0 || (!row.items.length && !row.members?.length)) return null;
    const preview = assemblyCostPreview(toDraftItems(row), roles, []);
    let reference = preview.lines.reduce((sum, line) => sum + line.hours, 0);
    let adjusted = preview.adjustedHours;
    let missingHours = preview.incompleteTime;
    let missingPrice = preview.incompleteFO;
    let missingRate = preview.missingTrades > 0;
    for (const child of row.members ?? []) {
      const nested = resolve(child.child_assembly_id, child.quantity, depth + 1);
      if (!nested) return null;
      reference += nested.reference;
      adjusted += nested.adjusted;
      missingHours ||= nested.missingHours;
      missingPrice ||= nested.missingPrice;
      missingRate ||= nested.missingRate;
    }
    return { directCostCents: row.directCostCents, reference: reference * quantity, adjusted: adjusted * quantity, missingHours, missingPrice, missingRate,
      incomplete: missingHours || missingPrice || missingRate };
  }
  return { resolve, isLoading };
}

export type KitTime = { directCostCents?: number; reference: number; adjusted: number; missingHours: boolean; missingPrice: boolean; missingRate: boolean; incomplete: boolean };
