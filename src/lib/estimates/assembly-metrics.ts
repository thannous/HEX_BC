import { add, decimalFromLiteral, DECIMAL_ZERO, multiply, roundHalfUp } from "@/lib/estimates/engine-v3/decimal";
import type { CreateEstimateAssemblyInput } from "@/lib/estimates/schemas";

type AssemblyItem = CreateEstimateAssemblyInput["items"][number];
/** The fields the metrics read; a whole line of an ouvrage is accepted too. */
type MetricsItem = Partial<AssemblyItem> &
  Pick<AssemblyItem, "default_quantity" | "unit_cost_ht_cents" | "cost_type" | "h_mo" | "k_fo" | "k_mo" | "labor_role_id">;

// Number.MIN_VALUE is written as 5e-324.
const MAX_NUMBER_DECIMAL_SCALE = 324;

function exactCost(quantity: number, unitCostCents: number, coefficient: number) {
  if (quantity === 0 || unitCostCents === 0 || coefficient === 0) return DECIMAL_ZERO;
  return multiply(
    multiply(
      decimalFromLiteral(String(quantity), "quantité", MAX_NUMBER_DECIMAL_SCALE),
      decimalFromLiteral(String(unitCostCents), "coût unitaire", MAX_NUMBER_DECIMAL_SCALE)
    ),
    decimalFromLiteral(String(coefficient), "coefficient", MAX_NUMBER_DECIMAL_SCALE)
  );
}

/**
 * What an ouvrage's lines cost when its recorded direct cost cannot be found back from them: a historic amount, or a
 * rate changed since. Null when the two agree (within a cent of rounding) or when the lines' cost is not known.
 */
export function assemblyCostGap({ directCostCents, lineCostCents }: { directCostCents?: number; lineCostCents?: number | null }) {
  return directCostCents == null || lineCostCents == null || Math.abs(directCostCents - lineCostCents) <= 1 ? null : lineCostCents;
}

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
    const supplyCost = exactCost(isLabor ? 0 : quantity, unitCostCents, Math.max(item.k_fo ?? 1, 0));
    const selectedLaborRate = item.labor_role_id
      ? laborRatesById.get(item.labor_role_id)
      : undefined;
    const laborRateCents =
      selectedLaborRate !== undefined
        ? selectedLaborRate
        : isLabor
          ? unitCostCents
          : 0;
    const laborCost = exactCost(itemLaborHours, laborRateCents, Math.max(item.k_mo ?? 1, 0));

    directCostCents += Number(roundHalfUp(add(supplyCost, laborCost)));
    laborHours += itemLaborHours;
  });

  return {
    directCostCents,
    laborHours: laborHours > 0 ? laborHours : null,
  };
}
