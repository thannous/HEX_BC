import { expect, it } from "vitest";
import { fullyIncludedKitIds, kitComponentIds } from "@/lib/estimates/kit-presentation";

it("distinguishes included subkits from mixed parents, empty kits and ordinary sections", () => {
  const kit = { item_type: "section", source_metadata: { kit_metier: true } };
  const items = [
    { ...kit, id: "empty", parent_id: null },
    { ...kit, id: "parent", parent_id: null },
    { ...kit, id: "child", parent_id: "parent" },
    { item_type: "section", id: "subsection", parent_id: "child" },
    { item_type: "line", id: "seal", parent_id: "subsection", pricing_status: "included" },
  ];
  expect(fullyIncludedKitIds(items)).toEqual(new Set(["parent", "child"]));
  for (const pricing_status of ["priced", "not_priced", "for_memory", null]) {
    const sibling = { item_type: "line", id: "pipe", parent_id: "parent", pricing_status };
    expect(fullyIncludedKitIds([sibling, ...items])).toEqual(new Set(["child"]));
  }
});

it("hides nested kit components while retaining the aggregate section and unrelated lines", () => {
  const items = [
    { id: "lot", parent_id: null, source_metadata: {} },
    { id: "kit", parent_id: "lot", source_metadata: { kit_metier: true } },
    { id: "tube", parent_id: "kit" },
    { id: "nested", parent_id: "kit" },
    { id: "valve", parent_id: "nested" },
    { id: "other", parent_id: "lot" },
  ];
  expect([...kitComponentIds(items)].sort()).toEqual([
    "nested",
    "tube",
    "valve",
  ]);
});
