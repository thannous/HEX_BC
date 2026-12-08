import type { PdfRenderOptions, PdfTextItem, PdfTextItems } from "@/lib/pdf/page-render-server";
import { PLAN_TITLE_BLOCK_LABELS, type PlanIdentity, readPlanTitleBlock } from "@/lib/takeoff/plan-revision-identity";

const POINTS_PER_MM = 72 / 25.4;

/**
 * TI-783. On an A3, A2 or A1 sheet, a title block of ordinary size (about 180 × 90 mm) can start outside the 20 % corner
 * that intake and takeoff triage read. Intake also lists the items of the lower-right 200 × 100 mm of the displayed
 * page (at most half of the page in each dimension) and, on A3 and larger sheets only, reads them when the corner gives
 * no drawing number.
 */
export const INTAKE_TITLE_BLOCK_ITEMS = {
  x0: 0.8, y0: 0.8, x1: 1, y1: 1, maxChars: 6_000, minWidthPt: 200 * POINTS_PER_MM, minHeightPt: 100 * POINTS_PER_MM,
} as const satisfies NonNullable<PdfRenderOptions["textItems"]>;

/**
 * How far from the number's label the index label of the same title block sits. A classic labelled title block stacks
 * its fields in one column (« N° plan : … », « Niveau : … », « Indice : … »), one line every 4 to 7 mm: the index sits
 * a few lines under the number, its label starting where the number's label starts. 30 mm down holds four to seven
 * such lines; 15 mm across allows a column indented by a few characters, but not the next column of the block or a
 * note beside it (a note « plan n° … » 60 mm to the left, a list of plans, a « Fond de plan » box). On the number's
 * own line, the index follows it, each field within 15 mm of the one before (« N° plan : PLB-302   Indice : B »). A
 * value too sits within 15 mm of its label: past that gap, an item is the next column's (a format cell « A3 »).
 */
const SAME_BLOCK = { across: 15 * POINTS_PER_MM, down: 30 * POINTS_PER_MM };
/** A3 and larger: an A4's lower half is its drawing and its notes as often as its title block. */
const MIN_SHORT_SIDE_PT = 800;

// Lists and boxes that name other drawings with their number and index: what they hold is never this sheet's.
const OTHER_DRAWINGS = /fond de plan|liste des plans|nomenclature|plans? de reference|documents? de reference|documents? d.entree/;
// A line that introduces another drawing (a note, an inset, a reference box), above or inside the block.
const HEADING = /(?:^|[^a-z])(?:voir|nota|cf|d.apres|apres|support|ensemble|reperage|reference|existant|archi[a-z]*|fond|situation|masse|principe|extrait|liste|nomenclature|detail)(?![a-z])/;
// A field of an inline title block: a short label and a colon (its value in the same item or the next).
const FIELD = /^[^:]{1,40}:/;
// A drawing code: letters and digits joined by « - », « . », « _ » or « / » (« P11-R1-01 », « ARC-EXE-201 »).
const CODE = /[a-z0-9+]+(?:[-._/][a-z0-9+]+)+/g;

const normalized = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
const label = (pattern: string) => new RegExp(`(?:^|\\s)${pattern}(?=\\s|[:=]|$)`);
const LABEL_ITEMS = {
  number: label(PLAN_TITLE_BLOCK_LABELS.number),
  // « Ind » anywhere counts here: a revision table or a note that names an index elsewhere keeps the block in doubt.
  revision: label(`(?:${PLAN_TITLE_BLOCK_LABELS.revision}|ind[.]?)`),
  level: label(PLAN_TITLE_BLOCK_LABELS.level), building: label(PLAN_TITLE_BLOCK_LABELS.building),
  discipline: label(PLAN_TITLE_BLOCK_LABELS.discipline),
};
const NUMBER_FIELD = new RegExp(`^\\s*${PLAN_TITLE_BLOCK_LABELS.number}\\s*[:=]`);
const INDEX_FIELD = new RegExp(`(?:^|\\s)(?:${PLAN_TITLE_BLOCK_LABELS.revision}|ind[.]?)\\s*[:=]`);

type Item = PdfTextItem & { text: string };
const sameBaseline = (a: PdfTextItem, b: PdfTextItem) => Math.abs(a.y - b.y) <= 0.25 * Math.max(a.height, b.height, 1);
const inColumn = (item: PdfTextItem, number: PdfTextItem) => Math.abs(item.x - number.x) <= SAME_BLOCK.across;

/**
 * The rest of a label's line as text, to read the label's own value. Past a gap wider than `SAME_BLOCK.across`, « | »
 * keeps the next column's item from being read as that value (« Indice : » then « A3 » 95 mm to the right). A second
 * distant value shaped like an index makes the line a list, which reads nothing (« Indice : A | B »). Never used for the
 * region's whole text: there « | » would hide a second value that keeps the block in doubt.
 */
const lineText = (line: readonly Item[]) => line.map((item, at) =>
  at && item.x - (line[at - 1].x + line[at - 1].width) > SAME_BLOCK.across ? `| ${item.str}` : item.str).join(" ");

/** The items running left to right, as lines from top to bottom, each from left to right. */
function readLines(items: readonly Item[]) {
  const lines: Item[][] = [];
  for (const item of items.filter((entry) => entry.leftToRight).toSorted((a, b) => a.y - b.y || a.x - b.x)) {
    const line = lines.at(-1);
    if (line && sameBaseline(line[0], item)) line.push(item);
    else lines.push([item]);
  }
  return lines.map((line) => line.toSorted((a, b) => a.x - b.x));
}

/**
 * The drawing number and index of a classic labelled title block among the items of the larger lower-right region of
 * an A3 or larger sheet, with the inline reader of the corner. A false notice is worse than none: anything that may
 * pair a number and an index of two different blocks reads nothing. Read only when:
 * - every item that names a drawing number starts with that label and a colon; at least one
 *   item labels the index with a colon, and every item that names an index (« Ind. D », a table header « Ind. »)
 *   reads that same index on its own line (an empty « Indice : » cell never takes the next line);
 * - every number and index label reads the block's value on its own line, from a value within `SAME_BLOCK.across` of
 *   the label or of the item before it, blank items left out (an empty « Indice : » cell never takes the format cell
 *   « A3 » of the next column; a second « N° plan : » whose value lies in another column keeps the block in doubt);
 * - each index sits at or below each number: later on its line through « label : value » fields, or under it in its
 *   column (`SAME_BLOCK`) with only « label : value » fields between them;
 * - the line above the number does not introduce another drawing (« Nota : voir », « Plan de repérage », a line ending
 *   with a colon), nor does any text left of the number and index labels, from one line above the highest to one line
 *   below the lowest (« Plan de repérage » beside the number, a merged cell beside the rows, « Plan support
 *   architecte – Indice : D »). Every item there counts, fields too: a grid whose other column names a heading word
 *   (« Architecte : Atelier fictif », « Situation : 12 rue fictive ») reads nothing, the price of a list of notes
 *   that no rule can close;
 * - the region names no other drawing: no list or « Fond de plan » box, no other drawing code (the sheet's own number
 *   under a label MergeOne does not know, « Plan : P11-R1-01 », makes the labelled one another drawing's).
 * A truncated region and labels not running left to right read nothing. A level, building or discipline whose label
 * lies outside the block, or whose labels do not all read that value on their line, is left out.
 */
export function readLabelledTitleBlock(region: PdfTextItems | undefined): PlanIdentity | null {
  if (!region || region.truncated || Math.min(region.pageWidth, region.pageHeight) < MIN_SHORT_SIDE_PT) return null;
  // PDF.js fills the gap between two texts of a line with a blank item: left in, it would hide that gap.
  const items: Item[] = region.items.filter((item) => item.str.trim()).map((item) => ({ ...item, text: normalized(item.str) }));
  const lines = readLines(items);
  const text = [...lines.map((line) => line.map((item) => item.str).join(" ")),
    ...items.filter((item) => !item.leftToRight).map((item) => item.str)].join("\n");
  const identity = readPlanTitleBlock(text);
  const plain = normalized(text);
  if (!identity?.number || !identity.revision || OTHER_DRAWINGS.test(plain)) return null;
  const own = identity.number.replace(/[^a-z0-9]/g, "");
  // The values of the block's level, building or discipline (« Niveau : R-1 ») are no drawing's.
  const scope = new Set([identity.level, identity.building, identity.discipline]);
  const codes = (plain.match(CODE) ?? []).filter((code) => /[a-z]/.test(code) && /\d/.test(code) && !scope.has(code));
  if (codes.some((code) => code.replace(/[^a-z0-9]/g, "") !== own)) return null;
  // The rest of an item's line, from the item on: where its value must be.
  const lineFrom = (item: Item) => (lines.find((line) => line.includes(item)) ?? []).filter((other) => other.x >= item.x);
  const restOfLine = (item: Item) => lineText(lineFrom(item));
  const named = (kind: keyof typeof LABEL_ITEMS) => items.filter((item) => LABEL_ITEMS[kind].test(item.text));
  const numbers = named("number");
  const indexes = named("revision");
  if (!numbers.length || !indexes.some((item) => INDEX_FIELD.test(item.text))) return null;
  if (![...numbers, ...indexes].every((item) => item.leftToRight)) return null;
  if (!numbers.every((item) => NUMBER_FIELD.test(item.text))) return null;
  // Each label reads the block's value on its own line: a number or an index of another block keeps it in doubt.
  const reads = (item: Item, kind: keyof PlanIdentity) => readPlanTitleBlock(restOfLine(item))?.[kind] === identity[kind];
  if (!numbers.every((item) => reads(item, "number")) || !indexes.every((item) => reads(item, "revision"))) return null;
  // Nor may text beside the labels introduce another drawing: left of them, from one line above the highest label to
  // one line below the lowest (« Plan de repérage » beside the number, a merged cell beside its rows).
  const labelled = [...numbers, ...indexes];
  const lineHeight = Math.max(...labelled.map((item) => item.height));
  const top = Math.min(...labelled.map((item) => item.y - item.height)) - lineHeight;
  const bottom = Math.max(...labelled.map((item) => item.y)) + lineHeight;
  // Every item of the band but the labels, in reading order: a heading cut in two items (« Plan de » then
  // « situation ») stays one.
  const band = lines.flat().filter((item) => item.y >= top && item.y <= bottom && !labelled.includes(item));
  const introducedBeside = (labelItem: Item) => {
    // A number label starts its item; an index label may follow text in its own (« Plan support architecte – Indice : D »).
    const own = indexes.includes(labelItem) ? labelItem.text.slice(0, labelItem.text.search(LABEL_ITEMS.revision)) : "";
    const before = normalized([...band.filter((item) => item.x < labelItem.x).map((item) => item.str), own].join(" "));
    return HEADING.test(before) || OTHER_DRAWINGS.test(before);
  };
  if (labelled.some(introducedBeside)) return null;
  const field = (item: Item) => FIELD.test(item.text) && !HEADING.test(item.text);
  const follows = (index: Item, number: Item) => {
    if (index === number) return true;
    if (sameBaseline(index, number)) {
      // Later on the number's line, each piece within 15 mm of the one before, only fields between.
      const run = lineFrom(number).filter((item) => item.x <= index.x && item.text);
      return run.at(-1) === index && run.every((item, at) => at === 0
        || item.x - (run[at - 1].x + run[at - 1].width) <= SAME_BLOCK.across)
        // Between them, fields, or the value of the label just before (« N° plan : » then « PLB-302 » as two items).
        && run.slice(1, -1).every((item, at) => field(item) || run[at].text.endsWith(":"));
    }
    if (index.y < number.y || index.y - number.y > SAME_BLOCK.down || !inColumn(index, number)) return false;
    return items.every((item) => !item.text || !inColumn(item, number) || item.y <= number.y || item.y >= index.y
      || sameBaseline(item, number) || sameBaseline(item, index) || field(item));
  };
  if (!indexes.every((index) => numbers.every((number) => follows(index, number)))) return null;
  for (const number of numbers) {
    // Up the column, line by line: the line just above, then, past « label : value » fields (« Échelle : 1/200 »), the
    // first other line, may introduce another drawing (« Plan de repérage » over an inset's fields).
    let below = number;
    for (let first = true; ; first = false) {
      const above = items.filter((item) => item.text && inColumn(item, number) && item.y < below.y && !sameBaseline(item, below)
        && below.y - item.y <= 2.5 * number.height).toSorted((a, b) => b.y - a.y)[0];
      const heading = above && normalized(restOfLine(above));
      if (!heading) break;
      if (HEADING.test(heading)) return null;
      if (first && (heading.endsWith(":") || (!heading.includes(":") && /^plan(?![a-z])/.test(heading)))) return null;
      if (!field(above)) break;
      below = above;
    }
  }
  const near = (others: Item[]) => others.every((other) => other.leftToRight && numbers.every((number) =>
    (inColumn(other, number) && Math.abs(other.y - number.y) <= SAME_BLOCK.down)
    || (sameBaseline(other, number) && Math.max(other.x - (number.x + number.width), number.x - (other.x + other.width)) <= SAME_BLOCK.across)));
  const inBlock = (kind: "level" | "building" | "discipline") => {
    const labels = named(kind);
    return near(labels) && labels.every((item) => reads(item, kind)) ? identity[kind] : null;
  };
  return { ...identity, level: inBlock("level"), building: inBlock("building"), discipline: inBlock("discipline") };
}
