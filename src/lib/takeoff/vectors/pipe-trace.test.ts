import { expect, it } from "vitest";

import { createPipeTraceIndex, PIPE_TRACE_STOP, type PipeTraceItem } from "./pipe-trace";

type Line = [number, number, number, number];
function item(id: string, lines: Line[], extra: Partial<PipeTraceItem["geometry"]> = {}): PipeTraceItem {
  return { takeoff_item_id: id, geometry: { kind: "network", network: "EF", material: "cuivre", dn: 22, segments_m: lines, ...extra } };
}

it("retrouve le chemin depuis son milieu, y compris un coude et des axes de plusieurs postes", () => {
  const index = createPipeTraceIndex([
    item("b", [[3, 0, 3, 4], [3, 4, 4, 4]]), item("a", [[0, 0, 3, 0]]),
  ]);
  const hits = index.hitTest({ x: 3.04, y: 1.5 }, 0.05);
  const trace = index.trace(hits[0].id)!;
  expect(hits.map(hit => [hit.itemId, hit.segmentIndex])).toEqual([["b", 0]]);
  expect(trace.length_m).toBe(8);
  expect(trace.segments.map(s => s.itemId)).toEqual(["a", "b", "b"]);
  expect(trace.junctions).toEqual([]);
});

it("arrête les deux sens d’un départ entre deux tés ; choix, correction et fin explicite rejouent les extrémités", () => {
  const items = [item("tronc", [[0, 0, 10, 0]]), item("amont", [[2, 0, 2, 3]]), item("aval", [[7, 0, 7, -4]])];
  const index = createPipeTraceIndex(items);
  const seed = index.hitTest({x: 4, y: 0}, 0)[0].id;
  const start = index.trace(seed)!;
  expect(start.segments.map(s => s.segment_m)).toEqual([[2, 0, 7, 0]]);
  expect(start.junctions.map(j => [j.point.x, j.options.length])).toEqual([[2, 2], [7, 2]]);
  const [left, right] = start.junctions;
  const branch = left.options.find(s => s.itemId === "amont")!.id;
  const straight = left.options.find(s => s.itemId === "tronc")!.id;
  const rightBranch = right.options.find(s => s.itemId === "aval")!.id;
  const choices = { [left.id]: branch, [right.id]: rightBranch };
  const full = index.trace(seed, choices)!;
  expect(full.segments.map(s => s.segment_m)).toEqual([[2, 3, 2, 0], [2, 0, 7, 0], [7, 0, 7, -4]]);
  expect(full.length_m).toBe(12);
  expect(full.junctions).toEqual([]);
  expect(createPipeTraceIndex([...items].reverse()).trace(seed, choices)).toEqual(full);
  const corrected = index.trace(seed, { [left.id]: straight, [right.id]: PIPE_TRACE_STOP, obsolete: branch })!;
  expect(corrected.length_m).toBe(7);
  expect(corrected.appliedChoices).toEqual({ [left.id]: straight, [right.id]: PIPE_TRACE_STOP });
  expect(index.trace(seed, { [left.id]: rightBranch })!.junctions).toEqual(start.junctions);
});

it("ignore le croisement intérieur, un petit écart, l'isolant, les autres familles et les axes exclus du devis", () => {
  const index = createPipeTraceIndex([
    item("pipe", [[0, 0, 10, 0]], {dn: null}),
    item("croisement", [[5, -2, 5, 2]]),
    item("ecart", [[10.0001, 0, 13, 0]]),
    item("eau-chaude", [[10, 0, 10, 4]], {network: "ECS"}),
    item("insulation", [[10, 0, 12, 0]], {kind: "insulation"}),
    item("mal-type", [[10, 0, 10, 8]], {material: "calorifuge"}),
    item("inconnu", [[10, 0, 10, 7]], {network: null}),
    { ...item("existant", [[3, 0, 3, 4]]), pipe_trace_excluded: true },
    item("invalid", [[3, 0, Infinity, 4], [3, 0, 3, 0]]),
  ]);
  const seed = index.hitTest({x: 0.1, y: 0.01}, 0.05)[0];
  expect(index.segments.map(s => s.itemId).sort()).toEqual(["croisement", "eau-chaude", "ecart", "pipe"]);
  expect(index.trace(seed.id)).toMatchObject({length_m: 10, junctions: []});
  expect(index.hitTest({x: 5, y: 0}, 0).map(s => s.itemId).sort()).toEqual(["croisement", "pipe"]);
  expect(index.hitTest({x: 20, y: 5}, 0.05)).toEqual([]);
});

it("compte une seule fois les portions superposées, même dessinées à rebours et réparties entre postes", () => {
  const items = [item("z", [[10, 0, 0, 0]]), item("a", [[7, 0, 3, 0]]), item("b", [[3, 0, 7, 0]])];
  const index = createPipeTraceIndex(items);
  const selected = index.hitTest({x: 5, y: 0}, 0);
  expect(selected.map(s => s.itemId)).toEqual(["a"]);
  const trace = index.trace(selected[0].id)!;
  expect(trace.length_m).toBe(10);
  expect(trace.segments.map(s => s.segment_m)).toEqual([[10, 0, 7, 0], [7, 0, 3, 0], [3, 0, 0, 0]]);
  expect(trace.junctions).toEqual([]);
  expect(createPipeTraceIndex(items.reverse()).trace(selected[0].id)).toEqual(trace);
});

it("une boucle revient au départ sans ajouter son premier tronçon deux fois", () => {
  const index = createPipeTraceIndex([item("boucle", [[0, 0, 3, 0], [3, 0, 3, 4], [3, 4, 0, 0]])]);
  const seed = index.hitTest({x: 1.5, y: 0}, 0)[0];
  const path = index.trace(seed.id)!;
  expect(path.length_m).toBe(12);
  expect(new Set(path.segments.map(s => s.id)).size).toBe(3);
  expect(path.junctions).toEqual([]);
});

it("demande confirmation si le diamètre ou le matériau connu change sur le réseau", () => {
  const index = createPipeTraceIndex([
    item("fin", [[4, 0, 5, 0]], {dn: 16, material: "pvc"}),
    item("départ", [[0, 0, 2, 0]]), item("réduit", [[2, 0, 4, 0]], {dn: 16}),
  ]);
  const seed = index.hitTest({x: 1, y: 0}, 0)[0];
  const first = index.trace(seed.id)!;
  expect(first.length_m).toBe(2);
  const [reducer] = first.junctions;
  expect(reducer.options.map(s => s.dn)).toEqual([16]);
  const next = index.trace(seed.id, { [reducer.id]: reducer.options[0].id })!;
  expect(next.length_m).toBe(4);
  expect(next.junctions[0].options.map(s => s.material)).toEqual(["pvc"]);
});

it("la portion superposée de deux conduites aux sections incompatibles s'arrête aux limites certaines", () => {
  const sources = [
    item("principal", [[0, 0, 10, 0]]),
    item("retour-conflictuel", [[7, 0, 3, 0]], {dn: 16}),
    item("copie-incomplète", [[4, 0, 0, 0]], {dn: null}),
    item("matière-différente", [[9, 0, 8, 0]], {material: "pvc"}),
  ];
  const index = createPipeTraceIndex(sources);
  expect(index.hitTest({x: 5, y: 0}, 0)).toEqual([]);
  expect(index.hitTest({x: 8.5, y: 0}, 0)).toEqual([]);
  const left = index.hitTest({x: 1, y: 0}, 0);
  expect(left).toHaveLength(1);
  expect(left[0].dn).toBe(22);
  expect(index.trace(left[0].id)!.length_m).toBe(3);
  const tie = createPipeTraceIndex([...sources].reverse());
  expect(tie.segments).toEqual(index.segments);
});

it("preserves the branch choice at an oblique tee stored to four decimal places", () => {
  const index = createPipeTraceIndex([item("tronc", [[0, 0, 3, 1]]), item("branche", [[1, 0.3333, 1, 2]])]);
  const seed = index.hitTest({x: 0.5, y: 1/6}, 0.001)[0];
  const initial = index.trace(seed.id)!;
  expect(initial.junctions).toHaveLength(1);
  expect(initial.junctions[0].options.map(option => option.itemId).sort()).toEqual(["branche", "tronc"]);
  const branch = initial.junctions[0].options.find(option => option.itemId === "branche")!;
  expect(index.trace(seed.id, { [initial.junctions[0].id]: branch.id })?.length_m).toBeCloseTo(Math.hypot(1, 1/3) + 2 - 1/3, 4);
});
