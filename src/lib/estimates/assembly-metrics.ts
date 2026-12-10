import type { CreateEstimateAssemblyInput } from "@/lib/estimates/schemas";

type AssemblyItem = CreateEstimateAssemblyInput["items"][number];
/** The fields the metrics read; a whole line of an ouvrage is accepted too. */
type MetricsItem = Partial<AssemblyItem> &
  Pick<AssemblyItem, "default_quantity" | "unit_cost_ht_cents" | "cost_type" | "h_mo" | "k_fo" | "k_mo" | "labor_role_id">;

/**
 * The direct cost (cents) and labour hours of an ouvrage's lines, as the library stores them (ds_cents,
 * avg_time_hours). Without database access: the size variants' grid shows each kit's cost with it before creation.
 */
export function computeAssemblyMetrics(
  items: ReadonlyArray<MetricsItem>,
  laborRatesById: ReadonlyMap<string, number> = new Map()
) {
  let directCostCents = 0;
  let laborHours = 0;

  items.forEach((item) => {
    const quantity = Math.max(item.default_quantity ?? 0, 0);
    const unitCostCents = Math.max(item.unit_cost_ht_cents ?? 0, 0);
    const isLabor = (item.cost_type ?? "material") === "labor";
    const itemLaborHours = Math.max(
      item.h_mo ?? (isLabor ? quantity : 0),
      0
    );
    const supplyCostCents = isLabor
      ? 0
      : quantity * unitCostCents * Math.max(item.k_fo ?? 1, 0);
    const selectedLaborRate = item.labor_role_id
      ? laborRatesById.get(item.labor_role_id)
      : undefined;
    const laborRateCents =
      selectedLaborRate !== undefined
        ? selectedLaborRate
        : isLabor
          ? unitCostCents
          : 0;
    const laborCostCents =
      itemLaborHours * laborRateCents * Math.max(item.k_mo ?? 1, 0);

    directCostCents += Math.round(supplyCostCents + laborCostCents);
    laborHours += itemLaborHours;
  });

  return {
    directCostCents,
    laborHours: laborHours > 0 ? laborHours : null,
  };
}
