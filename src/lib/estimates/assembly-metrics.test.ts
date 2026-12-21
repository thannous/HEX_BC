import { expect, it } from "vitest";
import { computeAssemblyMetrics } from "./assembly-metrics";

it("costs a fictional DN50 by line, separating the quantity, total hours and both factors", () => {
  const tube = { cost_type: "material" as const, default_quantity: 1, unit_cost_ht_cents: 1000,
    h_mo: 0.3, k_fo: 1.15, k_mo: 1, labor_role_id: "pose" };
  const fitting = { ...tube, default_quantity: 0.2, unit_cost_ht_cents: 500, h_mo: 0.04, k_fo: 1.02, k_mo: 1.25 };
  const cost = (rate: number, line = fitting) =>
    computeAssemblyMetrics([tube, line], new Map([["pose", rate]]));
  // 11.50 + 12.00 for the tube, 1.02 + 2.00 for the fitting.
  expect(cost(4000).directCostCents).toBe(2652);
  expect(cost(4000).laborHours).toBeCloseTo(0.34);
  expect(cost(5000).directCostCents).toBe(3002);
  expect(cost(4000, { ...fitting, k_mo: 1 }).directCostCents).toBe(2612);
  expect(cost(4000, { ...fitting, default_quantity: 0.4, h_mo: 0.08 }).directCostCents).toBe(2954);
});
