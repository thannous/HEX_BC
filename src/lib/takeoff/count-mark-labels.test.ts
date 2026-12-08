import { describe, expect, it } from "vitest";

import {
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
const locate = (extraction: VectorPageExtraction, observations: ReturnType<typeof observation>[], label = "WC suspendu (fictif)") =>
  labelPageMarks({ extraction, frame, page: 1, itemId: "poste-wc", label, observations });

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
    expect(locate(page, [observation("Comptés sur le schéma fictif")]).marks).toHaveLength(2);
    expect(locate(page, [observation("Deux « LM » lus")]).marks).toEqual([]);
  });

  it("leaves out the rows under a legend heading", () => {
    const page = sheet([text("LÉGENDE", 600, 400), text("WC", 600, 420), text("WC", 100, 100)]);
    const { marks } = locate(page, [observation("« WC »")]);
    expect(marks).toHaveLength(1);
    expect(marks[0].x).toBeLessThan(0.5);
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
    expect(locate(sheet(words, 0.95), [observation("« WC »")]).marks).toEqual([]);
    expect(labelPageMarks({ extraction: sheet(words), frame: { width: 600, height: 800 }, page: 1, itemId: "poste-wc", label: "WC",
      observations: [observation("« WC »")] }).marks).toEqual([]);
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
