import { foldWords } from "@/lib/text/fold";
import { compactSearchText, planSearchHits, planSearchNeighbours, type PlanSearchGroup, type PlanSearchHit, type PlanSearchSheetIndex } from "./plan-search";
import { matchesTarget, posteTarget, printedTarget, targetLabel } from "./plan-trade-detection-target";
import type { TradeScanIndex } from "./plan-trade-ocr";
import type { VectorText } from "./vectors/extraction";
import { textFrame } from "./vectors/geometry";
import { mergeTextLineRuns } from "./vectors/labels";
import { airNetworkOfLegendCode, networkOfLegendCode } from "./vectors/vocabulary";

type Piece = PlanSearchSheetIndex["pieces"][number];
type Row = { line: VectorText; pieces: Piece[]; uncertain: boolean };
type Target = NonNullable<ReturnType<typeof printedTarget>>;

/** The scope displayed to the estimator, including any network and size we will require. */
export function tradeSearchLabel(designation: string): string | null {
  const target = posteTarget(designation);
  return target ? targetLabel(target) : null;
}

// A label can straddle fonts. Use exactly the same baselines as the vector reader, and
// keep all source pieces so that the reader highlights the complete printed constraint.
function sheetRows(index: PlanSearchSheetIndex & Partial<Pick<TradeScanIndex, "uncertain">>): Row[] {
  const source = new Map<VectorText, Piece>();
  for (const piece of index.pieces) {
    const { text: str, x, y, angle, width, height } = piece;
    source.set({ str, x, y, angle, width, height }, piece);
  }
  return mergeTextLineRuns([...source.keys()]).map(({ line, runs }) => {
    const pieces = runs.map((run) => source.get(run.text)!);
    return { line, pieces, uncertain: pieces.some((piece) => index.uncertain?.has(piece.id)) };
  });
}

const heading = /^(?:legendes?|nomenclatures?|tableaux?|bordereaux?|cartouche|details? types?|designations?|quantites?|qte|reperes? (?:type|description|designation))\b/;

// A label printed in a schedule describes the key, not another installation. Follow only
// consecutive rows in the heading's own direction, stopping at a break in the column.
function schedules(rows: Row[]) {
  const excluded = new Set<Row>();
  const legends = new Set<Row>();
  const definitions = new Map<Row, Row | null>();
  for (const title of rows) {
    if (!/^[a-z]/.test(title.pieces[0].compact)) continue;
    const name = foldWords(title.line.str);
    if (!heading.test(name)) continue;
    const { height, width, angle, x, y } = title.line;
    const axes = textFrame(angle);
    const column: Array<{ row: Row; down: number }> = [];
    for (const row of rows) {
      const dx = row.line.x - x, dy = row.line.y - y;
      const along = axes.along(dx, dy), down = -axes.up(dx, dy);
      if (along < -2 * height || along > Math.max(width + height, 16 * height) || down < -height / 2) continue;
      column.push({ row, down });
    }
    let bottom = 0;
    for (const { row, down } of column.sort((a, b) => a.down - b.down)) {
      if (down - bottom > 4 * height) break;
      excluded.add(row);
      if (!title.uncertain && down > height / 2) {
        if (/^legendes?\b/.test(name)) legends.add(row);
        if (/^(?:legendes?|nomenclatures?)\b/.test(name)) {
          // Do not join separate OCR boxes when the heading is ambiguous.
          definitions.set(row, definitions.has(row) ? null : title);
        }
      }
      bottom = down;
    }
  }
  return { excluded, legends, definitions };
}

// Only keep the legend rows with the immutable search index. Thousands of
// unrelated text runs can be released after a lookup on a dense sheet.
const definitionsBySheet = new WeakMap<PlanSearchSheetIndex, Map<Row, Row | null>>();

function definitionRows(index: PlanSearchSheetIndex) {
  let rows = definitionsBySheet.get(index);
  if (!rows) {
    rows = schedules(sheetRows(index)).definitions;
    definitionsBySheet.set(index, rows);
  }
  return rows;
}

const keyPattern = /^[A-Z]{1,5}(?:-?\d{1,3})?$/;
// A hyphen inside an identifier is not a separator. In particular neither
// "BS-1A" nor OCR's "BS - 1 : ..." is a definition of "BS".
function readDefinition(text: string) {
  const explicit = /^([A-Z]{1,5}(?:-?\d{1,3})?)\s*[:=–—]\s*(\S.*)$/u.exec(text);
  if (explicit) return explicit;
  // A description can be legible without being a supported trade. In
  // particular "BS-BOUCHE EXTRACTION EXISTANTE" must still veto a different
  // meaning of BS. Keep the text intact until legendCodes checks the target.
  const entry = /^([A-Z]{1,5}(?:-?\d{1,3})?)(?:\s*-\s*|\s+)([^\s\d-].*)$/u.exec(text);
  if (!entry || /^[A-Z0-9-]+(?:\s*[:=–—]|\s+-\s+)/.test(entry[2])) return null;
  // A bare suffix like "-EX" may be the rest of the identifier.
  if (keyPattern.test(entry[2]) && !printedTarget(entry[2])) return null;
  return entry;
}

// The local OCR can pad a word enough to split a single printed row into
// two overlapping boxes. Only consult a unique neighbour in the same schedule.
// Never use this recovery for trade attribution or for a clipped word.
function scanDefinitionPieces(key: string, row: Row, rows: ReadonlyMap<Row, Row | null>) {
  const [first, next] = row.pieces;
  const heading = rows.get(row);
  if (!heading || first.text !== key || first.angle !== 0) return null;
  if (next) return /^\p{L}{3}/u.test(next.text) ? row.pieces : null;
  let found: Row | undefined;
  for (const [other, title] of rows) {
    if (title !== heading) continue;
    const { x, y, height, angle } = other.line;
    const overlap = first.x + first.width - x;
    if (other === row || angle !== 0 || x <= first.x + first.width / 2 || overlap < 0 ||
      overlap > first.height || Math.abs(y - first.y) > 0.25 * first.height ||
      Math.abs(height - first.height) > 0.3 * first.height) continue;
    if (found || other.uncertain || !/^\p{L}{3}/u.test(other.line.str)) return null;
    found = other;
  }
  return found ? [first, ...found.pieces] : null;
}

/** Only an exact, standalone key can offer the source chooser. Retain the
 * actual printed wording, including numerals, and never decide which is right. */
export function conflictingDefinitions(groups: readonly PlanSearchGroup[], selected: PlanSearchHit,
  indexes: ReadonlyMap<string, PlanSearchSheetIndex>, scans: ReadonlyMap<string, PlanSearchSheetIndex>) {
  const key = selected.text.trim();
  if (!keyPattern.test(key) || key.length < 2 || networkOfLegendCode(key) || airNetworkOfLegendCode(key)
    || /^(?:DN|BA)-?\d+$/.test(key)) return [];
  const meanings = new Set<string>();
  const sources: PlanSearchGroup[] = [];
  for (const { sheet, scan } of groups) {
    const index = (scan ? scans : indexes).get(sheet.id);
    if (!index) continue;
    const chains: Piece[][] = [];
    const rows = definitionRows(index);
    for (const row of rows.keys()) {
      if (row.uncertain) continue;
      const printed = readDefinition(row.line.str);
      const pieces = printed ? row.pieces : scan ? scanDefinitionPieces(key, row, rows) : null;
      if (!pieces) continue;
      const match = printed ?? readDefinition(pieces.map(piece => piece.text).join(" "));
      if (!match || match[1] !== key || !/\p{L}/u.test(match[2])) continue;
      meanings.add(match[2].trim().replace(/\s+/g, " ").toUpperCase());
      chains.push(pieces);
    }
    if (!chains.length) continue;
    const hits = planSearchHits(index, chains).map(hit => ({ ...hit, id: "definition:" + hit.id }));
    sources.push({ sheet, scan, hits });
  }
  return meanings.size > 1 ? sources : [];
}

// Never infer a trade from ambiguous initials on their own. A printed key under
// « Légende » may define them, once, for this sheet alone. Conflicting keys veto it.
function legendCodes(legends: Set<Row>) {
  const codes = new Map<string, Target | null>();
  for (const { line, uncertain } of legends) {
    const entry = readDefinition(line.str);
    if (!entry) continue;
    const code = compactSearchText(entry[1]);
    if (code.length < 2 || networkOfLegendCode(code) || airNetworkOfLegendCode(entry[1]) || /^(?:dn|ba)\d+$/.test(code)) continue;
    const target = uncertain ? null : printedTarget(entry[2]);
    const old = codes.get(code);
    codes.set(code, old === undefined || (old && target && targetLabel(old) === targetLabel(target)) ? target : null);
  }
  return codes;
}

function detectRows(index: PlanSearchSheetIndex) {
  const rows = sheetRows(index);
  const { excluded, legends, definitions } = schedules(rows);
  definitionsBySheet.set(index, definitions);
  const codes = legendCodes(legends);
  const starts = new Map(rows.map((row) => [row.pieces[0], row]));
  const found: Array<{ row: Row; target: Target }> = [];
  for (const row of rows) {
    const first = row.pieces[0];
    if (row.uncertain || excluded.has(row) || !/^[a-z]/.test(first.compact)) continue;
    const code = codes.size && keyPattern.test(row.line.str) ? compactSearchText(row.line.str) : null;
    const target = printedTarget(row.line.str) ?? (code && codes.get(code));
    if (!target) continue;
    // Some exporters paint a label more than once. Keep the first impression;
    // when two readings at the same origin disagree, neither can be trusted.
    const overprint = planSearchNeighbours(index, first).some((other) => {
      const printed = starts.get(other);
      if (!printed || Math.hypot(other.x - first.x, other.y - first.y) > 0.25 * first.height) return false;
      return printed.uncertain || other.id < first.id || compactSearchText(printed.line.str) !== compactSearchText(row.line.str);
    });
    if (!overprint) found.push({ row, target });
  }
  return found;
}

const bySheet = new WeakMap<PlanSearchSheetIndex, ReturnType<typeof detectRows>>();

/** Navigation only. No quantity, mark or answer is inferred from a label or its repetitions. */
export function detectTradeLabels(index: PlanSearchSheetIndex, designation: string): PlanSearchHit[] {
  const wanted = posteTarget(designation);
  if (!wanted) return [];
  let found = bySheet.get(index);
  if (!found) {
    found = detectRows(index);
    bySheet.set(index, found);
  }
  const matches = found.filter(({ target }) => matchesTarget(wanted, target));
  return planSearchHits(index, matches.map(({ row }) => row.pieces)).filter((hit) => !hit.zone);
}
