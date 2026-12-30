import { describe, expect, it } from "vitest";

import { BACKGROUND_EXTENT, vectorItems } from "@/lib/takeoff/vectors/items";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { prepareVectorPage, readVectorPage, type VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { reviewPlan, signSentences } from "@/lib/takeoff/vectors/review-questions";
import { across, sheet, written, type Drawn, type Line } from "@/lib/takeoff/vectors/review-questions.test-utils";
import type { VectorClass } from "@/lib/takeoff/vectors/vocabulary";

// What a plan says is there already, or another's, is never counted as new, nor dropped without a word. The ways it fails,
// each its test: a grey run that another layer proves to be the background is counted as new, or a new network drawn in that
// grey disappears; a layer « existant » is measured; a layer that only speaks of a place, or of works, is set aside; an
// automatic name wins over the plan's own word, or that word over the member's answer. Every layer, label and line is fictional.

const read = (drawings: readonly Drawn[], texts: readonly VectorText[] = [], options: Parameters<typeof readVectorPage>[1] = {}) =>
  readVectorPage(sheet(drawings, texts), { calibration: { page: 1, denominator: 50, source: "test" }, clock: () => 0, ...options });
/** The metres of each line, by network: 283.46 pt of the sheet are 5 m at 1/50. */
const measured = (reading: VectorPageReading) => (reading.networks?.totals ?? []).map(({ network, dn, length_m, reviewExtent }) => [network, dn, Math.round(length_m ?? 0), ...(reviewExtent ? [reviewExtent] : [])]);
const lines = (y: number, x1 = 667): Line[] => [[100, y, x1, y]];
const pipe = (layer: string, y: number, color = "#0060c0"): Drawn => ({ color, layer, lines: lines(y) });
const groupOf = (reading: VectorPageReading, layer: string) => reading.groups.find(({ layerName }) => layerName === layer)!;

describe("a network drawn in the grey of the background", () => {
  const GREY = "#a0a0a0";
  /** Drains in colour along `y`: what a layer drawn in grey keeps in colour. */
  const symbols = (layer: string, y: number): Drawn => ({ color: "#0060c0", layer, lines: [210, 270, 330, 390, 450].flatMap((x): Line[] =>
    [[x, y, x + 12, y], [x + 12, y, x + 12, y + 12], [x + 12, y + 12, x, y + 12], [x, y + 12, x, y]]) });
  /** Their own edges are read as the network's, grey pipes or not. */
  const DRAINS = ["EF", null, 4];
  // One layer draws its new lines in orange over grey ones: that grey is the background.
  const proof: Drawn[] = [{ color: "#ff8000", layer: "EU", lines: [[100, 100, 667, 100]] }, { color: GREY, layer: "EU", lines: [[100, 140, 667, 140]] }];
  const grey: Drawn = { color: GREY, layer: "EF", lines: [...lines(300), ...lines(400, 383)] };
  const sizes = [written("EF DN 40", 300, 298), written("EF DN 20", 220, 398)];

  it("stays in the list, on one line to check, with its sizes: an office may draw a new network in that grey", () => {
    const reading = read([...proof, grey, symbols("EF", 500)], sizes);
    expect(measured(reading).filter(([network]) => network === "EF")).toEqual([["EF", null, 15, "background"], DRAINS]);
    expect(measured(reading).filter(([network]) => network === "EU")).toEqual([["EU", null, 10]]);
    const items = vectorItems(reading, "plan-fictif.pdf").filter(({ designation }) => designation.startsWith("EF ·"));
    expect(items).toMatchObject([{ designation: `EF · ${BACKGROUND_EXTENT}`, quantity: expect.closeTo(15, 1), confidence: 0.5 }]);
    expect(items[0].evidence).toContain("Tailles lues : DN 40 (10,00 m), DN 20 (4,99 m).");
  });

  it("is counted as any other where no layer proves that grey to be the background", () => {
    expect(measured(read([proof[0], grey, symbols("EF", 500)], sizes)).filter(([network]) => network === "EF")).toEqual([["EF", 40, 10], ["EF", 20, 5], DRAINS]);
  });

  it("proves nothing where the layer in colour is no network: its grey is any drawing's", () => {
    for (const layer of ["ELEC", "COTES", "MOBILIER", "EXISTANT", "DEMOLITION", "A CONSERVER", "HORS LOT", "RESEAUX EXISTANTS", "VMC"]) {
      const other = proof.map((drawn) => ({ ...drawn, layer }));
      expect(measured(read([...other, grey, symbols("EF", 500)], sizes)).filter(([network]) => network === "EF")).toEqual([["EF", 40, 10], ["EF", 20, 5], DRAINS]);
    }
    const existing = proof.map((drawn) => ({ ...drawn, layer: "EU EXISTANT" }));
    expect(measured(read([...existing, grey, symbols("EF", 500)], sizes))).toEqual([["EF", null, 15, "background"], DRAINS]);
  });

  describe("under or beside a new pipe in colour", () => {
    /** The background's grey and its symbols on one layer, and the new pipe on another. */
    const under = (y = 300): Drawn => ({ color: GREY, layer: "EF PLAN", lines: lines(y) }), above = (y: number, x1 = 667, width = 0.5): Drawn => ({ color: "#0060c0", width, layer: "EF", lines: lines(y, x1) });
    const label = [written("EF DN 40", 300, 298)];
    const both = (one: Drawn, other: Drawn, texts = label) => measured(read([...proof, one, symbols("EF PLAN", 500), other], texts))
      .filter(([network, dn, metres]) => network === "EF" && !(dn === null && metres === 4)).sort((left, right) => left.length - right.length);

    it("leaves the new one counted, whichever is drawn first", () => {
      for (const [one, other] of [[under(), above(300)], [above(300), under()], [under(), above(300.3)], [above(300.3), under()], [under(), above(300, 667, 2)]] as const) {
        expect(both(one, other)).toEqual([["EF", 40, 10]]);
      }
      expect(both(under(), { ...above(300), dash: "12 6" })).toEqual([["EF", 40, 10]]);
    });

    it("holds only what goes on in grey, whichever is drawn first", () => {
      for (const [one, other] of [[under(), above(300, 383)], [above(300, 383), under()]] as const) {
        expect(both(one, other)).toEqual([["EF", 40, 5], ["EF", 40, 5, "background"]]);
      }
    });

    it("counts both where they run apart", () => {
      expect(both(under(), above(302))).toEqual([["EF", 40, 10], ["EF", 40, 10, "background"]]);
    });

    it("holds the grey pipe that a few new centimetres carry on, not them, nor makes a new pipe of a valve on it", () => {
      const carried = [...proof, { ...grey, lines: lines(300) }, { color: "#0060c0", layer: "EF", lines: [[667, 300, 700, 300]] } as Drawn, symbols("EF", 500)];
      const reading = read(carried, label), blue = 33 / 56.692;
      expect(reading.networks!.totals.filter(({ network, dn }) => network === "EF" && dn === 40).map(({ length_m, reviewExtent }) => [reviewExtent, length_m]))
        .toEqual([["background", expect.closeTo(10, 1)], [undefined, expect.closeTo(blue, 1)]]);
      const valve: Drawn = { color: "#0060c0", layer: "EF", lines: [[380, 300, 392, 300], [380, 296, 380, 304], [392, 296, 392, 304]] };
      expect(measured(read([...proof, { ...grey, lines: lines(300) }, valve, symbols("EF", 500)], label)).filter(([, dn]) => dn === 40)).toEqual([["EF", 40, 10, "background"]]);
    });
  });

  describe("under a new pipe drawn in pieces", () => {
    const over = (lines: Line[]): Drawn[] => [...proof, { ...grey, lines: [[100, 300, 667, 300]] }, symbols("EF", 500), { color: "#0060c0", layer: "EF NEUF", lines }];
    const metres = (reading: VectorPageReading) => Object.fromEntries((["new", "background"] as const).map((part) =>
      [part, reading.networks!.runs.filter(({ network, segment, reviewExtent }) => network === "EF" && segment.y0 === 300 && segment.y1 === 300 && (reviewExtent === "background") === (part === "background"))
        .reduce((sum, { length_pt }) => sum + length_pt, 0)]));
    /** Dashes drawn one by one, the last one at the end of the grey line. */
    const dashes = (count: number, dash: number, blank: number): Line[] => Array.from({ length: count }, (_, at): Line => [667 - dash - at * (dash + blank), 300, 667 - at * (dash + blank), 300]).reverse();

    it.each([[36, 18], [18, 13], [24, 14], [39, 14], [42, 14], [12, 18]])("counts dashes of %d pt %d pt apart as one pipe, its blanks with it", (dash, blank) => {
      for (const count of [3, 7]) {
        const drawn = dashes(count, dash, blank), long = 667 - drawn[0][0];
        expect(metres(read(over(drawn), [written("EF DN 40", 560, 296)]))).toEqual({ new: expect.closeTo(long, 0), background: expect.closeTo(567 - long, 0) });
      }
    });

    it("counts the short sections replaced in colour, and no valve", () => {
      for (const at of [[150, 250, 370, 450, 570], [150, 250, 350, 450, 550]]) {
        expect(metres(read(over(at.map((x): Line => [x, 300, x + 38, 300]))))).toEqual({ new: expect.closeTo(5 * 38, 0), background: expect.closeTo(567 - 5 * 38, 0) });
        expect(metres(read(over(at.map((x): Line => [x, 300, x + 20, 300]))))).toEqual({ new: 0, background: expect.closeTo(567, 0) });
      }
    });

    it("keeps in the grey what is left between long sections replaced one by one, and under small symbols set in a row", () => {
      for (const [sections, long] of [[[[100, 241], [326, 467], [553, 667]], 396], [[[100, 298], [383, 403], [477, 619]], 360]] as const) {
        expect(metres(read(over(sections.map(([from, to]): Line => [from, 300, to, 300]))))).toEqual({ new: expect.closeTo(long, 0), background: expect.closeTo(567 - long, 0) });
      }
      for (const [count, pitch] of [[10, 24], [3, 24], [2, 18]]) {
        const valves = Array.from({ length: count }, (_, at) => 200 + at * pitch).flatMap((x): Line[] => [[x, 300, x + 10, 300], [x, 296, x, 304], [x + 10, 296, x + 10, 304]]);
        expect(metres(read(over(valves)))).toEqual({ new: 0, background: expect.closeTo(567, 0) });
      }
    });
  });

  it("counts it once the member names the pen that draws it, and it alone", () => {
    const drawings = [...proof, { ...grey, layer: "LOT 7", lines: lines(300) }, symbols("LOT 7", 500), { ...grey, lines: lines(400) }, symbols("EF", 600)];
    const { id } = groupOf(read(drawings), "LOT 7");
    expect(measured(read(drawings, sizes, { correspondences: new Map([[id, "EF"]]), correspondenceSource: "user" })).filter(([, dn, , extent]) => dn !== null || extent)).toEqual([["EF", 40, 10], ["EF", 20, 10, "background"]]);
  });

  it("holds back no new pipe whose line is broken by its letters, for the grey axes of the symbols on it", () => {
    const dashes = Array.from({ length: 6 }, (_, at) => 100 + 33 * at), axes = (x: number): Line[] => [[x - 2, 300, x + 2, 300], [x, 298, x, 302]];
    const letters = dashes.slice(1).map((x) => ({ ...written("EF", x - 16, 303), width: 15, height: 6 }));
    const drawn = (color: string, marks: Drawn): Drawn[] => [...proof, { color, layer: "EF", lines: dashes.map((x): Line => [x, 300, x + 16, 300]) }, marks];
    const all = 181 / 56.692, lengths = (reading: VectorPageReading) => reading.networks!.totals.filter(({ network, length_m }) => network === "EF" && length_m! > 1).map(({ length_m, reviewExtent }) => [reviewExtent, length_m]);
    for (const at of [[108], [108, 273], [191]]) {
      expect(lengths(read(drawn("#0060c0", { color: GREY, layer: "EF", lines: at.flatMap(axes) }), letters))).toEqual([[undefined, expect.closeTo(all, 1)]]);
    }
    // The other way round, a coloured valve makes no new pipe of a grey one.
    expect(lengths(read(drawn(GREY, { color: "#0060c0", layer: "EF", lines: [[140, 300, 146, 300], [140, 294, 140, 306], [146, 294, 146, 306]] }), letters))).toEqual([["background", expect.closeTo(all, 1)]]);
  });

  it("says the material and the insulation it read, which it orders no more than the size", () => {
    const reading = read([...proof, { ...grey, lines: [...lines(300), ...lines(400)] }, symbols("EF", 500)], [written("EF cuivre DN 40 calorifugé", 300, 298), written("EF PVC DN 40", 300, 398)]);
    const items = vectorItems(reading, "plan-fictif.pdf").filter(({ designation }) => designation.startsWith("EF"));
    expect(items.map(({ designation }) => designation)).toEqual([`EF · ${BACKGROUND_EXTENT}`, "EF"]);
    expect(items[0].evidence).toContain("Tailles lues : cuivre DN 40 (10,00 m, dont 10,00 m calorifugés), PVC DN 40 (10,00 m).");
  });

  it("is asked, as before, where its layer has no colour at all", () => {
    const { model, reading } = prepareVectorPage(sheet([...proof, grey], sizes));
    expect(reviewPlan({ model, reading }).questions).toMatchObject([{ proposal: { network: "EF" } }]);
  });
});

describe("a layer that says its network is not to lay", () => {
  const plan = (layer: string) => {
    const { model, reading } = prepareVectorPage(sheet([pipe("EF", 200), pipe(layer, 400, "#a05000")]));
    return reviewPlan({ model, reading });
  };

  it.each([["EU HORS PROJET", "EU"], ["2-ZZ-RES-EU EXISTANT", "EU"], ["ZZ_EU_EXISTANT", "EU"], ["EAU FROIDE EXISTANTE", "EF"], ["PLB_EU_EXISTANT", "EU"], ["EU A DEPOSER", "EU"], ["EU CONSERVE", "EU"], ["XREF$0$EU HORS LOT 2", "EU"],
    ["EAU CHAUDE SANITAIRE EXISTANTE", "ECS"], ["EU PVC DN100 EXISTANT", "EU"], ["EU ENTERRE EXISTANT", "EU"], ["EU EXISTANT SOUS DALLAGE", "EU"],
    ["EU ENTERREES EXISTANTES", "EU"], ["EU GRAVITAIRES EXISTANTES", "EU"], ["RESEAU ALIMENTATION EF EXISTANT", "EF"], ["ALIMENTATIONS EF EXISTANTES", "EF"],
    // As offices shorten them, where the short word means nothing else.
    ["EU_EXI", "EU"], ["ZZ_EU_EXI", "EU"], ["EXI-EU", "EU"], ["EAUX USEES EXI.", "EU"], ["EU_EXST", "EU"], ["EU EXISTING", "EU"], ["EU_DEMO", "EU"], ["EU_DEMOL", "EU"], ["EU_SUPPR", "EU"],
    ["EU_CONSERV", "EU"], ["EU EXISTANT NON REMPLACE", "EU"], ["EU NON REMPLACE", "EU"], ["EU EXI SOUS DALLAGE", "EU"]])(
    "sets %s aside, with its reason and the network it names", (layer, network) => {
      expect(measured(read([pipe("EF", 200), pipe(layer, 400, "#a05000")]))).toEqual([["EF", null, 10]]);
      const { questions, aside } = plan(layer);
      expect(questions).toEqual([]);
      expect(aside).toMatchObject([{ reason: "dit par le calque", existing: [network], answerable: true }]);
    });

  // A word this reading does not know may speak of works, or of a place, wherever it stands in the name.
  it.each(["EU BATIMENT EXISTANT", "DEV EU EXISTANT", "EU ZZ EXISTANT", "EU EXISTANT BATIMENT B", "EF DEPOSE-REPOSE", "EF DEPOSE & REPOSE", "EF DEPOSE PUIS REPOSE", "EF DEPOSE POUR REPOSE", "EU EXTENSION EXISTANT",
    "EF REPRISE EXISTANT", "EU NIVEAU EXISTANT", "EU R+1 EXISTANT", "EU SOUS DALLAGE EXISTANT", "EU DEVIATION EXISTANT", "DEVIATION EU EXISTANT", "EU PROLONGEMENT EXISTANT", "PROLONGEMENT EU EXISTANT",
    "EU REFECTION EXISTANT", "REFECTION EU EXISTANT", "EU EXISTANT A REFAIRE", "EU SANITAIRES EXISTANTS", "SANITAIRES EXISTANTS EU", "EF ALIMENTATION SANITAIRES EXISTANTS", "EF VANNES EXISTANTES",
    "ALIMENTATION EF DU RESEAU EXISTANT", "EF ALIMENTATION RESEAU EXISTANT", "EU BRANCHEMENT EXISTANT", "BRANCHEMENT EU EXISTANT", "EF LIAISON EXISTANTE", "EU EXISTANT VERS REGARD", "EU EXISTANT SUR RUE", "EU RACCORDEMENT A CONSERVER",
    "EU_BATIMENT_EXI", "EU_RACCORD EXI", "EU_EXI_DEP",
    // A code that means something else as often: « départ », « descente », « extraction », « consommation », a height.
    "EU_DEP", "DEP_EU", "PLB_EU_DEP.", "EU_DEP_01", "EU DEP R+1", "EAUX USEES DEP", "EU_EX", "EX_EU", "EU_ZONE EX", "EF_CONS", "EU_DEM", "EU_HL", "EU_H.L.", "EU (HL)", "EF_HS", "ZZ_EF_HS",
    // After the word it may stand for, as a status does.
    "EU_CHUTE_DEP", "EU_DESCENTE_DEP"])("asks about %s, which may be to lay", (layer) => {
    expect(measured(read([pipe("EF", 200), pipe(layer, 400, "#a05000")]))).toEqual([["EF", null, 10]]);
    const { questions, aside } = plan(layer);
    expect(aside).toEqual([]);
    expect(questions).toMatchObject([{ proposal: { network: /EF(?![A-Z])/.test(layer) ? "EF" : "EU" } }]);
    expect(signSentences(questions[0].proposal!.evidence.map((sign) => ({ ...sign, pages: [1] }))).map(({ text }) => text)).toContain("Le nom du calque ne dit pas clairement si ce réseau est à poser");
  });

  it.each(["EU raccord sur existant", "EU raccordement à l'existant", "EU RACCORDEMENT AU RESEAU EXISTANT", "EU SUR EU EXISTANT", "EU VERS EXISTANT", "EU EXISTANT A REMPLACER", "EU NEUF BATIMENT EXISTANT",
    "EU PROJET", "EU CONSERVATOIRE", "EU DEPOSITOIRE", "EU RACCORDEMENT SUR EXI", "EU_EXI A REMPLACER", "EU_NEUF_DEP", "EU_DEPART", "EU_DEPOT", "EU_CONSOLE", "EU_EXE", "EU_HSP", "EU_EXTENSION",
    // The name says what its code means.
    "DEP - DESCENTE EU", "DESCENTES EU (DEP)"])("counts %s: a word of new work, or of connection, is said of it, or no status at all", (layer) => {
    expect(measured(read([pipe("EF", 200), pipe(layer, 400, "#a05000")]))).toEqual([["EF", null, 10], ["EU", null, 10]]);
  });

  it("asks once for a layer drawn with several pens, whatever its labels say", () => {
    const { model, reading } = prepareVectorPage(sheet([pipe("EF", 200), pipe("EU_DEP", 400, "#a05000"), pipe("EU_DEP", 460, "#208020"), { ...pipe("EU_DEP", 520, "#a05000"), width: 2 }],
      [written("EU DN 100", 200, 398), written("EU DN 100", 400, 398), written("EU DN 100", 550, 398)]));
    expect(reviewPlan({ model, reading }).questions.map(({ ids, proposal }) => [proposal?.network, ids.length])).toEqual([["EU", 1]]);
    expect(measured(reading).filter(([network]) => network === "EU")).toEqual([]);
  });

  it("counts the « départ » of a loop whose « retour » is on the sheet, and of a loop only", () => {
    const counted = (...layers: string[]) => measured(read(layers.map((layer, at) => pipe(layer, 200 + 60 * at, `#a0500${at}`)))).reduce((sum, [, , metres]) => sum + Number(metres), 0);
    expect([counted("CHF_DEP", "CHF_RET"), counted("PLB_ECS_DEP", "PLB_ECS_RETOUR")]).toEqual([20, 20]);
    expect([counted("CHF_DEP", "EG_RET"), counted("CHF_EXI_DEP", "CHF_RET"), counted("EU_DEP", "EU_RET")]).toEqual([10, 10, 10]);
    // Both ways on one layer; « RET_DEP » may be a return taken away.
    expect([counted("CHF_DEP-RET"), counted("CVC_EG_DEP/RET"), counted("CHF_DEP", "CHF_RET", "CHF_RET_DEP")]).toEqual([10, 10, 20]);
  });

  /** A label above the pipe drawn at 200, its leader ending at `tip`. */
  const led = (tip: number): Drawn => ({ color: "#000000", layer: "ANNO", lines: [[300, 160, 320, tip]] });

  it("keeps its sizes from the pipes beside it", () => {
    expect(measured(read([pipe("EU", 200), pipe("EU EXISTANT", 212, "#a05000")], [written("EU DN 100", 300, 218)]))).toEqual([["EU", null, 10]]);
    expect(measured(read([pipe("EU", 200), pipe("EU EXISTANT", 195, "#a05000"), led(195)], [written("EU DN 100", 300, 158)]))).toEqual([["EU", null, 10]]);
  });

  describe("under the new pipe that replaces it, on its route", () => {
    const route: Line[] = [[100, 200, 667, 200], [400, 200, 400, 483.5]];
    const replaced = (layer: string, aside = 0): Drawn => ({ color: "#a05000", layer, lines: route.map(([x0, y0, x1, y1]): Line => [x0 - aside, y0 - aside, x1 - aside, y1 - aside]) }), laid: Drawn = { color: "#0060c0", layer: "EF", lines: route };
    const leaders: Drawn = { color: "#000000", layer: "ANNO", lines: [[200, 160, 220, 200], [440, 340, 400, 350]] };
    const named = [written("EF cuivre DN 40", 200, 158), written("EF cuivre DN 20", 440, 338)], along = [written("EF cuivre DN 40", 200, 198), written("EF cuivre DN 20", 402, 350)];
    const sizes = (drawings: readonly Drawn[], texts: readonly VectorText[]) => measured(read(drawings, texts)).filter(([, dn]) => dn !== null);

    it.each(["EF A DEPOSER", "EF EXISTANT", "PLAN|EF EXISTANT"])("leaves the new one its sizes, whichever is drawn first (%s)", (layer) => {
      for (const drawn of [[replaced(layer), laid], [laid, replaced(layer)], [replaced(layer, 0.3), laid]]) {
        expect(sizes([...drawn, leaders], named)).toEqual([["EF", 40, 10], ["EF", 20, 5]]);
        expect(sizes(drawn, along.slice(0, 1))).toContainEqual(["EF", 40, 15]);
      }
    });

    it("leaves it the size whose leader ends where it goes on from the old one", () => {
      expect(sizes([{ color: "#a05000", layer: "EF EXISTANT", lines: [[100, 200, 400, 200]] }, { ...laid, lines: [[400, 200, 667, 200]] }, { ...leaders, lines: [[380, 160, 400, 200]] }], [written("EF cuivre DN 40", 380, 158)])).toEqual([["EF", 40, 5]]);
      // Where the two only cross, nothing says which one it names.
      expect(sizes([{ color: "#a05000", layer: "EF EXISTANT", lines: [[400, 100, 400, 400]] }, { ...laid, lines: lines(200) }, { ...leaders, lines: [[380, 160, 400, 200]] }], [written("EF cuivre DN 40", 380, 158)])).toEqual([]);
    });
  });

  it.each(["EU EXISTANT", "EF EXISTANT", "EF A DEPOSER"])("keeps from the pipe beside it the size its own leader names, printed without its network (%s)", (layer) => {
    for (const [text, apart] of [["PVC Ø100", 3], ["PVC Ø100", 5], ["DN 100", 6], ["DN 100", 7]] as const) {
      expect(measured(read([pipe(layer, 200 - apart, "#a05000"), pipe("EF", 200), led(200 - apart)], [written(text, 300, 158)]))).toEqual([["EF", null, 10]]);
    }
    // A size whose leader ends on the new pipe, or on both, is the new one's.
    for (const apart of [0, 5]) expect(measured(read([pipe(layer, 200 - apart, "#a05000"), pipe("EF", 200), led(200)], [written("DN 100", 300, 158)]))).toEqual([["EF", 100, 10]]);
  });

  it.each(["EXISTANT", "A DEMOLIR", "AR-EXIST"])("leaves its size, printed without a network, to the new pipe along the walls of %s", (layer) => {
    const walls: Drawn = { color: "#000000", layer, lines: [...lines(180), ...lines(190)] };
    expect(measured(read([walls, pipe("EF", 200)], [written("DN 40", 300, 198)]))).toEqual([["EF", 40, 10]]);
    expect(measured(read([walls, pipe("EF", 200), { color: "#000000", layer: "ANNO", lines: [[300, 176, 330, 200]] }], [written("DN 40", 280, 175)]))).toEqual([["EF", 40, 10]]);
  });

  it.each(["EXISTANT", "A DEMOLIR", "DEMOLITION", "PLAN|EXISTANT", "EU EXISTANT", "EU BATIMENT EXISTANT"])("takes no size from the pipe of another network whose leader ends near %s", (layer) => {
    const label = [written("EF DN 40", 300, 158)], crossing: Drawn = { color: "#a05000", layer, lines: [[320, 100, 320, 400]] };
    expect(measured(read([pipe("EF", 200), crossing, led(199.7)], label))).toEqual([["EF", 40, 10]]);
    expect(measured(read([pipe("EF", 200), pipe(layer, 202, "#a05000"), led(201.2)], label))).toEqual([["EF", 40, 10]]);
  });

  it("takes no size from the new pipe of its own network, whatever its ink, where the leader ends nearer to that one", () => {
    for (const drawn of [[pipe("EU", 200)], [pipe("EU", 200, "#000000"), { color: "#0060c0", layer: "EU", lines: lines(600, 200) }]]) {
      expect(measured(read([...drawn, pipe("EU EXISTANT", 202, "#a05000"), led(200.3)], [written("EU DN 100", 300, 158)]))).toContainEqual(["EU", 100, 10]);
    }
  });

  it("is the pipe that short new tappings touch: they are counted, not taken for marks", () => {
    // Ten tappings of 0.45 m at 1/100, away from the new pipes of their network, on a pipe that is there already, whatever says so.
    const tappings = Array.from({ length: 10 }, (_, k): Line => [120 + 50 * k, 300, 120 + 50 * k, 287.24]), calibration = { page: 1, denominator: 100, source: "test" } as const;
    const drawn: Drawn = { color: "#0060c0", layer: "EF", lines: [...tappings, ...[600, 640, 680].flatMap((y) => lines(y))] };
    for (const [layer, color, note = ""] of [["EF EXISTANT", "#808080"], ["EXISTANT", "#808080"], ["RESEAUX EXISTANTS", "#000000"], ["EF", "#808080"], ["EF", "#0060c0", "EF existant conservé"]]) {
      expect(measured(read([{ color, layer, lines: lines(300) }, drawn], note ? [written(note, 300, 298)] : [], { calibration }))).toEqual([["EF", null, 65]]);
    }
    expect(measured(read([drawn], [], { calibration }))).toEqual([["EF", null, 60], ["EF", null, 5, "loose"]]);
  });

  it("gives its mark to no wall, nor to the rest of the sheet, which does not wait for it", () => {
    const reading = read([pipe("EF", 200), pipe("MURS EXISTANTS", 300, "#000000"), pipe("EU EXISTANT", 400, "#a05000")]);
    expect(groupOf(reading, "MURS EXISTANTS")).toMatchObject({ class: "mur" });
    expect(reading.counts.to_review).toBe(0);
    // A layer whose words are not clear is asked too, and holds back its network alone; one that names no network holds back all of it.
    expect(read([pipe("EF", 200), pipe("EU BATIMENT EXISTANT", 400, "#a05000")]).counts.to_review).toBe(0);
    for (const layer of ["RESEAUX BATIMENT EXISTANT", "EXISTANT", "A DEMOLIR", "RESEAUX EXISTANTS", "PLAN|EXISTANT"]) expect(read([pipe("EF", 200), pipe(layer, 400, "#a05000")]).counts.to_review).toBe(1);
  });
});

describe("who may name a pen the plan says is there already", () => {
  const drawings = [pipe("EF", 200), pipe("EU EXISTANT", 400, "#a05000")], { id } = groupOf(read(drawings), "EU EXISTANT");
  const answered = (answer: VectorClass) => read(drawings, [], { correspondences: new Map([[id, answer]]), correspondenceSource: "user" });

  it("adds no length for an automatic answer", () => {
    for (const source of ["decisions", "rule", "chatgpt"] as const) {
      const decisions = new Map([[id, { class: "EU" as const, confidence: source === "rule" ? null : 1, source }]]);
      expect(measured(read(drawings, [], { decisions }))).toEqual([["EF", null, 10]]);
    }
  });

  it("adds none for the labels printed along it", () => {
    expect(measured(read(drawings, [written("EU DN 100", 200, 398), written("EU DN 100", 400, 398), written("EU DN 100", 550, 398)]))).toEqual([["EF", null, 10]]);
  });

  it("counts it once the member names its network, and leaves it out when they agree with the plan", () => {
    expect(measured(answered("EU"))).toEqual([["EF", null, 10], ["EU", null, 10]]);
    expect(measured(answered("autre"))).toEqual([["EF", null, 10]]);
    expect(groupOf(answered("autre"), "EU EXISTANT")).toMatchObject({ class: "autre", source: "user", legendReview: "non_project" });
  });

  it.each(["EU_EXI", "EU_DEP"])("does as the member says of %s too", (layer) => {
    const drawn = [pipe("EF", 200), pipe(layer, 400, "#a05000")], pen = groupOf(read(drawn), layer).id;
    const said = (answer: VectorClass) => measured(read(drawn, [], { correspondences: new Map([[pen, answer]]), correspondenceSource: "user" }));
    expect(said("EU")).toEqual([["EF", null, 10], ["EU", null, 10]]);
    expect(said("autre")).toEqual([["EF", null, 10]]);
  });
});

describe("a legend row that says its network is not to lay", () => {
  // Rows of a legend: the sample, then its words.
  const row = (words: string, y: number, color: string): { drawn: Drawn; text: VectorText } => ({ drawn: { color, lines: [[40, y - 4, 80, y - 4], ...lines(y + 300)] }, text: written(words, 88, y) });
  const legendOf = (words: string) => {
    const rows = [row("Eau froide", 60, "#0060c0"), row(words, 84, "#a05000")], drawings = rows.map(({ drawn }) => drawn), texts = rows.map(({ text }) => text);
    const { model, reading } = prepareVectorPage(sheet([...drawings, { color: "#808080", lines: across(20, 600) }], texts));
    return { measured: measured(read(drawings, texts)), ...reviewPlan({ model, reading }) };
  };

  it.each(["Eaux usées hors projet", "Eaux usées hors marché", "Eaux usées à démolir", "Eaux usées existantes"])("sets « %s » aside, with its reason and its network", (words) => {
    const { measured: lengths, questions, aside } = legendOf(words);
    expect(lengths).toEqual([["EF", null, 10]]);
    expect(questions).toEqual([]);
    expect(aside.filter(({ existing }) => existing)).toMatchObject([{ reason: "dit par la légende", existing: ["EU"], answerable: true }]);
  });

  it("counts a row of new work", () => {
    expect(legendOf("Eaux usées à créer").measured).toEqual([["EF", null, 10], ["EU", null, 10]]);
  });

  it.each(["Eaux usées exi.", "Eaux usées existantes non remplacées"])("sets « %s » aside as well", (words) => {
    const { measured: lengths, questions, aside } = legendOf(words);
    expect([lengths, questions]).toEqual([[["EF", null, 10]], []]);
    expect(aside.filter(({ existing }) => existing)).toMatchObject([{ reason: "dit par la légende", existing: ["EU"] }]);
  });

  describe("in the colour of a network to lay", () => {
    // « Eaux usées » in one line, and the row under it in dashes of its colour, or in its width: both are on the plan.
    const EU = "#a05000", DASH = "6,4@0";
    const beside = (words: string, pen: Partial<Drawn> = { dash: DASH }, { color = EU, texts = [] as VectorText[] } = {}) => {
      const sample = (y: number, drawn: Partial<Drawn>, to: number): Drawn => ({ color: EU, ...drawn, lines: [[40, y - 4, 80, y - 4], ...lines(to)] });
      const drawings = [sample(60, { color: "#0060c0" }, 300), sample(84, {}, 400), sample(108, { color, ...pen }, 500)];
      const said = [written("Eau froide", 88, 60), written("Eaux usées", 88, 84), ...(words ? [written(words, 88, 108)] : []), ...texts];
      const { model, reading } = prepareVectorPage(sheet([...drawings, { color: "#808080", lines: across(20, 600) }], said)), { questions, aside } = reviewPlan({ model, reading });
      return { measured: measured(read(drawings, said)), aside: aside.filter(({ existing }) => existing), questions: questions.map(({ proposal }) => [proposal?.network, signSentences(proposal!.evidence.map((sign) => ({ ...sign, pages: [1] })))[0]?.text]) };
    };
    const HELD = [["EF", null, 10], ["EU", null, 10]], ALL = [["EU", null, 20], ["EF", null, 10]], UNCLEAR = "La légende ne dit pas clairement si ce réseau est à poser";

    it.each(["Branchement EU existant", "Branchement existant", "Liaison EU existante", "Liaison existante", "Réseau existant", "Existant", "Eaux usées dép.", "EU DEP", "EU EX", "EU (H.L.)", "Canalisation EU PVC existante"])(
      "asks about « %s » once, and counts the network to lay", (words) => {
        expect(beside(words)).toMatchObject({ measured: HELD, questions: [["EU", UNCLEAR]], aside: [] });
      });

    it.each([["Branchement EU", "existant"], ["Liaison", "existante"], ["Eaux usées", "dép. exi."]])("asks about « %s » and « %s », printed in two texts", (words, status) => {
      expect(beside(words, undefined, { texts: [written(status, 92 + 4.4 * words.length, 108)] })).toMatchObject({ measured: HELD, questions: [["EU", UNCLEAR]], aside: [] });
    });

    it.each(["Branchement EU à créer", "Raccordement EU sur existant", "Mur existant", "Regard EU existant", "Local EU existant", "VMC ex.", "Notes"])("leaves the pipes to lay alone for « %s »", (words) => {
      expect(beside(words).measured).toEqual(ALL);
    });

    it("tells its row by its width, and holds nothing of the network to lay when both are drawn alike", () => {
      expect(beside("Branchement existant", { width: 2 })).toMatchObject({ measured: HELD, questions: [["EU", UNCLEAR]] });
      expect(beside("Branchement existant", {}).measured).toEqual(ALL);
    });

    it("asks whatever its labels say of its size, and names no network for a row of its own colour that says none", () => {
      expect(beside("EU DEP", undefined, { texts: [written("EU DN 100", 200, 498), written("EU DN 100", 400, 498), written("EU DN 100", 550, 498)] }).measured).toEqual(HELD);
      expect(beside("Branchement existant", {}, { color: "#208020" })).toMatchObject({ measured: HELD, questions: [[null, "Le plan ne dit pas clairement si ce réseau est à poser"]] });
      expect(beside("Branchement EU existant", {}, { color: "#208020" })).toMatchObject({ measured: HELD, questions: [["EU", UNCLEAR]] });
    });

    it("holds nothing of a network for a round symbol of its colour, nor for a code the row spells out", () => {
      const circle = (x: number, y: number, r: number) => Array.from({ length: 12 }, (_, at): Line => [at, at + 1].flatMap((step) => [x + r * Math.cos((step * Math.PI) / 6), y + r * Math.sin((step * Math.PI) / 6)]) as unknown as Line);
      const rows = (words: string, sample: readonly Line[]) => measured(read([{ color: "#0060c0", lines: [[40, 56, 80, 56], ...lines(300)] }, { color: EU, lines: [[40, 80, 80, 80], ...lines(400), ...sample] }],
        [written("Eau froide", 88, 60), written("Eaux usées", 88, 84), written(words, 88, 108)])).map(([network]) => network).sort();
      const line: Line[] = [[40, 104, 80, 104]], NEW = ["EF", "EU"];
      expect(["Descente EU existante", "EU DEP"].map((words) => rows(words, circle(60, 104, 5)))).toEqual([NEW, NEW]);
      expect(["DEP : Descente EU", "Descente EU (DEP)", "Ex. : EU PVC Ø100"].map((words) => rows(words, line))).toEqual([NEW, NEW, NEW]);
      // Letters or end caps on a line make no symbol of it.
      const caps = [40, 58, 62, 80].map((x): Line => [x, 101, x, 107]);
      expect([rows("EU DEP", line), rows("EU DEP", [...line, ...caps]), rows("Descente EU DEP", line)]).toEqual(Array(3).fill(["EF"]));
    });

    it("reads « dép. » as a loop's supply over its « ret. »", () => {
      const loop = (first: string, second: string) => measured(read(["#0060c0", "#a05000", "#208020", "#c000c0"].map((color, at) => ({ color, lines: [[40, 56 + 24 * at, 80, 56 + 24 * at], ...lines(300 + 60 * at)] })),
        [...["Eau froide", "Eaux usées", "Chauffage", "Chauffage"].map((words, at) => written(words, 88, 60 + 24 * at)), written(first, 132, 108), written(second, 132, 132)])).find(([network]) => network === "HW")?.[2];
      expect([loop("dép.", "ret."), loop("dép.", "neuf"), loop("dép. exi.", "ret.")]).toEqual([20, 10, 10]);
    });

    it("takes no row of the column beside for its own status", () => {
      // The samples after their texts, and another column, its own samples in black.
      const legend = (words: string, x: number, sample = true) => measured(read([["#0060c0", 60], [EU, 84], ["#208020", 108]].map(([color, y], at): Drawn => ({ color: String(color), lines: [[60, Number(y) - 4, 100, Number(y) - 4], ...lines(300 + 100 * at)] }))
        .concat(sample ? [{ color: "#000000", dash: DASH, lines: [[x + 90, 80, x + 130, 80]] }] : []), [written("EF", 40, 60), written("EU", 40, 84), written("EP", 40, 108), written(words, x, 84)])).map(([network]) => network).sort();
      for (const words of ["Réseau existant", "Branchement existant", "DEP", "Tuyauterie déposée"]) expect(legend(words, 130)).toEqual(["EF", "EP", "EU"]);
      expect(legend("Branchement EP existant", 110)).toEqual(["EF", "EP", "EU"]);
      expect([legend("DEP", 110, false), legend("branchement existant", 110, false)]).toEqual([["EF", "EP"], ["EF", "EP"]]);
    });

    it("makes no legend by itself: « EU DEP » beside a drop of the plan is a label", () => {
      const texts = [written("EU DEP", 88, 404)], drawn: Drawn[] = [{ color: EU, layer: undefined, lines: [[40, 400, 80, 400], ...lines(400)] }];
      expect(prepareVectorPage(sheet(drawn, texts)).reading.groups.map(({ legendReview }) => legendReview ?? null)).toEqual([null]);
    });
  });
});
