import { describe, expect, it } from "vitest";

import { readItemKey } from "@/lib/takeoff/bench/item-keys";
import { foundArticleQualifiers } from "@/lib/takeoff/found-articles";
import { vectorItemRuleData } from "@/lib/takeoff/bench/vector-rules";
import { readRuleInputs, TakeoffRuleInputsSchema, writableRuleInputs } from "@/lib/takeoff/rules/contracts";
import { ruleInputsFromVectorRecord } from "@/lib/takeoff/rules/inputs";
import type { VectorGroupKey, VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { vectorItems, vectorNetworkDesignation } from "@/lib/takeoff/vectors/items";
import { StoredVectorItemGeometrySchema, VectorItemGeometrySchema, vectorItemRecords } from "@/lib/takeoff/vectors/persistence";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { foldSubNetwork, networkOfHead, pipeLabelHead, preferredSpelling, subNetworkOfLabel } from "@/lib/takeoff/vectors/vocabulary";

// The sub-network a plan prints in the head of its pipe labels (« EF-Nord - cuivre DN 22 »): the plan's own text, never
// a list in Git. Ways it could be lost or misread, written before the change. Heads are fictional (« EF-Nord »,
// « EF-Sud », « ECS-Lot2 »), codes generic:
// - every cold-water sub-network ends in one EF total, so a poste naming one of them gets the whole network;
// - a label head made only of codes, directions or place words (« EF », « EU/EV », « EG-A », « EP ext ») is taken for a
//   sub-network and splits its network; a place word inside a head (« EF RDC Nord ») splits one sub-network in two;
// - a head is dropped when a material or a size follows it without « - » (« CS-ESC B2 Acier Galva DN 65 »), or kept
//   although the designation would then read a second network;
// - a run the size reaches from its labelled run loses its sub-network, or an unlabelled run gets one;
// - the field is stripped by the rule inputs' schema, or a stored row without it no longer parses.

const A3 = { width: 1190.55, height: 841.89 };
const CALIBRATION = { page: 1, denominator: 50, source: "test" } as const;
const ORANGE = "#ff8000";
type Stroke = { color: string; points: readonly number[] };

function text(str: string, x: number, y: number, height = 6): VectorText {
  return { str, x, y, width: Math.round(0.55 * height * str.length * 100) / 100, height, angle: 0 };
}

/** One A3 page with a legend row « EF » in orange, the given orange strokes and labels. */
function page(strokes: readonly Stroke[], texts: readonly VectorText[]): VectorPageExtraction {
  const legend = text("EF", 40, 60, 8);
  const cy = legend.y - legend.height / 2;
  const all: Stroke[] = [{ color: ORANGE, points: [legend.x + legend.width + 10, cy, legend.x + legend.width + 50, cy] }, ...strokes];
  const groups: VectorGroupKey[] = [{ layer: null, color: ORANGE, width: 0.5, dash: null }];
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  for (const stroke of all) {
    paths.push({ group: 0, start: coordinates.length / 2, count: stroke.points.length / 2, closed: false });
    coordinates.push(...stroke.points);
  }
  return {
    page: 1, pages: 1, width: A3.width, height: A3.height, userUnit: 1, rotate: 0, layers: [], groups, texts: [legend, ...texts], paths,
    points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

const pipe = (x0: number, x1: number, y: number): Stroke => ({ color: ORANGE, points: [x0, y, x1, y] });
const read = (extraction: VectorPageExtraction) => readVectorPage(extraction, { calibration: CALIBRATION, clock: () => 0 });
const location = { zone: "Z1", level: "R+1", source: "file_name" as const };
const totalsOf = (reading: ReturnType<typeof read>) => (reading.networks?.totals ?? [])
  .map(({ network, subNetwork, dn, length_pt }) => ({ network, subNetwork: subNetwork ?? null, dn, length_pt })).sort((left, right) =>
    (left.subNetwork ?? "").localeCompare(right.subNetwork ?? ""));

describe("sub-network of a label head", () => {
  it("keeps a head that has a word outside the vocabulary, as printed", () => {
    expect(networkOfHead("EF-Nord")).toEqual({ network: "EF", subNetwork: "EF-Nord" });
    expect(networkOfHead("ECS-Lot2")).toEqual({ network: "ECS", subNetwork: "ECS-Lot2" });
    expect(networkOfHead(" ef-nord ")).toEqual({ network: "EF", subNetwork: "ef-nord" });
    expect(networkOfHead("EFS-Lot")).toEqual({ network: "EF", subNetwork: "EFS-Lot" });
    expect(networkOfHead("CS-ESC B2")).toEqual({ network: "CS", subNetwork: "CS-ESC B2" });
    expect(networkOfHead("EU/EV-Lot2")).toEqual({ network: "EUV", subNetwork: "EU/EV-Lot2" });
    // A direction letter is a word of the vocabulary only for a network that has a supply and a return.
    expect(networkOfHead("ECS-A")).toEqual({ network: "ECS", subNetwork: "ECS-A" });
    expect(networkOfHead("ECS-B")).toEqual({ network: "ECS", subNetwork: "ECS-B" });
    // Pumped waste water keeps which waste its code names.
    for (const head of ["EUR-G", "EURG", "EURH"]) expect(networkOfHead(head)).toEqual({ network: "EUR", subNetwork: head });
    expect(networkOfHead("EUR")).toEqual({ network: "EUR", subNetwork: null });
  });

  it("names the network of « REC » only for one who knows what the page calls it", () => {
    expect(networkOfHead("REC-Lot2")).toBeNull();
    expect(networkOfHead("REC-Lot2", "EF")).toBeNull();
    expect(networkOfHead("REC-Lot2", "RECS")).toEqual({ network: "RECS", subNetwork: "REC-Lot2" });
    expect(networkOfHead("REC-Lot2", "read")).toEqual({ network: "RECS", subNetwork: "REC-Lot2" });
    expect(subNetworkOfLabel("REC-Lot2 - Cuivre DN 18", "RECS")).toBe("REC-Lot2");
    expect(subNetworkOfLabel("REC - Cuivre DN 18", "RECS")).toBeNull();
  });

  it("keeps none for a head made only of codes, aliases, directions and place words", () => {
    for (const [head, network] of [["EF", "EF"], ["EFS", "EF"], ["AEP", "EF"], ["EPR", "EP"], ["EU/EV", "EUV"], ["EV/EU", "EUV"],
      ["EG-A", "CHW-S"], ["CHW-S", "CHW-S"], ["EG-R", "CHW-R"], ["HW-S", "HW-S"], ["EUG", "EUG"], ["EF RDC", "EF"], ["EF R+1", "EF"],
      ["EF R-1", "EF"], ["EG-A Plf", "CHW-S"], ["ECS ss", "ECS"], ["EP ext", "EP"], ["EF int", "EF"], ["EF TT", "EF"],
      ["EU vide sanitaire", "EU"], ["EU sous dallage", "EU"], ["EU chute", "EU"], ["EP descente", "EP"], ["EF colonne", "EF"],
      ["EF chaufferie", "EF"], ["EF existant", "EF"], ["GAZ-Ext", "GAZ"], ["EU en caniveau", "EU"], ["EF existant à remplacer", "EF"],
      ["EF existant conservé", "EF"]] as const) {
      expect(networkOfHead(head), head).toEqual({ network, subNetwork: null });
    }
  });

  it("sets place words aside wherever they stand, the rest kept as printed", () => {
    expect(networkOfHead("EF RDC Nord")).toEqual({ network: "EF", subNetwork: "EF Nord" });
    expect(networkOfHead("EF R+1 Nord")).toEqual({ network: "EF", subNetwork: "EF Nord" });
    expect(networkOfHead("EF Plf Nord")).toEqual({ network: "EF", subNetwork: "EF Nord" });
    expect(networkOfHead("EF-Nord Plf")).toEqual({ network: "EF", subNetwork: "EF-Nord" });
    expect(foldSubNetwork("EF Nord")).toBe(foldSubNetwork("EF-Nord"));
  });

  it("stops a head before a material, a size or a note, never dropping what comes before", () => {
    expect(networkOfHead("CS-ESC B2 Acier Galva DN 65")).toEqual({ network: "CS", subNetwork: "CS-ESC B2" });
    expect(networkOfHead("EF-Nord DN 22")).toEqual({ network: "EF", subNetwork: "EF-Nord" });
    expect(networkOfHead("SPK Acier soudé DN 150")).toEqual({ network: "SPK", subNetwork: null });
    for (const [head, kept] of [["EF-Cu", null], ["EF-PE", null], ["EF-O2", null], ["EF-1/2", null], ["EF-Nord + calo", "EF-Nord"],
      ["EF-Nord (voir détail)", "EF-Nord"]] as const) {
      expect(networkOfHead(head), head).toEqual({ network: "EF", subNetwork: kept });
    }
  });

  // Round 1 of the review: a size read from its last digit (« EF 16x2 » as « EF 1 »), and ordinary words of a label taken
  // for a sub-network. Each of these is its network alone, in its head and in a whole label.
  it.each([
    ["EF 16x2", "EF"], ["EF 14/16 Cu", "EF"], ["ECS 12/14", "ECS"], ["EF 20x2 Fluxo", "EF"], ["EF 3/4\"", "EF"], ["EF 20 mm", "EF"],
    ["EF 22", "EF"], ["ECS 16", "ECS"], ["EU 100 PVC", "EU"], ["EF-1", "EF"],
    ["EF Fluxo", "EF"], ["EF Cu22", "EF"], ["EU PVCP", "EU"], ["EF Pe", "EF"], ["EF CU", "EF"],
    ["EF N+1", "EF"], ["EF Niv 1", "EF"], ["EF Niveau 2", "EF"], ["EF étage", "EF"], ["EF Niv1", "EF"],
    ["EF sanitaire", "EF"], ["EF potable", "EF"], ["EF froide", "EF"], ["ECS retour", "ECS"], ["ECS bouclage", "ECS"], ["EF L=12m", "EF"],
    ["EF 1er étage", "EF"], ["EF 2e", "EF"], ["EF 2ème", "EF"], ["EF-2", "EF"],
  ] as const)("reads « %s » as its network %s alone", (head, network) => {
    expect(networkOfHead(head)).toEqual({ network, subNetwork: null });
    const label = `${head} - cuivre DN 22`;
    expect(subNetworkOfLabel(label, network)).toBeNull();
  });

  it("never takes the words before the network's code for a sub-network (PR review 5)", () => {
    for (const [label, network] of [["Canalisations EF cuivre DN 22", "EF"], ["Collecteur EP en fonte DN 150", "EP"],
      ["Évacuation EV en PVC Me DN 125", "EV"]] as const) {
      expect(networkOfHead(label), label).toEqual({ network, subNetwork: null });
      expect(foundArticleQualifiers(label)?.network, label).toBe(network);
    }
    expect(foundArticleQualifiers("Canalisations EF-Nord cuivre DN 22")?.network).toBe("EF-Nord");
  });

  it("keeps the number that ends a word of a sub-network, so that two lots or buildings stay apart", () => {
    for (const head of ["EF-Lot 2", "EF Lot 1", "EF Bât 1", "EF Bât 2", "EF Bur. 2"]) {
      expect(networkOfHead(head), head).toEqual({ network: "EF", subNetwork: head });
    }
    expect(foldSubNetwork(networkOfHead("EF Lot 1")!.subNetwork!)).not.toBe(foldSubNetwork(networkOfHead("EF Lot 2")!.subNetwork!));
    expect(networkOfHead("EF-Lot 2 - cuivre DN 22".split(" - ")[0]!)?.subNetwork).toBe("EF-Lot 2");
  });

  it.each([
    "EF-Nord DN 22", "EF-Nord dn 22", "EF-Nord Dn 22", "EF-Nord dN22", "EF-Nord ø 22", "EF-Nord o22", "EF-Nord 22 MM", "EF-Nord 16X2",
    "EF-Nord CUIVRE", "EF-Nord cu", "EF-Nord Pehd", "EF-Nord per", "EF-Nord Inox", "EF-Nord FLUXO", "EF-Nord Ép. 1", "EF-Nord l=12m",
  ])("stops « %s » at its marker in any case (PR review 8)", (head) => {
    expect(networkOfHead(head)).toEqual({ network: "EF", subNetwork: "EF-Nord" });
    expect(subNetworkOfLabel(`${head} - cuivre DN 22`, "EF")).toBe("EF-Nord");
  });

  it("keeps a sub-network followed by a size, a level or a material", () => {
    for (const head of ["EF-Nord 16x2", "EF-Nord DN22", "EF-Nord Fluxo", "EF-Nord N+1", "EF-Nord Cu22", "EF N+1 Nord"]) {
      expect(networkOfHead(head)?.subNetwork, head).toBe(head === "EF N+1 Nord" ? "EF Nord" : "EF-Nord");
    }
  });

  it("reads no network in a head naming none or two, and no sub-network where the designation would read another network", () => {
    expect(networkOfHead("Nord")).toBeNull();
    expect(networkOfHead("Eau froide")).toBeNull();
    expect(networkOfHead("EF-Nord-EP")).toBeNull();
    for (const head of ["EU-G", "EF-Incendie", "EF-Nord-Sud-Est-Ouest-Lot-12"]) {
      expect(networkOfHead(head)?.subNetwork, head).toBeNull();
    }
  });

  it("cuts a label's head where parsePipeLabel does, and gives a run the sub-network of its own network only", () => {
    expect(pipeLabelHead("EF-Nord - cuivre DN 22")).toBe("EF-Nord");
    expect(subNetworkOfLabel("EF-Nord - cuivre DN 22", "EF")).toBe("EF-Nord");
    expect(subNetworkOfLabel("EF-Nord cuivre DN 22", "EF")).toBe("EF-Nord");
    expect(subNetworkOfLabel("CS-ESC B2 Acier Galva DN 65", "CS")).toBe("CS-ESC B2");
    expect(subNetworkOfLabel("EF - cuivre DN 22", "EF")).toBeNull();
    expect(subNetworkOfLabel("EF-Nord - cuivre DN 22", "ECS")).toBeNull();
    expect(subNetworkOfLabel("EU-Lot2 - PVC DN 100", "EUV")).toBeNull();
    expect(subNetworkOfLabel(null, "EF")).toBeNull();
    // A fluid outside the nomenclature keeps « Réseau à rattacher »: no network, no sub-network.
    expect(subNetworkOfLabel("EUR - PVC DN 100", "EU")).toBeNull();
    expect(foldSubNetwork("EF-Nord")).toBe(foldSubNetwork("ef nord"));
    expect(foldSubNetwork("EF-Nord")).toBe(foldSubNetwork("EFNORD"));
  });

  it("spells a sub-network as most print it, then in text order", () => {
    expect(preferredSpelling(new Map([["EF Nord", 1], ["EF-Nord", 3]]))).toBe("EF-Nord");
    expect(preferredSpelling(new Map([["EF-Nord", 2], ["EF Nord", 2]]))).toBe("EF Nord");
    expect(preferredSpelling(new Map())).toBeNull();
  });

  it("prints the network first, so that the designation still reads its network, material and size", () => {
    for (const [network, subNetwork] of [["EF", "EF-Nord"], ["ECS", "ECS-Lot2"], ["EUV", "EU/EV-Lot2"], ["EF", "EFS-Lot"], ["HW", "EC-Lot2"],
      ["CS", "CS-ESC B2"]] as const) {
      const designation = vectorNetworkDesignation(network, "cuivre", "DN 22", subNetwork);
      expect(designation.startsWith(network === "EUV" ? "EU/EV · " : `${network} · `)).toBe(true);
      expect(readItemKey({ designation, unit: "ml" }, { rooms: [] })).toMatchObject({ status: "read",
        key: { network, material: "cuivre", dn: { printed: "DN 22" } } });
    }
    expect(vectorNetworkDesignation("EF", "cuivre", "DN 22")).toBe("EF cuivre DN 22");
  });
});

describe("totals by sub-network", () => {
  it("splits one network into the sub-networks its labels print, a joined run carrying its labelled run's", () => {
    // Two cold-water pipes 200 pt long apart, each labelled with its sub-network; the north one turns a corner (its
    // vertical leg has no label and takes the north size); a third pipe, labelled without sub-network.
    const reading = read(page([
      pipe(100, 300, 300), { color: ORANGE, points: [300, 300, 300, 450] },
      pipe(100, 300, 600),
      pipe(600, 800, 300),
    ], [text("EF-Nord - cuivre DN 22", 150, 297), text("EF-Sud - cuivre DN 22", 150, 597), text("EF - cuivre DN 22", 650, 297)]));
    expect(totalsOf(reading)).toEqual([
      { network: "EF", subNetwork: null, dn: 22, length_pt: 200 },
      { network: "EF", subNetwork: "EF-Nord", dn: 22, length_pt: 350 },
      { network: "EF", subNetwork: "EF-Sud", dn: 22, length_pt: 200 },
    ]);
    expect(vectorItems(reading, "plan-fictif.pdf").map((item) => item.designation).sort())
      .toEqual(["EF cuivre DN 22", "EF · EF-Nord cuivre DN 22", "EF · EF-Sud cuivre DN 22"]);

    const records = vectorItemRecords(reading, location);
    const north = records.find((record) => record.geometry.sub_network === "EF-Nord");
    expect(north?.item.designation).toBe("EF · EF-Nord cuivre DN 22");
    // The north total holds both legs of its pipe, and only them.
    expect(north?.geometry.segments_m).toHaveLength(2);
    expect(records.find((record) => record.item.designation === "EF cuivre DN 22")?.geometry).not.toHaveProperty("sub_network");
    expect(ruleInputsFromVectorRecord(north!)).toMatchObject({ source: "vector", network: "EF", sub_network: "EF-Nord", dn: "DN 22" });
    expect(vectorItemRuleData(reading).map((datum) => datum.inputs.sub_network ?? null).sort())
      .toEqual(["EF-Nord", "EF-Sud", null].sort());
  });

  it("keeps one total for one sub-network printed two ways, and gives none to an unlabelled pipe", () => {
    const reading = read(page([pipe(100, 300, 300), pipe(100, 300, 600), pipe(600, 800, 300)],
      [text("EF-Nord - cuivre DN 22", 150, 297), text("EF Nord - cuivre DN 22", 150, 597)]));
    const totals = totalsOf(reading);
    // One run each: the tie goes to text order, whatever the drawing order.
    expect(totals.filter((total) => total.subNetwork !== null)).toEqual([{ network: "EF", subNetwork: "EF Nord", dn: 22, length_pt: 400 }]);
    // The unlabelled pipe: measured in the network's own total, without size nor sub-network.
    expect(totals.filter((total) => total.subNetwork === null).map((total) => total.dn)).toEqual([null]);
  });

  it("gives a run labelled without DN its own sub-network, the size coming from the pipe it continues", () => {
    // An elbow: the horizontal leg labelled with its size, the vertical one with its sub-network alone, along it.
    const reading = read(page([pipe(100, 300, 300), { color: ORANGE, points: [300, 300, 300, 500] }],
      [text("EF-Sud - cuivre DN 22", 150, 297), { ...text("EF-Nord - cuivre", 0, 0), x: 297, y: 480, angle: -Math.PI / 2 }]));
    expect(totalsOf(reading)).toEqual([
      { network: "EF", subNetwork: "EF-Nord", dn: 22, length_pt: 200 },
      { network: "EF", subNetwork: "EF-Sud", dn: 22, length_pt: 200 },
    ]);
  });

  it("carries past a run labelled without DN the sub-network that run prints, the size still coming from beyond (PR review 3)", () => {
    // EF-Sud with its size, then a leg labelled EF-Nord alone, then an unlabelled leg: 200 points each.
    const reading = read(page([pipe(100, 300, 300), { color: ORANGE, points: [300, 300, 300, 500] }, pipe(300, 500, 500)],
      [text("EF-Sud - cuivre DN 22", 150, 297), { ...text("EF-Nord - cuivre", 0, 0), x: 297, y: 480, angle: -Math.PI / 2 }]));
    expect(totalsOf(reading)).toEqual([
      { network: "EF", subNetwork: "EF-Nord", dn: 22, length_pt: 400 },
      { network: "EF", subNetwork: "EF-Sud", dn: 22, length_pt: 200 },
    ]);
  });

  it("cuts one straight run at a sub-network printed without DN, its part taking the size from the other (PR review 7)", () => {
    const reading = read(page([pipe(100, 500, 300)], [text("EF-Sud - cuivre DN 22", 120, 297), text("EF-Nord - cuivre", 380, 297)]));
    const totals = totalsOf(reading);
    expect(totals.map(({ subNetwork, dn }) => [subNetwork, dn])).toEqual([["EF-Nord", 22], ["EF-Sud", 22]]);
    expect(totals.every((total) => total.length_pt > 100)).toBe(true);
    expect(totals.reduce((sum, total) => sum + total.length_pt, 0)).toBeCloseTo(400, 1);
  });

  it("cuts one straight run where its labels change sub-network, or doubts it when they share a place (PR review 2)", () => {
    // One 400-point pipe, labelled EF-Nord on its first half and EF-Sud on its second.
    const split = totalsOf(read(page([pipe(100, 500, 300)], [text("EF-Nord - cuivre DN 22", 120, 297), text("EF-Sud - cuivre DN 22", 380, 297)])));
    // Cut between the two labels (the rule of a change of size): each keeps its side, the whole pipe counted once.
    expect(split.map(({ subNetwork, dn }) => [subNetwork, dn])).toEqual([["EF-Nord", 22], ["EF-Sud", 22]]);
    expect(split.every((total) => total.length_pt > 100)).toBe(true);
    expect(split.reduce((sum, total) => sum + total.length_pt, 0)).toBeCloseTo(400, 1);
    // The two printed at one place, above and below: never all given to the first.
    const together = read(page([pipe(100, 300, 300)], [text("EF-Nord - cuivre DN 22", 150, 297), text("EF-Sud - cuivre DN 22", 150, 311)]));
    expect(totalsOf(together).filter((total) => total.subNetwork !== null && total.dn === 22)).toEqual([]);
  });

  it("spells a total the same whatever order the plan draws its pipes and labels in", () => {
    const strokes = [pipe(100, 300, 300), pipe(100, 300, 600), pipe(100, 300, 900)];
    const labels = [text("EF Nord - cuivre DN 22", 150, 297), text("EF-Nord - cuivre DN 22", 150, 597), text("EF-Nord - cuivre DN 22", 150, 897)];
    const spelled = (reading: ReturnType<typeof read>) => totalsOf(reading).map((total) => total.subNetwork);
    expect(spelled(read(page(strokes, labels)))).toEqual(["EF-Nord"]);
    expect(spelled(read(page([...strokes].reverse(), [...labels].reverse())))).toEqual(["EF-Nord"]);
  });

  it("carries the sub-network to the insulation line of an insulated run", () => {
    const reading = read(page([pipe(100, 300, 300)], [text("EF-Nord - cuivre DN 22 + calo", 150, 297)]));
    const records = vectorItemRecords(reading, location);
    expect(records.map((record) => [record.item.designation, record.geometry.sub_network])).toEqual([
      ["EF · EF-Nord cuivre DN 22", "EF-Nord"], ["EF · EF-Nord calorifuge DN 22", "EF-Nord"]]);
  });
});

describe("stored sub-network", () => {
  const geometry = { schema_version: 1, kind: "network", network: "EF", material: "cuivre", dn: 22, zone: null, level: null, groups: [],
    segments_m: [[0, 0, 1, 0]], polygon_m: null, length_m: 1, area_m2: null, transform: null } as const;

  it("parses a geometry with and without it, and refuses a stored text longer than a head", () => {
    expect(VectorItemGeometrySchema.parse({ ...geometry, sub_network: "EF-Nord" }).sub_network).toBe("EF-Nord");
    expect(StoredVectorItemGeometrySchema.parse(geometry)).not.toHaveProperty("sub_network");
    expect(VectorItemGeometrySchema.safeParse({ ...geometry, sub_network: "x".repeat(25) }).success).toBe(false);
  });

  it("keeps it in the rule inputs a line stores, and reads inputs of before without it", () => {
    const inputs = { version: 2, source: "vector", kind: "network", network: "EF", sub_network: "EF-Nord", material: "cuivre", dn: "DN 22",
      non_observable: null, model_quantity: 4 } as const;
    expect(TakeoffRuleInputsSchema.parse(inputs).sub_network).toBe("EF-Nord");
    expect(writableRuleInputs(inputs)?.sub_network).toBe("EF-Nord");
    expect(readRuleInputs({ rule_inputs: inputs })?.sub_network).toBe("EF-Nord");
    const before: Record<string, unknown> = { ...inputs };
    delete before.sub_network;
    expect(readRuleInputs({ rule_inputs: before })).not.toHaveProperty("sub_network");
    expect(readRuleInputs({ rule_inputs: before })).toMatchObject({ network: "EF", dn: "DN 22" });
  });
});
