import { installationRegions } from "./bench/count-pins/propose";
import { ORGANS } from "./bench/keys";
import { readItemKey } from "./bench/item-keys";
import type { VectorPageExtraction, VectorText } from "./vectors/extraction";
import { readLegend } from "./vectors/legend";
import { mergeTextLineRuns, type MergedTextRun } from "./vectors/labels";
import { buildPageModel } from "./vectors/page-model";
import { isRasterExtraction } from "./vectors/pipeline";

/**
 * Where a counted reading found what it counted (owner decision of 2026-12-08): the model of a poste reading says, in an
 * observation, what it counted (« deux appareils « WC » dans le groupe haut »), never where. This free, deterministic
 * locator finds on the observation's own page of a vector PDF the text occurrences of what the observation cites, and
 * makes each one a machine mark proposal linked to that observation, to verify. No model is called; nothing here gives
 * a quantity or changes an answer: a proposal is evidence until a member retains it (the marks' summary).
 *
 * The terms: those the evidence quotes (« … », “…”, "…"); else its words written in capitals (« un LAVABO et un LM »),
 * apart from plan vocabulary that names no fixture; an evidence with neither falls back on the poste's own label and the
 * aliases of the organ it names (bench/keys.ts). A quote the plan does not hold locates nothing: the
 * fallback never stands in for what the model said it read. Whole tokens, case and accents ignored, on the page's merged
 * text lines; occurrences in a legend (its frame or the rows under a « Légende » or « Détail type » heading) are not
 * proposed; overlapping occurrences of one observation are one. Every occurrence found is proposed, more than the
 * observation counted included: the member sees all and keeps what is right. A raster page (a scan) locates nothing.
 */

export const COUNT_MARK_LABEL_METHOD = "label_text";
/** The method of a label read by OCR inside a raster image of the page (count-mark-label-ocr.ts): the same rules. */
export const COUNT_MARK_LABEL_OCR_METHOD = "label_ocr";
export const COUNT_MARK_LABEL_VERSION = "1";
/** A page holds at most this many label proposals per item (far above a counted reading; the publication's own bound is 5,000). */
export const COUNT_MARK_LABEL_PAGE_LIMIT = 2000;

type Point = { x: number; y: number };
type Box = { x0: number; y0: number; x1: number; y1: number };

/** An observation as published (its 1-based ordinal in its answer), on its page. */
export type LabelObservation = { ordinal: number; page: number; evidence: string; confidence: number | null };
/** The answer of a counted poste, with its observations that can be located. */
export type LabelAnswer = { itemId: string; label: string; observations: LabelObservation[] };

export { locatableObservations } from "./count-mark-locate-contracts";

const fold = (character: string) => character.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
type Token = { text: string; start: number; end: number };

/** Whole tokens of a text, case and accents folded, with their place in it (a separator is anything else). */
export function labelTokens(value: string): Token[] {
  const found: Token[] = [];
  let current: Token | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const folded = fold(value[index]);
    if (/^[a-z0-9]+$/.test(folded)) {
      if (current) {
        current.text += folded;
        current.end = index + 1;
      } else current = { text: folded, start: index, end: index + 1 };
    } else if (current) {
      found.push(current);
      current = null;
    }
  }
  if (current) found.push(current);
  return found;
}

const QUOTED = /«\s*([^«»]{1,80}?)\s*»|“([^“”]{1,80})”|"([^"]{1,80})"/gu;

/** The terms an evidence quotes, as written, each once (folded), with a letter and at most six tokens. */
export function quotedTerms(evidence: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const match of evidence.matchAll(QUOTED)) {
    const term = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    const tokens = labelTokens(term);
    const key = tokens.map((token) => token.text).join(" ");
    if (!tokens.length || tokens.length > 6 || !/[a-z]/.test(key) || seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

/** The terms of an evidence that quotes nothing: the poste's label, then the aliases of the organ it names. */
export function fallbackTerms(label: string): string[] {
  const key = readItemKey({ designation: label, unit: "u" }, { rooms: [] });
  const organ = key.status === "out_of_score" ? null : key.key.organ;
  const terms = [label, ...(organ ? ORGANS[organ].aliases : [])];
  const seen = new Set<string>();
  return terms.filter((term) => {
    const folded = labelTokens(term).map((token) => token.text).join(" ");
    if (!folded || !/[a-z]/.test(folded) || seen.has(folded)) return false;
    seen.add(folded);
    return true;
  });
}

/**
 * Capital words of a plan that never label a fixture: the schematic's own heading (TYPE), sizes and materials (DN, PVC, PE,
 * PER), networks (EF, EC, ECS, EFS, EU, EV, EP), levels (RDC, SS, R), and the abbreviations and conjunctions a sentence may
 * write in capitals (NB, ET, OU).
 */
const CAPITAL_STOPWORDS = new Set(["TYPE", "DN", "PVC", "PE", "PER", "EF", "EC", "ECS", "EFS", "EU", "EV", "EP", "RDC", "SS",
  "R", "NB", "ET", "OU"]);
const CAPITAL_WORD = /(?<![\p{L}\p{N}])\p{Lu}{2,}(?![\p{L}\p{N}])/gu;

/** The words of an evidence written entirely in capitals (two letters or more, accents allowed), each once, stopwords out. */
export function capitalTerms(evidence: string): string[] {
  const seen = new Set<string>();
  return [...evidence.matchAll(CAPITAL_WORD)].map((match) => match[0]).filter((word) => {
    const key = labelTokens(word).map((token) => token.text).join(" ");
    if (CAPITAL_STOPWORDS.has(word) || !key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The terms an observation cites: its quotes first, else its capital words, else its poste's fallback terms. */
export function observationTerms(evidence: string, label: string) {
  const quoted = quotedTerms(evidence);
  if (quoted.length) return quoted;
  const capitals = capitalTerms(evidence);
  return capitals.length ? capitals : fallbackTerms(label);
}

// A plan's own plural of a cited word (« LAVABOS » for « lavabo »), for words of three letters or more.
const sameToken = (text: string, term: string) => text === term || (term.length >= 3 && (text === term + "s" || text === term + "x"));

/** An occurrence found; `ocr` when it was read in an image of the page, with the reader's confidence. */
export type LabelHit = { centre: Point; box: Box; text: string; ocr?: { confidence: number } };

/**
 * A merged text line and the source runs it was made of (mergeTextLineRuns): where each of its characters comes from. A
 * word read by OCR in an image is a line of its own (`ocr`), never merged with the text layer's runs.
 */
export type LabelLine = { line: VectorText; runs: readonly MergedTextRun[]; ocr?: { confidence: number } };

/**
 * The corners of characters [start, end) of one source run, in the page's points: its glyphs rise from its baseline at its
 * own angle (textCentre's rule), and a character's place along the run is its share of that run's own width (pdf.js gives a
 * run's width, not its glyphs'). Never interpolated across runs: their widths and gaps differ.
 */
function runCorners(text: VectorText, start: number, end: number): Point[] {
  const length = Math.max(text.str.length, 1);
  const c = Math.cos(text.angle), s = Math.sin(text.angle);
  return [start / length, end / length].flatMap((share) => {
    const base = { x: text.x + c * share * text.width, y: text.y + s * share * text.width };
    return [base, { x: base.x + s * text.height, y: base.y - c * text.height }];
  });
}

/**
 * The box of characters [start, end) of a merged line: the part of each source run they cover, each placed within its own
 * run, and the page-aligned box around them all (a turned text's box holds its turned glyphs). The space a merge put
 * between two runs is no run's and places nothing.
 */
export function lineSpanBox(entry: LabelLine, start: number, end: number): Box | null {
  const corners = entry.runs.flatMap((run) => {
    const from = Math.max(start, run.start), to = Math.min(end, run.end);
    return from < to ? runCorners(run.text, from - run.start, to - run.start) : [];
  });
  if (!corners.length) return null;
  const xs = corners.map((point) => point.x), ys = corners.map((point) => point.y);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** A page's text runs merged into lines (mergeTextLines' rule), each line with its source runs. */
export function labelLines(texts: readonly VectorText[]): LabelLine[] {
  return mergeTextLineRuns(texts);
}

/** The words read in a page's images as lines of their own, after the text layer's (whose occurrences come first). */
export function ocrLabelLines(words: ReadonlyArray<{ text: VectorText; confidence: number }>): LabelLine[] {
  return words.filter((word) => word.text.height > 0 && word.text.str.trim())
    .map((word) => ({ line: word.text, runs: [{ text: word.text, start: 0, end: word.text.str.length }], ocr: { confidence: word.confidence } }));
}

/**
 * Whether some observation of this page cites a term (its quotes, else its poste's fallback terms) that the text layer
 * does not hold outside the legend: the page's images are then worth reading.
 */
export function labelPageMissesTerms(input: { lines: readonly LabelLine[]; keep: (point: Point) => boolean; page: number;
  answers: ReadonlyArray<{ label: string; observations: readonly LabelObservation[] }> }) {
  return input.answers.some((answer) => answer.observations.some((observation) => observation.page === input.page
    && observationTerms(observation.evidence, answer.label).some((term) => !findLabelHits(input.lines, [term], input.keep).length)));
}

const area = (box: Box) => Math.max(0, box.x1 - box.x0) * Math.max(0, box.y1 - box.y0);
function overlapping(left: Box, right: Box) {
  const common = area({ x0: Math.max(left.x0, right.x0), y0: Math.max(left.y0, right.y0),
    x1: Math.min(left.x1, right.x1), y1: Math.min(left.y1, right.y1) });
  return common > 0 && common >= 0.5 * Math.min(area(left), area(right));
}

/** The occurrences of the terms on merged text lines, whole tokens only, outside the excluded places, each place once. */
export function findLabelHits(lines: readonly LabelLine[], terms: readonly string[], keep: (point: Point) => boolean): LabelHit[] {
  const hits: LabelHit[] = [];
  const wanted = terms.map((term) => labelTokens(term).map((token) => token.text)).filter((tokens) => tokens.length);
  for (const entry of lines) {
    const { line } = entry;
    const tokens = labelTokens(line.str);
    for (const term of wanted) {
      for (let first = 0; first + term.length <= tokens.length; first += 1) {
        if (!term.every((word, offset) => sameToken(tokens[first + offset].text, word))) continue;
        const start = tokens[first].start, end = tokens[first + term.length - 1].end;
        const box = lineSpanBox(entry, start, end);
        if (!box) continue;
        const centre = { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 };
        if (!keep(centre) || hits.some((hit) => overlapping(hit.box, box))) continue;
        hits.push({ centre, box, text: line.str.slice(start, end), ...(entry.ocr && { ocr: { confidence: entry.ocr.confidence } }) });
      }
    }
  }
  return hits;
}

/**
 * What the page's legend covers, as the vector reading finds it (its legend rows: a drawn sample beside its text), and the
 * rows under a « Légende » or « Détail type » heading. The page model merges a layered page's strokes by layer, where a
 * legend's samples of several colours are one group and no row is found (the vector reading names networks by layer
 * there); here the rows are only places to leave out, so they are looked for on the strokes by colour, as on a page
 * without layers (a page hiding a layer is not read at all: labelPageReadable).
 */
export function labelKeep(extraction: VectorPageExtraction) {
  const byColour = extraction.layers.length
    ? { ...extraction, layers: [], groups: extraction.groups.map((group) => ({ ...group, layer: null })) } : extraction;
  const legend = readLegend(buildPageModel(byColour));
  return installationRegions(extraction, { legend, networks: null }).onInstallation;
}

/**
 * Whether the text of an extraction can be located on the frame's page: its own page (the same visible size), drawn (not a
 * scan), and without a hidden layer. pdf.js gives a page's text whatever the optional content that holds it
 * (getTextContent names no layer), so a page that hides a layer could propose a text nobody sees: it locates nothing.
 */
export function labelPageReadable(extraction: VectorPageExtraction, frame: { width: number; height: number }) {
  return Math.abs(extraction.width - frame.width) <= 1e-6 * frame.width
    && Math.abs(extraction.height - frame.height) <= 1e-6 * frame.height
    && !isRasterExtraction(extraction) && !extraction.layers.some((layer) => !layer.visible);
}

export type LabelProposal = {
  item_id: string; state: "proposed"; method: typeof COUNT_MARK_LABEL_METHOD | typeof COUNT_MARK_LABEL_OCR_METHOD;
  method_version: typeof COUNT_MARK_LABEL_VERSION;
  source_key: string; observation_ordinal: number; raw_frame: "visible_page_points"; raw_centre: [number, number];
  raw_box: [number, number, number, number]; source_ref: string; confidence?: number;
};
export type LabelMark = { page: number; x: number; y: number; box?: [number, number, number, number]; proposals: LabelProposal[] };

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/**
 * The label proposals of one page of one item: each occurrence a mark, holding one proposal per observation that cites it
 * (at most eight, the publication's bound), in the page's frame (its visible width and height at scale 1). A page that
 * is not readable (labelPageReadable) gives none. `located`: the observations a kept proposal names. An occurrence read in
 * an image (`lines` holding ocrLabelLines) is a proposal of method label_ocr, whose confidence is the lower of the
 * observation's and the word's.
 */
export function labelPageMarks(input: { extraction: VectorPageExtraction; frame: { width: number; height: number }; page: number;
  itemId: string; label: string; observations: readonly LabelObservation[]; keep?: (point: Point) => boolean; lines?: readonly LabelLine[] }) {
  const { extraction, frame, page } = input;
  const lines = input.lines ?? labelLines(extraction.texts);
  if (!labelPageReadable(extraction, frame) || !lines.length) return { marks: [] as LabelMark[], located: new Set<number>() };
  const keep = input.keep ?? labelKeep(extraction);
  const marks: Array<LabelMark & { raw: Box }> = [];
  const located = new Set<number>();
  for (const observation of input.observations) {
    if (observation.page !== page) continue;
    const hits = findLabelHits(lines, observationTerms(observation.evidence, input.label), keep);
    hits.forEach((hit, index) => {
      if (marks.length >= COUNT_MARK_LABEL_PAGE_LIMIT) return;
      const observed = observation.confidence !== null && observation.confidence >= 0 && observation.confidence <= 1
        ? observation.confidence : null;
      const confidence = hit.ocr ? Math.min(observed ?? 1, Math.max(0, Math.min(1, hit.ocr.confidence))) : observed;
      const proposal: LabelProposal = {
        item_id: input.itemId, state: "proposed", method: hit.ocr ? COUNT_MARK_LABEL_OCR_METHOD : COUNT_MARK_LABEL_METHOD,
        method_version: COUNT_MARK_LABEL_VERSION,
        source_key: `label:${page}:o${observation.ordinal}:${index + 1}`, observation_ordinal: observation.ordinal,
        raw_frame: "visible_page_points", raw_centre: [hit.centre.x, hit.centre.y],
        raw_box: [hit.box.x0, hit.box.y0, hit.box.x1, hit.box.y1],
        source_ref: ((hit.ocr ? "image:" : "texte:") + hit.text.replace(/\s+/g, " ").replace(/:\/\//g, " ")).slice(0, 200),
        ...(confidence !== null && { confidence }),
      };
      const shared = marks.find((mark) => overlapping(mark.raw, hit.box));
      if (shared) {
        if (shared.proposals.length < 8 && !shared.proposals.some((entry) => entry.observation_ordinal === observation.ordinal)) {
          shared.proposals.push(proposal);
          located.add(observation.ordinal);
        }
        return;
      }
      const box: [number, number, number, number] = [clamp(hit.box.x0 / frame.width), clamp(hit.box.y0 / frame.height),
        clamp(hit.box.x1 / frame.width), clamp(hit.box.y1 / frame.height)];
      marks.push({ page, x: clamp(hit.centre.x / frame.width), y: clamp(hit.centre.y / frame.height),
        ...(box[0] < box[2] && box[1] < box[3] && { box }), proposals: [proposal], raw: hit.box });
      located.add(observation.ordinal);
    });
  }
  return { marks: marks.map((mark): LabelMark => ({ page: mark.page, x: mark.x, y: mark.y, ...(mark.box && { box: mark.box }),
    proposals: mark.proposals })), located };
}
