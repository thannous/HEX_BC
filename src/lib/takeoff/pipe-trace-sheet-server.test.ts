import { expect, it } from "vitest";
import { ambiguousOldTraceItems, pipeTraceExcluded } from "./pipe-trace-sheet-server";
import { EXTENTS_TO_CHECK } from "./vectors/items";

it("requires a rereading only for unsized old geometry sharing a group with sized pipe of its own family", () => {
  const row = (id: string, dn: number | null, groups: string[], network = "EF") => ({
    takeoff_item_id: id,
    geometry: { kind: "network", network, dn, groups },
  });
  const rows = [
    row("sized", 22, ["blue"]),
    row("ambiguous", null, ["blue"]),
    row("isolated", null, ["green"]),
    row("other", null, ["blue"], "ECS"),
  ];
  expect([...ambiguousOldTraceItems(rows, 19)]).toEqual(["ambiguous"]);
  expect([...ambiguousOldTraceItems(rows, 20)]).toEqual([]);
});
it("excludes a retained review extent while preserving an unsized, otherwise unmarked pipe", () => {
  const geometry = { kind: "network", dn: null, groups: ["blue"] };
  for (const words of EXTENTS_TO_CHECK) expect(pipeTraceExcluded(`EU · ${words}`, null, geometry)).toBe(true);
  expect(EXTENTS_TO_CHECK).toContain("En gris, comme l’existant, à vérifier");
  expect(pipeTraceExcluded("EU", null, geometry)).toBe(false);
});
