import { supportQuantities } from "@/lib/estimates/pipe-support";
import { describe, expect, it } from "vitest";
import { createEmptyItem } from "./assembly-editor-draft";
import { applySupport, manualTimeInexact, savedSupport } from "./assembly-support";

const lined = { ...createEmptyItem(1), productId: "lined", laborHours: "0.42", sourceMetadata: { custom: true } };
const insulated = { ...createEmptyItem(2), productId: "cold", laborHoursPerUnit: 0.05 };
const other = createEmptyItem(3);
const point = { key: "fix", childAssemblyId: "support", quantity: "2" };
const second = { key: "other", childAssemblyId: "other", quantity: "15" };
const rows = { lined, insulated, point };
const layout = { spacing: 2.5, tubes: 2, insulated: 25 };

describe("Supportage par mètre", () => {
  it.each([
    [2, 2, 50, 0.25, 0.25, 0.25],
    [2.5, 2, 50, 0.2, 0.2, 0.2],
    [3, 2, 50, 0.167, 0.167, 0.167],
    [2, 1, 75, 0.125, 0.375, 0.5],
    [4, 3, 100, 0, 0.25, 0.083],
    [4, 2, 0, 0.25, 0, 0.125],
    [1.6, 2, 89.2, 0.068, 0.558, 0.313],
  ])("splits one clamp per tube at %s m, %s tubes and %s percent", (spacing, tubes, share, lined, insulated, point) => {
    expect(supportQuantities({ spacing, tubes, insulated: share })).toEqual({ lined, insulated, point });
  });

  it.each([{ spacing: 0 }, { spacing: 1e-10 }, { spacing: Infinity }, { tubes: 1.5 },
    { tubes: 0 }, { insulated: -1 }, { insulated: 101 }, { insulated: NaN }, { insulated: 0.001 }])(
    "rejects invalid parameters and positive quantities that vanish after rounding %o", change => {
      expect(supportQuantities({ ...layout, ...change })).toBeNull();
    },
  );

  it("keeps other costs and manual hours and recomputes the unit time after reordering", () => {
    const after = applySupport([insulated, other, lined], [second, point], "Note libre", rows, layout)!;
    expect(after.items[0]).toMatchObject({ defaultQuantity: "0.1", laborHours: "0.005" });
    expect(after.items[1]).toBe(other);
    expect(after.items[2]).toMatchObject({ defaultQuantity: "0.3", laborHours: "0.42", sourceMetadata: { custom: true } });
    expect(after.members[0]).toBe(second);
    expect(after.members[1].quantity).toBe("0.2");
    expect(after.description).toBe("Note libre");
    expect(savedSupport(after.items[0])).toEqual({ kind: "insulated", child: "support", layout });
    expect(savedSupport({ ...after.items[0], productId: "replacement" })).toBeNull();
    expect(applySupport([lined, insulated], [point], "", { ...rows, insulated: lined }, layout)).toBeNull();
  });

  it("removes stale rates and clears only the support tags on unassigned items", () => {
    const manual = { ...lined, sourceMetadata: { hours_per_unit: 0.5, note: "keep" }, laborHours: "0.1" };
    expect(manualTimeInexact(manual, 0.333)).toBe(true);
    expect(manualTimeInexact(manual, 0.2)).toBe(false);
    const first = applySupport([manual, insulated], [point], "", { ...rows, lined: manual }, layout)!;
    expect(first.items[0].sourceMetadata).not.toHaveProperty("hours_per_unit");
    const third = { ...lined, productId: "third" };
    const next = applySupport([...first.items, third], first.members, "", {
      lined: third, insulated: first.items[1], point: first.members[0],
    }, layout)!;
    expect(next.items[0].sourceMetadata).toEqual({ note: "keep" });
    expect(savedSupport(next.items[2])?.kind).toBe("lined");
  });

  it("omits a zero share and only refreshes the generated text", () => {
    const first = applySupport([lined, insulated], [point], "", rows, layout)!;
    const next = applySupport(first.items, first.members, "Entraxe 2,5 m · 2 tubes par support · 25 % de colliers isolés. Suite.",
      { lined: first.items[0], insulated: first.items[1], point: first.members[0] }, { ...layout, insulated: 100 })!;
    expect(next.items.map(i => i.productId)).toEqual(["cold"]);
    expect(next.description).toBe("Entraxe 2,5 m · 2 tubes par support · 100 % de colliers isolés. Suite.");
    const single = { insulated: next.items[0], point: next.members[0] };
    expect(applySupport(next.items, next.members, "", single, layout)).toBeNull();
    expect(applySupport(next.items, next.members, "", single, { ...layout, spacing: 4, insulated: 100 })?.items[0].defaultQuantity).toBe("0.25");
  });
});
