import { describe, expect, it } from "vitest";

import {
  capitalTerms,
  COUNT_MARK_LABEL_METHOD,
  COUNT_MARK_LABEL_OCR_METHOD,
  fallbackTerms,
  labelKeep,
  labelLines,
  labelPageMarks,
  labelPageMissesTerms,
  labelPageReadable,
  locatableObservations,
  observationTerms,
  ocrLabelLines,
  prepareLabelSearch,
  quotedTerms,
} from "./count-mark-labels";
import type { VectorPageExtraction, VectorText } from "./vectors/extraction";
import { textCentre } from "./vectors/geometry";

// A fictional sheet of 800 × 600 points: text runs only, as pdf.js gives them (x, y: baseline start, top-left origin).
const text = (str: string, x: number, y: number, height = 8, angle = 0): VectorText =>
  ({ str, x, y, width: str.length * height * 0.6, height, angle });
function sheet(texts: VectorText[], imageCoverage = 0): VectorPageExtraction {
  return {
    page: 1, pages: 1, width: 800, height: 600, userUnit: 1, rotate: 0, layers: [], groups: [], texts, paths: [],
    points: new Float32Array(),
    counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: imageCoverage ? 1 : 0, imageCoverage },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}
const frame = { width: 800, height: 600 };
const observation = (evidence: string, ordinal = 1, page = 1) => ({ ordinal, page, evidence, confidence: 0.8 });
// The labels of a drawing over its middle: one every 45 points across it (rooms, dimensions, notes of the plan).
const drawing = Array.from({ length: 60 }, (_, index) => text(`P${index}`, 140 + (index % 12) * 45, 110 + Math.floor(index / 12) * 80));
// A scan's own text: its title block in the lower right corner, a notes column on the right edge, a stamp.
const scanText = [...Array.from({ length: 30 }, (_, index) => text(`Cartouche ${index}`, 640, 520 + (index % 10) * 7)),
  ...Array.from({ length: 30 }, (_, index) => text(`Note ${index} WC`, 700, 20 + index * 16)), text("VISA", 400, 300)];
// A label written on stacked lines, each a text height and a quarter below the one above (as plans print them).
const stacked = (lines: string[], x: number, y: number) => lines.map((str, index) => text(str, x, y + index * 10));
const locate = (extraction: VectorPageExtraction, observations: ReturnType<typeof observation>[], label = "WC suspendu (fictif)",
  quantity: number | null = null) => labelPageMarks({ extraction, frame, page: 1, itemId: "poste-wc", label, observations,
    fallbackAllowance: quantity });

describe("what an observation cites", () => {
  it("takes the words written in capitals when nothing is quoted, plan vocabulary aside", () => {
    expect(observationTerms("Le schéma type H du sanitaire femmes indique un LAVABO et un LM.", "Lavabo (fictif)"))
      .toEqual(["LAVABO", "LM"]);
    expect(observationTerms("Le schéma type D indique deux LAVABO et deux LM.", "Lavabo (fictif)")).toEqual(["LAVABO", "LM"]);
    expect(observationTerms("Schéma TYPE E : alimentation DN 20 en PER, ET retour EF.", "WC suspendu (fictif)"))
      .toEqual(fallbackTerms("WC suspendu (fictif)"));
    expect(observationTerms("Deux « WC » près du LAVABO", "WC suspendu (fictif)")).toEqual(["WC"]);
  });

  it("reads the quoted terms first, each once, and skips quotes without a word", () => {
    expect(quotedTerms("Le schéma du bloc fictif montre deux « WC » en haut et deux « wc » en bas, repère « 2 »."))
      .toEqual(["WC"]);
    expect(quotedTerms("Libellés “LAVABO” et \"LM\" lus sur les schémas fictifs")).toEqual(["LAVABO", "LM"]);
  });

  it("falls back on the poste's label and its organ's aliases only when nothing is quoted", () => {
    expect(observationTerms("Quatre appareils comptés sur le schéma fictif", "WC suspendu (fictif)"))
      .toEqual(["WC suspendu (fictif)", "WC", "cuvette"]);
    expect(observationTerms("Quatre « WC » comptés", "Lavabo (fictif)")).toEqual(["WC"]);
    expect(fallbackTerms("Lavabo (fictif)")).toContain("vasque");
  });
});

describe("the observations a reading lets locate", () => {
  const base = { role: "contribution", source: "model", page: 2, method: "symbol_count", unit: "u", evidence: "« WC »", confidence: 0.9 };

  it("keeps the counted contributions of a measured answer of a poste counted in pieces, with their ordinal", () => {
    const answer = { outcome: "measured", observations: [base, { ...base, role: "candidate" }, { ...base, method: "annotation", unit: "ml" },
      { ...base, source: "vector" }, { ...base, page: null }, { ...base, method: "table_reading", unit: "U", page: 3 }] };
    expect(locatableObservations(answer, "u").map(({ ordinal, page }) => [ordinal, page])).toEqual([[1, 2], [6, 3]]);
    expect(locatableObservations(answer, "ml")).toEqual([]);
    expect(locatableObservations({ ...answer, outcome: "uncertain" }, "u")).toEqual([]);
    expect(locatableObservations({ outcome: "measured", observations: [{ ...base, ordinal: 4 }] }, "U")[0].ordinal).toBe(4);
    // A poste without a sealed unit is not counted in pieces, whatever its observation counts: the command refuses it too.
    expect(locatableObservations({ outcome: "measured", observations: [base] }, null)).toEqual([]);
  });
});

describe("the label locator on a vector page", () => {
  it("reuses a page's postings across observations, preserving plurals, line order and compound boundaries", () => {
    let unrelatedReads = 0;
    const line = (source: VectorText) => ({ line: source, runs: [{ text: source, start: 0, end: source.str.length }] });
    const others = Array.from({ length: 170 }, (_, i) => line({
      ...text("Hall", i * 10, 55),
      get str() { unrelatedReads++; return "Hall"; },
    }));
    const lines = [
      line(text("LAVABOS", 70, 180)), ...others, line(text("Évier", 40, 100)),
      line(text("LAVABOX", 60, 120)), line(text("EU-EV", 70, 30)), line(text("Eaux usées", 70, 45)),
    ];
    const find = prepareLabelSearch(lines, () => true);
    for (let i = 0; i < 5; i++) expect(find(["absent"])).toEqual([]);
    unrelatedReads = 0;
    expect(find(["evier", "Lavabo", "LAVABOS"]).map(({ text }) => text)).toEqual(["LAVABOS", "Évier", "LAVABOX"]);
    expect(find(["evier", "Lavabo"], true).map(({ text }) => text)).toEqual(["LAVABOS"]);
    expect(find(["EU"])).toEqual([]);
    expect(find(["EU-EV"])).toHaveLength(1);
    expect(find(["Eau usée"])).toHaveLength(1);
    expect(find(["Salle de bain"])).toHaveLength(0);
    expect(unrelatedReads).toBe(0);
    const image = ocrLabelLines([{ text: text("Douche", 40, 180), confidence: 0.6 }]);
    expect(find(["Douche"])).toHaveLength(0);
    const reread = prepareLabelSearch([...lines, ...image], () => true);
    for (let i = 0; i < 4; i++) expect(reread(["Douche"])[0]?.ocr?.confidence).toBe(0.6);
  });

  it("keeps dense occurrences distinct and joins duplicates even across the search bands", () => {
    const texts = Array.from({ length: 150 }, (_, i) => text("WC", 20 + i * 13, 24 + i * 24));
    const repeated = [texts[4], texts[72], text("WC", texts[66].x, texts[66].y + 3)];
    const lines = [...texts, ...repeated].map((source) => ({
      line: source, runs: [{ text: source, start: 0, end: source.str.length }],
    }));
    const ocr = ocrLabelLines([{ text: texts[132], confidence: 0.6 }, { text: text("WC", 40, 100), confidence: 0.9 }]);
    const find = prepareLabelSearch([...lines, ...ocr], () => true);
    const first = find(["WC"]);
    expect(first).toHaveLength(151);
    expect(first[132].ocr).toBeUndefined();
    expect(first.at(-1)?.ocr?.confidence).toBe(0.9);
    expect(find(["absent"])).toEqual([]);
    expect(find(["WC"])).toEqual(first);
  });

  it("proposes every whole-token occurrence of the quoted term, case and accents ignored, more than counted included", () => {
    const page = sheet([text("WC", 100, 100), text("wc", 300, 100), text("Wc PMR", 500, 100), text("WCX", 100, 300),
      text("lavabo", 200, 300)]);
    const { marks, located } = locate(page, [observation("Deux « WC » comptés sur le schéma fictif")]);
    expect(marks).toHaveLength(3);
    expect([...located]).toEqual([1]);
    const [first] = marks;
    expect(first.proposals[0]).toMatchObject({ item_id: "poste-wc", state: "proposed", method: COUNT_MARK_LABEL_METHOD,
      observation_ordinal: 1, raw_frame: "visible_page_points", source_ref: "texte:WC", confidence: 0.8 });
    // The box is the text's own run, normalised to the visible page; the centre is inside it.
    expect(first.box![0]).toBeCloseTo(100 / 800);
    expect(first.box![3]).toBeCloseTo(100 / 600);
    expect(first.x).toBeGreaterThan(first.box![0]);
    expect(first.x).toBeLessThan(first.box![2]);
  });

  it("matches accented and multi-word terms and a plan's plural", () => {
    const page = sheet([text("LAVE-MAINS", 100, 100), text("Lave mains", 300, 100), text("ÉVIERS", 500, 100)]);
    expect(locate(page, [observation("« lave-mains »")]).marks).toHaveLength(2);
    expect(locate(page, [observation("« évier »")]).marks).toHaveLength(1);
  });

  it("finds the aliases when nothing is quoted, and nothing when a quote is absent from the plan", () => {
    const page = sheet([text("CUVETTE", 100, 100), text("WC", 300, 100)]);
    expect(locate(page, [observation("Comptés sur le schéma fictif")], undefined, 2).marks).toHaveLength(2);
    expect(locate(page, [observation("Deux « LM » lus")]).marks).toEqual([]);
  });

  it("proposes the fallback terms only within the answer's counted quantity, past what the other observations propose", () => {
    // Two places the reading quoted, and plain « WC » labels elsewhere that only the poste's own terms find.
    const quoted = [text("WC PMR", 100, 100), text("WC PMR", 300, 100)];
    const plain = (count: number) => Array.from({ length: count }, (_, index) => text("WC", 100 + 60 * index, 400));
    const observations = [observation("Deux « WC PMR » fictifs", 1), observation("Deux autres appareils fictifs", 2)];
    // The fallback adds two places to the two quoted ones: within a quantity of 4, all are proposed, the quoted ones linked
    // to both observations.
    const within = locate(sheet([...quoted, ...plain(2)]), observations, undefined, 4).marks;
    expect(within).toHaveLength(4);
    expect(within[0].proposals.map((proposal) => proposal.observation_ordinal)).toEqual([1, 2]);
    // It would add eight places for a quantity of 4: it proposes nothing, the quoted places stay.
    const past = locate(sheet([...quoted, ...plain(8)]), observations, undefined, 4);
    expect(past.marks).toHaveLength(2);
    expect([...past.located]).toEqual([1]);
    // Without a known quantity, the fallback proposes nothing.
    expect(locate(sheet(plain(2)), [observation("Deux appareils fictifs")]).marks).toEqual([]);
  });

  it("proposes the fallback places of a poste of one unit found at two places, not at four", () => {
    // Two places for one: both proposed, the member keeps the right one (FALLBACK_SURPLUS). Four: none.
    const plain = (count: number) => Array.from({ length: count }, (_, index) => text("WC", 100 + 100 * index, 300));
    expect(locate(sheet(plain(2)), [observation("Un appareil fictif")], undefined, 1).marks).toHaveLength(2);
    expect(locate(sheet(plain(4)), [observation("Un appareil fictif")], undefined, 1).marks).toEqual([]);
  });

  it("lets the fallback join a label of several lines another observation already marked on another of its lines", () => {
    // One label on two lines: the reading quoted its second line, the poste's own terms find its first.
    const page = sheet([...stacked(["WC", "réf R99"], 100, 100), text("WC", 500, 400)]);
    const { marks } = locate(page, [observation("Repère « réf R99 »", 1), observation("Deux appareils fictifs", 2)], undefined, 2);
    expect(marks).toHaveLength(2);
    expect(marks[0].proposals.map((proposal) => proposal.observation_ordinal)).toEqual([1, 2]);
    expect(marks[1].proposals.map((proposal) => proposal.observation_ordinal)).toEqual([2]);
    // With a quantity of 1, the label already marked adds nothing and the other « WC » is the one place added.
    expect(locate(page, [observation("Repère « réf R99 »", 1), observation("Deux appareils fictifs", 2)], undefined, 1).marks)
      .toHaveLength(2);
  });

  it("leaves out the rows under a legend heading", () => {
    const page = sheet([text("LÉGENDE", 600, 400), text("WC", 600, 420), text("WC", 100, 100)]);
    const { marks } = locate(page, [observation("« WC »")]);
    expect(marks).toHaveLength(1);
    expect(marks[0].x).toBeLessThan(0.5);
  });

  it("keeps isolated callouts over a background image without locating a real column or a row under a heading", () => {
    // Two aligned sample rows, a separate heading, then two isolated codes beside leaders in the drawing.
    const rows = [text("EF", 40, 60), text("EU", 40, 84), text("EU", 320, 260), text("EF", 460, 360)];
    const page: VectorPageExtraction = {
      ...sheet([...drawing, ...rows, ...rows.map(({ x, y }) => text("WC", x + 24, y - 8, 4)),
        text("LÉGENDE", 640, 495), text("WC", 650, 512)], 1),
      groups: [{ layer: null, color: "#0000ff", width: 0.5, dash: null }],
      paths: rows.map((_, i) => ({ group: 0, start: 2 * i, count: 2, closed: false })),
      points: Float32Array.from(rows.flatMap(({ x, y }) => [x + 16, y - 4, x + 58, y - 4])),
    };
    const keep = labelKeep(page);
    expect(rows.map((row) => keep(textCentre(row)))).toEqual([false, false, true, true]);
    const { marks } = locate(page, [observation("« WC »")]);
    expect(marks.map((mark) => Math.round(mark.x * frame.width))).toEqual([346, 486]);
  });

  it.each(["LÉGENDE:", "LÉGENDES", "Légende – plomberie"])("keeps a single sample below %s out of the installation", (heading) => {
    const page: VectorPageExtraction = {
      ...sheet([...drawing, text(heading, 40, 40), text("EF", 40, 60), text("WC", 64, 52, 4), text("WC", 550, 450)], 1),
      groups: [{ layer: null, color: "#0000ff", width: 0.5, dash: null }],
      paths: [{ group: 0, start: 0, count: 2, closed: false }],
      points: Float32Array.from([56, 56, 98, 56]),
    };
    const { marks } = locate(page, [observation("« WC »")]);
    expect(marks.map((mark) => Math.round(mark.x * frame.width))).toEqual([555]);
  });

  it("leaves out a legend row on a layered page too, and locates nothing on a page that hides a layer", () => {
    // Three legend rows of the networks, each its sample stroke then its text (as legend.test.ts draws them), on a layer;
    // a « WC » printed inside the legend, another on the plan.
    const rows = [["Eau froide (EF)", "#0000ff"], ["Eaux usées et eaux vannes", "#ff8000"], ["Retour eau glacée", "#00ffff"]];
    const legendText = (str: string, x: number, y: number): VectorText => ({ str, x, y, width: 0.55 * 8 * str.length, height: 8, angle: 0 });
    const layered: VectorPageExtraction = {
      ...sheet([...rows.map(([label], row) => legendText(label, 88, 60 + 24 * row)), text("WC", 36, 100, 4), text("WC", 500, 400)]),
      layers: [{ id: "plan", name: "Plan", visible: true }],
      groups: rows.map(([, color]) => ({ layer: "plan", color, width: 0.5, dash: null })),
      paths: rows.map((_, row) => ({ group: row, start: 2 * row, count: 2, closed: false })),
      points: Float32Array.from(rows.flatMap((_, row) => [40, 56 + 24 * row, 80, 56 + 24 * row])),
      counts: { operators: 0, strokePaths: 3, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 } };
    const { marks } = locate(layered, [observation("« WC »")]);
    expect(marks.map((mark) => Math.round(mark.x * 800))).toEqual([505]);
    const hiding = { ...layered, layers: [...layered.layers, { id: "masque", name: "Masque", visible: false }] };
    expect(labelPageReadable(hiding, frame)).toBe(false);
    expect(locate(hiding, [observation("« WC »")]).marks).toEqual([]);
  });

  it("counts an observation located only by a proposal it keeps", () => {
    const page = sheet([text("WC", 100, 100)]);
    const nine = Array.from({ length: 9 }, (_, index) => observation("« WC »", index + 1));
    const { marks, located } = locate(page, nine);
    expect(marks[0].proposals).toHaveLength(8);
    expect([...located].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("makes one mark of one place cited by two observations, each linked", () => {
    const page = sheet([text("WC", 100, 100)]);
    const { marks } = locate(page, [observation("« WC »", 1), observation("« wc » du groupe bas", 2), observation("« WC »", 3, 2)]);
    expect(marks).toHaveLength(1);
    expect(marks[0].proposals.map((proposal) => proposal.observation_ordinal)).toEqual([1, 2]);
    expect(new Set(marks[0].proposals.map((proposal) => proposal.source_key)).size).toBe(2);
  });

  it("locates nothing on a scan, nor on a page of another size", () => {
    const words = [text("WC", 100, 100)];
    expect(labelPageReadable(sheet([], 1), frame)).toBe(false);
    expect(locate(sheet([], 1), [observation("« WC »")]).marks).toEqual([]);
    expect(labelPageMarks({ extraction: sheet(words), frame: { width: 600, height: 800 }, page: 1, itemId: "poste-wc", label: "WC",
      observations: [observation("« WC »")] }).marks).toEqual([]);
  });

  it("reads the text drawn over a picture covering the whole page", () => {
    // A plan whose background is one full-page image, its labels in the text layer on top.
    const page = sheet([...drawing, text("WC", 200, 150), text("WC", 500, 400), text("LAVABO", 300, 200)], 1);
    expect(labelPageReadable(page, frame)).toBe(true);
    expect(locate(page, [observation("Deux « WC » fictifs")]).marks).toHaveLength(2);
  });

  it("locates nothing on a scan whose text is only its title block, notes and stamp", () => {
    const page = sheet([...scanText, text("WC", 300, 200)], 1);
    expect(labelPageReadable(page, frame)).toBe(false);
    expect(locate(page, [observation("Deux « WC » fictifs")]).marks).toEqual([]);
    // The same text on a drawn page (no picture under it) is read.
    expect(locate(sheet([...scanText, text("WC", 300, 200)]), [observation("Deux « WC » fictifs")]).marks.length).toBeGreaterThan(1);
  });

  // Merged lines keep their source runs: a cited term is placed within its own run, never by the merged line's average.
  const run = (str: string, x: number, y: number, width: number, angle = 0): VectorText => ({ str, x, y, width, height: 8, angle });
  const span = (texts: VectorText[], evidence: string) => {
    const { marks } = locate(sheet(texts), [observation(evidence)]);
    expect(marks).toHaveLength(1);
    return marks[0].box!.map((value, index) => Math.round(value * (index % 2 ? 600 : 800) * 10) / 10);
  };

  it("places a term on its own run of a merged line whose runs have other widths and gaps", () => {
    expect(span([run("iiiiiiii", 100, 100, 16), run("WC", 124, 100, 14), run("WWWWWWWW", 146, 100, 64)], "« WC »"))
      .toEqual([124, 92, 138, 100]);
  });

  it("spans the runs a term crosses, the space between them placing nothing", () => {
    expect(span([run("LAVE", 100, 100, 20), run("MAINS", 128, 100, 40)], "« lave-mains »")).toEqual([100, 92, 168, 100]);
    // Upward runs (a text turned a quarter left): the same, along their own direction.
    expect(span([run("LAVE", 400, 300, 20, -Math.PI / 2), run("MAINS", 400, 272, 40, -Math.PI / 2)], "« lave-mains »"))
      .toEqual([392, 232, 400, 300]);
  });

  it("centres an obliquely turned run on its glyphs, its box the page-aligned box around them", () => {
    const oblique = run("WC", 200, 200, 16, Math.PI / 6);
    const [mark] = locate(sheet([oblique]), [observation("« WC »")]).marks;
    const centre = textCentre(oblique);
    expect(mark.x * 800).toBeCloseTo(centre.x);
    expect(mark.y * 600).toBeCloseTo(centre.y);
  });


  it("finds a quote written on two or three stacked lines, boxed over the lines it crosses", () => {
    const page = sheet([...stacked(["Repère", "BECS 15L"], 100, 100), ...stacked(["Repère", "BECS 15L"], 400, 300),
      text("Repère BECS 15L", 600, 500), ...stacked(["Ballon ECS", "Fictif Modèle", "30L"], 100, 400)]);
    const fifteen = locate(page, [observation("Trois « Repère BECS 15L » fictifs")]).marks;
    expect(fifteen).toHaveLength(3);
    const first = fifteen.find((mark) => mark.box![0] * 800 < 200)!;
    // The box holds both lines of the first label: from the top of « Repère » to the baseline of « BECS 15L ».
    expect(first.box![1] * 600).toBeLessThan(100);
    expect(first.box![3] * 600).toBeCloseTo(110);
    expect(first.proposals[0].source_ref).toBe("texte:Repère BECS 15L");
    expect(locate(page, [observation("Un « Ballon ECS Fictif Modèle 30L »")]).marks).toHaveLength(1);
    // The lines are read from top to bottom: the other order is not what the plan writes.
    expect(locate(page, [observation("« BECS 15L Repère »")]).marks).toEqual([]);
  });

  it("joins no lines too far apart, beside each other, or past a label's height of lines", () => {
    const page = sheet([text("Repère", 100, 100), text("BECS 15L", 100, 125), text("Repère", 300, 100), text("BECS 15L", 400, 110),
      ...stacked(["Note fictive", "un", "deux", "trois", "Repère", "BECS 15L"], 600, 200)]);
    expect(locate(page, [observation("« Repère BECS 15L »")]).marks).toEqual([]);
  });

  it("keeps the stacked labels of distinct fixtures apart", () => {
    // A schematic prints « WC » above « WC »: two fixtures, two places.
    const { marks } = locate(sheet(stacked(["WC", "WC"], 100, 100)), [observation("Deux « WC » fictifs")]);
    expect(marks).toHaveLength(2);
  });

  it("matches a term only on whole compounds, a hyphen or a slash joining two tokens into one", () => {
    const page = sheet([text("Tampon de visite EU", 100, 100), text("Tampon de visite EU-EV", 100, 200), text("Tampon de visite EU/EV", 100, 300),
      ...stacked(["Tampon de visite", "EU-EV"], 400, 100), ...stacked(["Tampon de visite", "EU"], 400, 300)]);
    expect(locate(page, [observation("Quatre « Tampon de visite EU » fictifs")]).marks.map((mark) => mark.proposals[0].source_ref))
      .toEqual(["texte:Tampon de visite EU", "texte:Tampon de visite EU"]);
    expect(locate(page, [observation("Trois « Tampon de visite EU-EV »")]).marks).toHaveLength(3);
    expect(locate(page, [observation("« EV »")]).marks).toEqual([]);
  });

  it("keeps finding a word that is no network code inside a compound, and a code before a number", () => {
    const page = sheet([text("WC/LAVABO", 100, 100), text("WC-PMR", 300, 100), text("LAV-01", 500, 100), text("EU-1", 100, 300),
      text("EU-EV", 300, 300)]);
    expect(locate(page, [observation("Deux « WC » fictifs")]).marks).toHaveLength(2);
    expect(locate(page, [observation("Un « LAV » fictif")]).marks).toHaveLength(1);
    expect(locate(page, [observation("Un « EU » fictif")]).marks.map((mark) => mark.proposals[0].source_ref)).toEqual(["texte:EU"]);
  });

  it("reads a quote of a label of three lines whole, and still not a sentence", () => {
    const page = sheet(stacked(["Tampon de visite", "ht 1.1 m R99"], 100, 100));
    expect(locate(page, [observation("La flèche « Tampon de visite ht 1.1 m R99 » pointe le réseau fictif")]).marks).toHaveLength(1);
    expect(quotedTerms("« prévoir un tampon de visite à chaque changement de direction du réseau fictif »")).toEqual([]);
  });

  it("reads the capital words of an evidence whose long quote the page does not hold", () => {
    const page = sheet([text("ATTENTE", 100, 100), text("SIPHON", 300, 100), ...stacked(["Évacuation fictive des condensats", "ATTENTE AVEC SIPHON DE SOL"], 100, 300)]);
    // Quoted whole as the plan writes it (more than six words): only that label.
    expect(locate(page, [observation("Une flèche désigne « Évacuation fictive des condensats – ATTENTE AVEC SIPHON DE SOL »")]).marks).toHaveLength(1);
    // Quoted otherwise: its capital words, as before long quotes were searched.
    expect(locate(page, [observation("Une flèche désigne « Évacuation fictive du réseau – ATTENTE AVEC SIPHON DE SOL »")]).marks
      .map((mark) => mark.proposals[0].source_ref).sort()).toEqual(["texte:ATTENTE", "texte:ATTENTE", "texte:SIPHON", "texte:SIPHON", "texte:SOL"]);
  });

  it("never searches a lone function word, whether written in capitals or quoted", () => {
    expect(capitalTerms("Une flèche désigne une ATTENTE AVEC SIPHON DE SOL fictive.")).toEqual(["ATTENTE", "SIPHON", "SOL"]);
    expect(quotedTerms("Repères « de » et « à la » puis « Siphon de sol »")).toEqual(["Siphon de sol"]);
    // Every lowercase « de » of a plan is the whole token « DE »: none is proposed.
    const page = sheet([text("Tampon de visite", 100, 100), text("Siphon de sol", 100, 200), text("descente de EP", 100, 300)]);
    const { marks } = locate(page, [observation("Une ATTENTE AVEC SIPHON DE SOL fictive")], "Attente fictive");
    expect(marks.map((mark) => mark.proposals[0].source_ref)).toEqual(["texte:Siphon", "texte:sol"]);
  });

  it("follows a turned text run", () => {
    const page = sheet([text("WC", 400, 300, 8, -Math.PI / 2)]);
    const [mark] = locate(page, [observation("« WC »")]).marks;
    // Upward text: the run rises from its baseline start, its glyphs on the baseline's side the text centre lies (textCentre).
    expect(mark.box![1]).toBeLessThan(300 / 600);
    expect(mark.box![3]).toBeCloseTo(300 / 600);
    expect(mark.box![2]).toBeCloseTo(400 / 800);
    expect(mark.box![0]).toBeCloseTo((400 - 8) / 800);
  });
});

describe("the label locator on the words read in a page's images", () => {
  // A word read by OCR, as count-mark-label-ocr.ts gives it: an upright run whose box is the word's.
  const read = (str: string, x: number, y: number, confidence: number) => ({ text: text(str, x, y, 10), confidence });

  it("proposes an occurrence read in an image as label_ocr, at the lower of the observation's and the word's confidence", () => {
    const extraction = sheet([text("WC", 100, 100)]);
    const lines = [...labelLines(extraction.texts), ...ocrLabelLines([read("WC", 500, 400, 0.6), read("LAVABO", 500, 450, 0.99)])];
    const { marks, located } = labelPageMarks({ extraction, frame, page: 1, itemId: "poste-wc", label: "WC suspendu (fictif)",
      observations: [observation("Trois « WC » fictifs")], lines });
    expect(marks.map((mark) => mark.proposals[0].method)).toEqual([COUNT_MARK_LABEL_METHOD, COUNT_MARK_LABEL_OCR_METHOD]);
    expect(marks.map((mark) => mark.proposals[0].confidence)).toEqual([0.8, 0.6]);
    expect(marks[1].proposals[0].source_ref).toBe("image:WC");
    expect(marks[1].x).toBeCloseTo((500 + 6) / 800);
    expect(located).toEqual(new Set([1]));
  });

  it("keeps the text layer's occurrence when a word read in an image covers the same place", () => {
    const extraction = sheet([text("WC", 100, 100)]);
    const lines = [...labelLines(extraction.texts), ...ocrLabelLines([read("WC", 100, 101, 0.9)])];
    const { marks } = labelPageMarks({ extraction, frame, page: 1, itemId: "poste-wc", label: "WC suspendu (fictif)",
      observations: [observation("Un « WC » fictif")], lines });
    expect(marks.map((mark) => mark.proposals[0].method)).toEqual([COUNT_MARK_LABEL_METHOD]);
  });

  it("finds a quote on words read stacked in an image, at the lowest of their confidences", () => {
    const extraction = sheet([]);
    const lines = ocrLabelLines([read("Repère", 300, 300, 0.95), read("BECS 15L", 300, 312, 0.7), read("WC", 600, 300, 0.9)]);
    const { marks } = labelPageMarks({ extraction, frame, page: 1, itemId: "poste-ballon", label: "Ballon (fictif)",
      observations: [observation("Un « Repère BECS 15L » fictif")], lines });
    expect(marks).toHaveLength(1);
    expect(marks[0].proposals[0]).toMatchObject({ method: COUNT_MARK_LABEL_OCR_METHOD, confidence: 0.7, source_ref: "image:Repère BECS 15L" });
  });

  it("locates the words of a page whose text layer is empty", () => {
    const extraction = sheet([]);
    const { marks } = labelPageMarks({ extraction, frame, page: 1, itemId: "poste-wc", label: "WC suspendu (fictif)",
      observations: [observation("Un « WC » fictif")], lines: ocrLabelLines([read("WC", 300, 300, 0.95)]) });
    expect(marks).toHaveLength(1);
  });

  it("reads a page's images only when a cited term has no text occurrence there", () => {
    const extraction = sheet([text("WC", 100, 100), text("LAVABO", 100, 200)]);
    const input = (evidence: string) => ({ lines: labelLines(extraction.texts), keep: labelKeep(extraction), page: 1,
      answers: [{ label: "WC suspendu (fictif)", observations: [observation(evidence)] }] });
    expect(labelPageMissesTerms(input("Deux « WC » et un « LAVABO »"))).toBe(false);
    expect(labelPageMissesTerms(input("Deux « WC » et un « LM »"))).toBe(true);
    expect(labelPageMissesTerms({ ...input("Un « LM »"), page: 2 })).toBe(false);
  });
});
