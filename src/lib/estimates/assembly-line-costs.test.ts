import { expect, it } from "vitest";

import { assemblyLineCosts } from "./assembly-line-costs";
import { assemblyCostGap } from "./assembly-metrics";

const item = (assembly_id: string, over: Partial<Parameters<typeof assemblyLineCosts>[1][number]> = {}) => ({
  assembly_id, default_quantity: 1, unit_cost_ht_cents: 0, cost_type: "material" as const, h_mo: 0, k_fo: 1, k_mo: 1, labor_role_id: null, ...over,
});
const costs = (items: Parameters<typeof assemblyLineCosts>[1], members: Parameters<typeof assemblyLineCosts>[2] = []) =>
  assemblyLineCosts(["kit"], items, members, new Map([["pose", 4000]])).get("kit");

it("finds nothing in the lines of a historic ouvrage recorded at 30 € with two components without price or time (#1588)", () => {
  const cost = costs([item("kit"), item("kit")]);
  expect(cost).toBe(0);
  expect(assemblyCostGap({ directCostCents: 3000, lineCostCents: cost })).toBe(0);
});

it("finds the recorded cost of a complete ouvrage, sub-ouvrage and labour included", () => {
  const cost = costs([
    item("kit", { default_quantity: 2, unit_cost_ht_cents: 1000, k_fo: 1.1, h_mo: 0.5, labor_role_id: "pose" }),
    item("joint", { unit_cost_ht_cents: 333 }),
  ], [{ parent_assembly_id: "kit", child_assembly_id: "joint", quantity: 1.5 }]);
  // 22,00 + 20,00 € for the tube and its labour, 1,5 × 3,33 € for the joint.
  expect(cost).toBe(4700);
  expect(assemblyCostGap({ directCostCents: 4700, lineCostCents: cost })).toBeNull();
});

it("counts a line without a quantity for one, as a quote does: its recorded cost of 0 € is the wrong one", () => {
  const cost = costs([item("kit", { default_quantity: null, unit_cost_ht_cents: 3000 })]);
  expect(assemblyCostGap({ directCostCents: 0, lineCostCents: cost })).toBe(3000);
  expect(assemblyCostGap({ directCostCents: 3000, lineCostCents: cost })).toBeNull();
});

it("says a gap that comes from a sub-ouvrage", () => {
  const cost = costs([item("joint")], [{ parent_assembly_id: "kit", child_assembly_id: "joint", quantity: 2 }]);
  expect(assemblyCostGap({ directCostCents: 6000, lineCostCents: cost })).toBe(0);
});

it("multiplies each line of a sub-ouvrage before rounding it, as a quote does", () => {
  const halfCents = [1, 2, 3].map(() => item("joint", { default_quantity: 0.5, unit_cost_ht_cents: 1 }));
  const cost = costs(halfCents, [{ parent_assembly_id: "kit", child_assembly_id: "joint", quantity: 10 }]);
  expect(cost).toBe(15);
  expect(assemblyCostGap({ directCostCents: 30, lineCostCents: cost })).toBe(15);
});

it("does not take that rounding for a gap: 12 × 5,82 € recorded, 12 × 5,8225 € in the lines", () => {
  const cost = costs([item("pose", { h_mo: 0.145563, labor_role_id: "pose" })], [{ parent_assembly_id: "kit", child_assembly_id: "pose", quantity: 12 }]);
  expect(cost).toBe(6987);
  expect(assemblyCostGap({ directCostCents: 6984, lineCostCents: cost })).toBeNull();
});

it("says nothing where a labour rate cannot be read, nor for a cent of rounding", () => {
  expect(costs([item("kit", { h_mo: 1, labor_role_id: "autre-metreur" })])).toBeNull();
  expect(assemblyCostGap({ directCostCents: 3000, lineCostCents: null })).toBeNull();
  expect(assemblyCostGap({ directCostCents: 3000 })).toBeNull();
  expect(assemblyCostGap({ directCostCents: 3000, lineCostCents: 3001 })).toBeNull();
});
