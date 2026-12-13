import { installationRegions } from "./bench/count-pins/propose";
import { ORGANS } from "./bench/keys";
import { readItemKey } from "./bench/item-keys";
import { foldCharacter as fold, labelTokens, onlyFunctionWords, ownCitedTerms, type LabelToken } from "./cited-terms";
import type { VectorPageExtraction, VectorText } from "./vectors/extraction";
import { boxArea } from "./vectors/geometry";
import { labelLegendBoxes } from "./vectors/legend";
import { mergeTextLineRuns, stackedLineGroups, type MergedTextRun } from "./vectors/labels";
import { buildPageModel, type PageModel } from "./vectors/page-model";
import { isRasterExtraction } from "./vectors/pipeline";
import { isNetworkToken } from "./vectors/vocabulary";

/**
 * Where a counted reading found what it counted (owner decision of 2026-12-08): the model of a poste reading says, in an
 * observation, what it counted (« deux appareils « WC » dans le groupe haut »), never where. This free, deterministic
 * locator finds on the observation's own page of a vector PDF the text occurrences of what the observation cites, and
 * makes each one a machine mark proposal linked to that observation, to verify. No model is called; nothing here gives
 * a quantity or changes an answer: a proposal is evidence until a member retains it (the marks' summary).
 *
 * The terms: those the evidence quotes (« … », “…”, "…"); else its words written in capitals (« un LAVABO et un LM »),
 * apart from plan vocabulary and function words that name no fixture; an evidence with neither falls back on the poste's
 * own label and the aliases of the organ it names (bench/keys.ts). A quote the plan does not hold locates nothing: the
 * fallback never stands in for what the model said it read. Whole tokens and whole compounds (« EU » is not in
 * « EU-EV »), case and accents ignored, on the page's merged text lines and on the stacks of lines that write one label;
 * occurrences in a legend (its frame or the rows under a « Légende » or « Détail type » heading) are not proposed;
 * overlapping occurrences of one observation are one. Every occurrence of what an observation cites is proposed, more
 * than it counted included: the member sees all and keeps what is right. The fallback terms propose only within the
 * answer's counted quantity (labelPageMarks). A page without text (a scan) locates nothing.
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
/** The answer of a counted poste, with its observations that can be located and its counted quantity (null if unknown). */
export type LabelAnswer = { itemId: string; label: string; quantity: number | null; observations: LabelObservation[] };

export { locatableObservations } from "./count-mark-locate-contracts";
// What an evidence cites is read in cited-terms.ts, pure: the browser's « Surbrillance du poste » reads the same terms.
export { capitalTerms, labelTokens, quotedTerms } from "./cited-terms";

/** The terms of an evidence that quotes nothing: the poste's label, then the aliases of the organ it names. */
export function fallbackTerms(label: string): string[] {
  const key = readItemKey({ designation: label, unit: "u" }, { rooms: [] });
  const organ = key.status === "out_of_score" ? null : key.key.organ;
  const terms = [label, ...(organ ? ORGANS[organ].aliases : [])];
  const seen = new Set<string>();
  return terms.filter((term) => {
    const tokens = labelTokens(term);
    const folded = tokens.map((token) => token.text).join(" ");
    if (!folded || !/[a-z]/.test(folded) || onlyFunctionWords(tokens) || seen.has(folded)) return false;
    seen.add(folded);
    return true;
  });
}

/** The terms an observation cites, and whether they are its poste's fallback terms (it cites none of its own). */
export function citedTerms(evidence: string, label: string, onPage?: (term: string) => boolean): { terms: string[]; fallback: boolean } {
  // Its own terms (cited-terms.ts), the page's hold on a long quote included; else its poste's.
  const own = ownCitedTerms(evidence, onPage);
  return own.length ? { terms: own, fallback: false } : { terms: fallbackTerms(label), fallback: true };
}

/** The terms an observation cites: its quotes first, else its capital words, else its poste's fallback terms. */
export function observationTerms(evidence: string, label: string) {
  return citedTerms(evidence, label).terms;
}

// A plan's own plural of a cited word (« LAVABOS » for « lavabo »), for words of three letters or more.
const sameToken = (text: string, term: string) => text === term || (term.length >= 3 && (text === term + "s" || text === term + "x"));

/**
 * An occurrence found; `ocr` when it was read in an image of the page, with the reader's confidence; `stack`: the label
 * of several lines it was found on (labelLines).
 */
export type LabelHit = { centre: Point; box: Box; text: string; ocr?: { confidence: number }; stack?: object };

/**
 * A merged text line and the source runs it was made of (mergeTextLineRuns): where each of its characters comes from. A
 * word read by OCR in an image is a line of its own (`ocr`), never merged with the text layer's runs. A stack of lines
 * (labelLines) is a line too, whose runs are those of its lines; `stack` is the same object on it and on each of its lines.
 */
export type LabelLine = { line: VectorText; runs: readonly MergedTextRun[]; ocr?: { confidence: number }; stack?: object };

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

/** A label is written on at most this many lines: a taller stack is a paragraph of notes or a table's column. */
export const LABEL_STACK_MAX_LINES = 4;

/**
 * A plan writes a label on two or three lines (« Ballon » above « ECS 15L ») that a reading quotes joined. Each stack of
 * lines that reads as one label (stackedLineGroups: the next line 0.9 to 1.7 heights below, overlapping it, at most
 * LABEL_STACK_MAX_LINES lines) is also a line of its own: its lines from top to bottom, then along, joined by a space, each
 * keeping its runs (so a term found across them is boxed over the lines it crosses). Its lines stay separate places for
 * what an observation cites itself: a schematic stacks the labels of distinct fixtures too (« WC » above « WC »); the
 * stack they share is kept (`stack`) for the fallback terms only (labelPageMarks). A word read by OCR is stacked only
 * with other words read so, at the lowest of their confidences.
 */
function withStacks(lines: readonly LabelLine[]): LabelLine[] {
  const own = [...lines];
  const joined = stackedLineGroups(lines.map((entry) => entry.line))
    .filter((group) => group.length > 1 && group.length <= LABEL_STACK_MAX_LINES).map((group): LabelLine => {
      const stack = {};
      for (const index of group) own[index] = { ...own[index], stack };
      const head = lines[group[0]].line;
      const c = Math.cos(head.angle), s = Math.sin(head.angle);
      const sorted = group.map((index) => lines[index]).sort((left, right) =>
        (-left.line.x * s + left.line.y * c) - (-right.line.x * s + right.line.y * c)
        || (left.line.x * c + left.line.y * s) - (right.line.x * c + right.line.y * s));
      let str = "";
      const runs: MergedTextRun[] = [];
      for (const entry of sorted) {
        const offset = str ? str.length + 1 : 0;
        str = str ? `${str} ${entry.line.str}` : entry.line.str;
        runs.push(...entry.runs.map((run) => ({ text: run.text, start: run.start + offset, end: run.end + offset })));
      }
      const confidences = sorted.flatMap((entry) => (entry.ocr ? [entry.ocr.confidence] : []));
      return { line: { ...sorted[0].line, str }, runs, stack,
        ...(confidences.length ? { ocr: { confidence: Math.min(...confidences) } } : {}) };
    });
  return [...own, ...joined];
}

/** A page's text runs merged into lines (mergeTextLines' rule), each line with its source runs, then its stacked lines. */
export function labelLines(texts: readonly VectorText[]): LabelLine[] {
  return withStacks(mergeTextLineRuns(texts));
}

/** The words read in a page's images as lines of their own, after the text layer's (whose occurrences come first). */
export function ocrLabelLines(words: ReadonlyArray<{ text: VectorText; confidence: number }>): LabelLine[] {
  return withStacks(words.filter((word) => word.text.height > 0 && word.text.str.trim())
    .map((word) => ({ line: word.text, runs: [{ text: word.text, start: 0, end: word.text.str.length }], ocr: { confidence: word.confidence } })));
}

/**
 * Whether some observation of this page cites a term (its quotes, else its poste's fallback terms) that the text layer
 * does not hold outside the legend: the page's images are then worth reading.
 */
export function labelPageMissesTerms(input: { lines: readonly LabelLine[]; keep: (point: Point) => boolean; page: number;
  answers: ReadonlyArray<{ label: string; observations: readonly LabelObservation[] }> }) {
  const find = prepareLabelSearch(input.lines, input.keep);
  return input.answers.some((answer) => answer.observations.some((observation) => observation.page === input.page
    && observationTerms(observation.evidence, answer.label).some((term) => !find([term], true).length)));
}

function overlapping(left: Box, right: Box) {
  if (left.x1 <= right.x0 || left.x0 >= right.x1 || left.y1 <= right.y0 || left.y0 >= right.y1) return false;
  const common = boxArea({ x0: Math.max(left.x0, right.x0), y0: Math.max(left.y0, right.y0),
    x1: Math.min(left.x1, right.x1), y1: Math.min(left.y1, right.y1) });
  return common > 0 && common >= 0.5 * Math.min(boxArea(left), boxArea(right));
}

// A network code joined by a hyphen or a slash, without a space, to a word (« EU-EV », « EU/EV ») names another network:
// the compound is one code. Another word keeps matching inside a compound (« WC » in « WC/LAVABO » or « WC-PMR »), and
// so does a code followed by a number (« EU-1 »).
const JOINER = /^[-‐‑/]$/u;
const letter = (character: string | undefined) => character !== undefined && /^[a-z]$/.test(fold(character));
const networkCompound = (value: string, token: string, joiner: number, beyond: number) =>
  JOINER.test(value[joiner] ?? "") && letter(value[beyond]) && isNetworkToken(token);

/** Each line's tokens, read once per text: findLabelHits runs over the same lines for every term of every answer. */
const lineTokens = new WeakMap<VectorText, { str: string; tokens: readonly LabelToken[] }>();
function tokensOf(line: VectorText) {
  const known = lineTokens.get(line);
  if (known && known.str === line.str) return known.tokens;
  const tokens = labelTokens(line.str);
  lineTokens.set(line, { str: line.str, tokens });
  return tokens;
}

// A lookup lives for one pass over a page's fixed set of lines. OCR creates a
// new set. Keep line order even when two aliases point at the same occurrence.
function indexLabels(lines: readonly LabelLine[]) {
  const postings = new Map<string, number[]>();
  function add(text: string, index: number) {
    const list = postings.get(text);
    if (!list) postings.set(text, [index]);
    else if (list.at(-1) !== index) list.push(index);
  }
  lines.forEach(({ line }, index) => {
    for (const { text } of tokensOf(line)) {
      add(text, index);
      // The only extra matches allowed by sameToken.
      if (text.length >= 4 && (text.endsWith("s") || text.endsWith("x"))) add(text.slice(0, -1), index);
    }
  });
  return (wanted: string[][]) => {
    const candidates = new Set<number>();
    for (const words of wanted) {
      // A compound can only occur on a line holding its rarest word.
      let fewest: number[] | undefined;
      for (const word of words) {
        const ids = postings.get(word);
        if (!ids) { fewest = undefined; break; }
        if (!fewest || ids.length < fewest.length) fewest = ids;
      }
      if (!fewest) continue;
      if (wanted.length === 1) return fewest.map((id) => lines[id]);
      for (const id of fewest) candidates.add(id);
    }
    return [...candidates].sort((a, b) => a - b).map((id) => lines[id]);
  };
}

export function prepareLabelSearch(lines: readonly LabelLine[], keep: (point: Point) => boolean) {
  let index: ReturnType<typeof indexLabels> | undefined;
  let queries = 0;
  return (terms: readonly string[], firstOnly = false) => {
    const wanted = terms.map((term) => labelTokens(term).map((token) => token.text)).filter((tokens) => tokens.length);
    if (!wanted.length) return [];
    if (!index && lines.length >= 128 && ++queries >= 3) index = indexLabels(lines);
    return collectLabelHits(index ? index(wanted) : lines, wanted, keep, firstOnly);
  };
}

/**
 * The occurrences of the terms on merged text lines, whole tokens only, outside the excluded places, each place once. A
 * network code matches whole compounds only: « EU » is not the first half of « EU-EV », whose own term is « EU-EV ».
 */
export function findLabelHits(lines: readonly LabelLine[], terms: readonly string[], keep: (point: Point) => boolean): LabelHit[] {
  return prepareLabelSearch(lines, keep)(terms);
}

// Most observations have few hits. For a dense sheet, only a box in a
// common band can overlap. A very tall or malformed box stays on the slow path.
function overlapTest(hits: readonly LabelHit[]) {
  const bands = new Map<number, Box[]>();
  const tall: Box[] = [];
  let indexed = 0;
  return (box: Box) => {
    const low = Math.floor(box.y0 / 24), high = Math.floor(box.y1 / 24);
    if (hits.length < 48 || !Number.isSafeInteger(low) || !Number.isSafeInteger(high) || high - low > 16)
      return hits.some((hit) => overlapping(hit.box, box));
    for (; indexed < hits.length; indexed++) {
      const prior = hits[indexed].box;
      const a = Math.floor(prior.y0 / 24), b = Math.floor(prior.y1 / 24);
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || b - a > 16) { tall.push(prior); continue; }
      for (let i = a; i <= b; i++) {
        const row = bands.get(i);
        if (row) row.push(prior);
        else bands.set(i, [prior]);
      }
    }
    for (let i = low; i <= high; i++)
      if (bands.get(i)?.some((prior) => overlapping(prior, box))) return true;
    return tall.some((prior) => overlapping(prior, box));
  };
}

function collectLabelHits(lines: readonly LabelLine[], wanted: string[][], keep: (point: Point) => boolean, firstOnly: boolean) {
  const hits: LabelHit[] = [];
  const overlaps = overlapTest(hits);
  for (const entry of lines) {
    const { line } = entry;
    const tokens = tokensOf(line);
    for (const term of wanted) {
      for (let first = 0; first + term.length <= tokens.length; first += 1) {
        if (!term.every((word, offset) => sameToken(tokens[first + offset].text, word))) continue;
        const start = tokens[first].start, end = tokens[first + term.length - 1].end;
        if (networkCompound(line.str, tokens[first].text, start - 1, start - 2)
          || networkCompound(line.str, tokens[first + term.length - 1].text, end, end + 1)) continue;
        const box = lineSpanBox(entry, start, end);
        if (!box) continue;
        const centre = { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 };
        if (!keep(centre) || overlaps(box)) continue;
        hits.push({ centre, box, text: line.str.slice(start, end), ...(entry.ocr && { ocr: { confidence: entry.ocr.confidence } }),
          ...(entry.stack && { stack: entry.stack }) });
        if (firstOnly) return hits;
      }
    }
  }
  return hits;
}

/**
 * What the page's legend covers (aligned rows of drawn samples beside their texts), and the
 * rows under a « Légende » or « Détail type » heading. The page model merges a layered page's strokes by layer, where a
 * legend's samples of several colours are one group and no row is found (the vector reading names networks by layer
 * there); here the rows are only places to leave out, so they are looked for on the strokes by colour, as on a page
 * without layers (a page hiding a layer is not read at all: labelPageReadable).
 */
export function labelKeep(extraction: VectorPageExtraction, model?: PageModel) {
  const byColour = extraction.layers.length
    ? { ...extraction, layers: [], groups: extraction.groups.map((group) => ({ ...group, layer: null })) } : extraction;
  const legend = { boxes: labelLegendBoxes(model?.extraction === byColour ? model : buildPageModel(byColour)) };
  return installationRegions(extraction, { legend, networks: null }).onInstallation;
}

/**
 * The text runs that make a page covered by images a drawing rather than a scan: at least this many in the middle of the
 * sheet (15 to 85 % of its width and height), in at least three of that middle's quarters with DRAWING_TEXT_PER_QUARTER
 * each. A scan's own text (its title block, a notes column, a stamp, a page number) sits on the sheet's edges or in one
 * place; a drawing's labels spread over its middle. A real plan drawn over a full-page picture held 543 runs there, in its
 * four quarters (104 to 180 each); the vector plans of the same affaire held 113 to 406, in three or four quarters.
 */
export const DRAWING_TEXT_MIN_RUNS = 40;
const DRAWING_TEXT_PER_QUARTER = 5;

/** Whether the text layer of a page covered by images is a drawing's (DRAWING_TEXT_MIN_RUNS). */
export function drawingTextOverImages(extraction: Pick<VectorPageExtraction, "texts" | "width" | "height">) {
  const { width, height } = extraction;
  const middle = extraction.texts.filter((text) => text.str.trim() && text.x > 0.15 * width && text.x < 0.85 * width
    && text.y > 0.15 * height && text.y < 0.85 * height);
  const quarters = [0, 0, 0, 0];
  for (const text of middle) quarters[(text.x < width / 2 ? 0 : 1) + (text.y < height / 2 ? 0 : 2)] += 1;
  return middle.length >= DRAWING_TEXT_MIN_RUNS && quarters.filter((count) => count >= DRAWING_TEXT_PER_QUARTER).length >= 3;
}

/**
 * Whether the text of an extraction can be located on the frame's page: its own page (the same visible size), drawn,
 * and without a hidden layer. A page covered by images is a scan unless its text layer is a drawing's
 * (drawingTextOverImages): a plan drawn over a full-page background picture keeps its labels there. pdf.js gives a page's
 * text whatever the optional content that holds it (getTextContent names no layer), so a page that hides a layer could
 * propose a text nobody sees: it locates nothing.
 */
export function labelPageReadable(extraction: VectorPageExtraction, frame: { width: number; height: number }) {
  return Math.abs(extraction.width - frame.width) <= 1e-6 * frame.width
    && Math.abs(extraction.height - frame.height) <= 1e-6 * frame.height
    && (!isRasterExtraction(extraction) || drawingTextOverImages(extraction))
    && !extraction.layers.some((layer) => !layer.visible);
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
 * The places an answer's fallback terms may add beyond its counted quantity, once over all its pages (owner decision of
 * 2026-12-09): a poste of one unit found at two or three places is still proposed there, the member keeping the right
 * one, so that choosing it lands on the element.
 */
export const FALLBACK_SURPLUS = 2;

/**
 * The label proposals of one page of one item: each occurrence a mark, holding one proposal per observation that cites it
 * (at most eight, the publication's bound), in the page's frame (its visible width and height at scale 1). A page that
 * is not readable (labelPageReadable) gives none. `located`: the observations a kept proposal names. An occurrence read in
 * an image (`lines` holding ocrLabelLines) is a proposal of method label_ocr, whose confidence is the lower of the
 * observation's and the word's.
 *
 * An observation that cites no term of its own (its poste's fallback terms: owner decision of 2026-12-09) comes after the
 * others, and proposes only when the places it would add fit in `fallbackAllowance` plus FALLBACK_SURPLUS (the allowance
 * may go below zero, so the surplus is spent once per answer): the allowance is what is left of the answer's counted
 * quantity once its fallback observations of other pages took theirs (locateLabelGeneration). A place another
 * observation already proposes, or a line of a label of several lines already marked, adds none and is joined. Otherwise
 * it proposes nothing (the poste stays to locate by hand); so does it without an allowance. `fallbackAdded`: the places
 * the fallback added.
 */
export function labelPageMarks(input: PageMarkRequest & { extraction: VectorPageExtraction;
  keep?: (point: Point) => boolean; lines?: readonly LabelLine[] }) {
  const { extraction, frame } = input;
  const lines = input.lines ?? labelLines(extraction.texts);
  if (!labelPageReadable(extraction, frame) || !lines.length) return { marks: [] as LabelMark[], located: new Set<number>(), fallbackAdded: 0 };
  return marksOnReadablePage(input, prepareLabelSearch(lines, input.keep ?? labelKeep(extraction)));
}

type PageMarkRequest = { frame: { width: number; height: number }; page: number;
  itemId: string; label: string; observations: readonly LabelObservation[]; fallbackAllowance?: number | null };

/** After labelPageReadable and labelKeep, finding proposals needs only text and the exclusion zones. */
export function marksOnReadablePage(input: PageMarkRequest, find: ReturnType<typeof prepareLabelSearch>) {
  const { frame, page } = input;
  const marks: Array<LabelMark & { raw: Box; stacks: Set<object> }> = [];
  const located = new Set<number>();
  let allowance = input.fallbackAllowance ?? null;
  let fallbackAdded = 0;
  const onPage = (term: string) => find([term], true).length > 0;
  const cited = input.observations.filter((observation) => observation.page === page)
    .map((observation) => ({ observation, ...citedTerms(observation.evidence, input.label, onPage) }));
  for (const { observation, terms, fallback } of [...cited.filter((entry) => !entry.fallback), ...cited.filter((entry) => entry.fallback)]) {
    if (fallback && allowance === null) continue;
    const hits = find(terms);
    // Hits from one observation no longer overlap. Only fallback terms may
    // also join two separate lines of a stack within that same observation.
    const empty = marks.length === 0;
    const markedBy = (hit: LabelHit) => !fallback && empty ? undefined : marks.find((mark) => overlapping(mark.raw, hit.box)
      || (fallback && hit.stack !== undefined && mark.stacks.has(hit.stack)));
    if (fallback) {
      const added = hits.filter((hit) => !markedBy(hit)).length;
      if (allowance === null || !(added <= allowance + FALLBACK_SURPLUS)) continue;
      allowance -= added;
      fallbackAdded += added;
    }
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
      const shared = markedBy(hit);
      if (shared) {
        if (shared.proposals.length < 8 && !shared.proposals.some((entry) => entry.observation_ordinal === observation.ordinal)) {
          shared.proposals.push(proposal);
          if (hit.stack) shared.stacks.add(hit.stack);
          located.add(observation.ordinal);
        }
        return;
      }
      const box: [number, number, number, number] = [clamp(hit.box.x0 / frame.width), clamp(hit.box.y0 / frame.height),
        clamp(hit.box.x1 / frame.width), clamp(hit.box.y1 / frame.height)];
      marks.push({ page, x: clamp(hit.centre.x / frame.width), y: clamp(hit.centre.y / frame.height),
        ...(box[0] < box[2] && box[1] < box[3] && { box }), proposals: [proposal], raw: hit.box,
        stacks: new Set(hit.stack ? [hit.stack] : []) });
      located.add(observation.ordinal);
    });
  }
  return { marks: marks.map((mark): LabelMark => ({ page: mark.page, x: mark.x, y: mark.y, ...(mark.box && { box: mark.box }),
    proposals: mark.proposals })), located, fallbackAdded };
}
