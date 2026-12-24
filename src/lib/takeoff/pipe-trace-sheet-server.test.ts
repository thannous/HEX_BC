import { expect, it } from "vitest";
import { ambiguousOldTraceItems, pipeTraceExcluded } from "./pipe-trace-sheet-server";
import { PROPOSED_EXTENT } from "./vectors/alternatives";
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
it("traces what a card proposes once a person includes it, but not what is held for another reason", () => {
  const proposed = { kind: "network", dn: 100, groups: ["magenta"], proposed: true }, named = `EU PVC Ø 100 · ${PROPOSED_EXTENT}`;
  expect([false, true].map((included) => pipeTraceExcluded(named, null, proposed, included))).toEqual([true, false]);
  // Included, then set aside: its plain name stays.
  expect(pipeTraceExcluded("EU PVC Ø 100", "Hors lot", proposed)).toBe(true);
  for (const words of EXTENTS_TO_CHECK) expect(pipeTraceExcluded(`EU · ${words}`, null, { ...proposed, proposed: undefined }, true)).toBe(true);
  expect(pipeTraceExcluded(`${named} · existant conservé`, null, proposed, true)).toBe(true);
});
