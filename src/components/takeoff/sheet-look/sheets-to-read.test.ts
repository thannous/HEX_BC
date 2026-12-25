import { describe, expect, it } from "vitest";

import { createEmptyTakeoffPreparation, takeoffPreparationSourceSchema, type TakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { sheetsToRead } from "./sheets-to-read";

const SHA = "a".repeat(64);
const plan = (id: string, more: Partial<TakeoffPreparationSource> = {}) => takeoffPreparationSourceSchema.parse({
  document_id: id, document_name: `${id}.pdf`, kind: "plan", revision: "A", source_version: "v", pages: [], active: true, confirmed: true, page_count: 1, ...more });
const preparation = (areas: Array<{ document_id: string; page: number; source_sha256: string }> = []) => {
  const empty = createEmptyTakeoffPreparation();
  return { ...empty, scope: { ...empty.scope, plan_areas: areas } } as TakeoffPreparation;
};
const names = (sources: TakeoffPreparationSource[], prepared = preparation()) => sheetsToRead(prepared, sources).map(({ name }) => name);

describe("the sheets a card is offered for", () => {
  it("names a sheet by its plan, and by its page when the plan has several, in the order of the takeoff", () => {
    expect(sheetsToRead(preparation(), [plan("Niveau 2", { page_count: 2 }), plan("Niveau 1")])).toEqual([
      { key: "Niveau 1:1", planFileId: "Niveau 1", page: 1, name: "Niveau 1" },
      { key: "Niveau 2:1", planFileId: "Niveau 2", page: 1, name: "Niveau 2 · p. 1" },
      { key: "Niveau 2:2", planFileId: "Niveau 2", page: 2, name: "Niveau 2 · p. 2" },
    ]);
  });

  it("offers only the pages kept in the preparation", () => {
    expect(names([plan("Lot", { page_count: 4, pages: [2, 4] })])).toEqual(["Lot · p. 2", "Lot · p. 4"]);
  });

  it.each([
    ["left out of the takeoff", plan("Lot", { active: false })],
    ["not a plan", plan("Lot", { kind: "cctp" })],
    ["still being filed", plan("upload:1")],
    ["not a PDF", plan("Lot", { document_name: "Lot.dwg" })],
    ["a reference", plan("Lot", { plan_scope: "reference" })],
    ["read by zones", plan("Lot", { plan_scope: "zone" })],
    ["a section", plan("Lot", { drawing_view: { kind: "coupe", manual: true } as never })],
    ["a schematic", plan("Lot", { drawing_view: { kind: "synoptique", manual: true } as never })],
  ])("offers nothing for a document that is %s", (_why, source) => {
    expect(names([source])).toEqual([]);
  });

  it("offers no sheet that has a contour, under this plan or another copy of the same file", () => {
    const area = { document_id: "Lot", page: 1, source_sha256: SHA };
    expect(names([plan("Lot", { page_count: 2 }), plan("Copie", { page_count: 2, content_hash: SHA.toUpperCase() })], preparation([area]))).toEqual(["Copie · p. 2", "Lot · p. 2"]);
  });

  it("offers no sheet whose scales were confirmed on another file, or on several views of one work", () => {
    const scales = (sha256: string, reading?: "combined") => ({ content_hash: SHA, view_scales: { sha256, sheets: [{ page: 1, width: 1000, height: 800, ...(reading && { reading }),
      zones: [{ bounds: { x0: 20, y0: 20, x1: 700, y1: 700 }, ratio: 50, include: !reading, ...(!reading && { reference: { from: { x: 100, y: 100 }, to: { x: 383.4645669, y: 100 }, metres: 5 } }) }] }] } });
    expect(names([plan("Lot", scales(SHA)), plan("Ancien", scales("b".repeat(64))), plan("Vues", scales(SHA, "combined"))])).toEqual(["Lot"]);
  });

  it("stops at the 60 pages a takeoff reads, a reference taking none", () => {
    const offered = names([plan("A", { page_count: 50, plan_scope: "reference" }), plan("B", { page_count: 45 }), plan("C", { page_count: 45 })]);
    expect(offered).toHaveLength(60);
    expect(offered.at(-1)).toBe("C · p. 15");
  });
});
