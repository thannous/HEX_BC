import { TAKEOFF_LEVEL_PATTERNS, TAKEOFF_ROOF_LEVEL, takeoffLevelRank } from "@/lib/takeoff/page-triage";

/**
 * The altitude of a building level as a plan prints it, above its title block: « Niveau fini NGF R+1 : 34.35 »,
 * « Niveau brut NGF SS1 : 28.40 », « SS2-bis - NIVEAU FINI 24,85 m ». One printed line carries a level, a nature (fini
 * or brut), often a datum (NGF, IGN69…) and the altitude. Only such a line is read: a level and an altitude printed
 * together, with a word saying it is a level's altitude (fini, brut, a datum, « altitude » or « cote »: « niveau »
 * alone names the level, not its altitude). An altitude is never taken from a bare number, from a surface, a thickness
 * or another measure, from a line with two levels or two altitudes, nor passed from one level to another. A sign
 * counts only glued to the digits: « RDC - 31.20 » is 31.20. Client-safe: no server import.
 */

export type LevelAltitudeNature = "fini" | "brut" | "unknown";

/** The altitudes a level may have, in metres, bounds included: read on a plan, typed or saved. */
export const LEVEL_ALTITUDE_RANGE = { min: -1000, max: 10000 } as const;

export type LevelAltitudeCandidate = {
  /** The canonical token (RDC, R+1, SS1, TOITURE), or a half level as written (SS2-bis). */
  level: string;
  altitude_m: number;
  altitude_nature: LevelAltitudeNature;
  altitude_datum: string | null;
  /** The line as printed, whitespace collapsed (at most 200 characters). */
  text: string;
};

/** A text item placed on the displayed page (the shape of the PDF reader's `textItems`). */
export type LevelTextItem = { str: string; eol: boolean; x: number; y: number; width: number; height: number; leftToRight: boolean };

export const LEVEL_ALTITUDE_TEXT_MAX = 200;

const ROOF_PATTERN = /(?<![\p{L}\p{N}])(?:toiture|toit|terrasse|TT)(?![\p{L}\p{N}])/giu;
// A half level glued to its level: « SS2-bis », « R+1 ter ».
const HALF_LEVEL_SUFFIX = /^[ \t]*-?[ \t]*(bis|ter)(?![\p{L}\p{N}])/iu;
const HALF_LEVEL_STEP: Record<string, number> = { bis: 0.5, ter: 0.75 };
const NATURE_FINI = /(?<![\p{L}\p{N}])finis?(?![\p{L}\p{N}])/iu;
const NATURE_BRUT = /(?<![\p{L}\p{N}])bruts?(?![\p{L}\p{N}])/iu;
// A word saying the number is a level's altitude (a datum says it too).
const ALTITUDE_WORD = /(?<![\p{L}\p{N}])(?:altitude|cote|finis?|bruts?)(?![\p{L}\p{N}])/iu;
// A line about another measure: a surface, a height, a thickness, the sheet's index or scale.
const OTHER_MEASURE = /(?<![\p{L}\p{N}])(?:surfaces?|sdp|shon|shab|hsp|hauteurs?|[ée]paisseurs?|indices?|[ée]chelles?|(?:[ée]p|ind|[ée]ch)(?:\.|(?![\p{L}\p{N}])))/iu;
// A number of another unit: a surface, a volume, a length in mm, cm or ml, a percentage.
const OTHER_UNIT = /\d[ \t]?(?:m[²³23]|ml|mm|cm|%)(?![\p{L}\p{N}])/iu;
const DATUMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?<![\p{L}\p{N}])NGF[ \t]*[-/]?[ \t]*IGN[ \t]*-?[ \t]*69(?![\p{L}\p{N}])/giu, "NGF-IGN69"],
  [/(?<![\p{L}\p{N}])IGN[ \t]*-?[ \t]*69(?![\p{L}\p{N}])/giu, "IGN69"],
  [/(?<![\p{L}\p{N}])NGF(?![\p{L}\p{N}])/giu, "NGF"],
  [/(?<![\p{L}\p{N}])NVP(?![\p{L}\p{N}])/gu, "NVP"],
];
// A printed altitude: one to four digits, a decimal comma or point and one to three decimals, an optional unit. Never
// glued to a letter, a digit or another decimal separator (a date, a reference). Its sign is glued to the digits and
// follows a space, a colon or the line's start: a hyphen between spaces, or right after the level, is a separator.
const ALTITUDE_PATTERN = /(?:(?<=^|[\s:=(])([+\-−]))?(?<![\p{L}\p{N}.,])(\d{1,4})[.,](\d{1,3})(?![\p{N}]|[.,]\d)(?:[ \t]?m(?![\p{L}\p{N}]))?/gu;
// What stands for a level token once read, so that a hyphen right after it is not a sign.
const LABEL_MARK = "#";

type LabelMatch = { level: string; index: number; length: number };

/** A printed text as one clean line: control characters become spaces, whitespace is collapsed. */
export function cleanPrintedText(text: string) {
  return text.normalize("NFC").replace(/\p{Cc}/gu, " ").replace(/\s+/gu, " ").trim();
}
const collapse = cleanPrintedText;

/** The levels a text names, with their place: canonical tokens, the roof, and half levels as written. */
export function readLevelLabels(text: string): LabelMatch[] {
  const found: LabelMatch[] = [];
  for (const [pattern, format] of TAKEOFF_LEVEL_PATTERNS) {
    const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    for (let match = global.exec(text); match; match = global.exec(text)) {
      const end = match.index + match[0].length;
      const suffix = HALF_LEVEL_SUFFIX.exec(text.slice(end));
      const level = format(match);
      found.push(suffix
        ? { level: `${level}-${suffix[1].toLowerCase()}`, index: match.index, length: match[0].length + suffix[0].length }
        : { level, index: match.index, length: match[0].length });
    }
  }
  ROOF_PATTERN.lastIndex = 0;
  for (let match = ROOF_PATTERN.exec(text); match; match = ROOF_PATTERN.exec(text)) {
    // « TT » counts only in capitals: a title block's abbreviation, not a word.
    if (match[0].length === 2 && match[0] !== "TT") continue;
    found.push({ level: TAKEOFF_ROOF_LEVEL, index: match.index, length: match[0].length });
  }
  return found.sort((left, right) => left.index - right.index);
}

/** Building order of a level label read here (half levels between theirs and the next); null for any other label. */
export function takeoffLevelLabelRank(level: string): number | null {
  const half = /^(.+)-(bis|ter)$/u.exec(level);
  if (half) {
    const base = takeoffLevelRank(half[1]);
    return base === null ? null : base + HALF_LEVEL_STEP[half[2]];
  }
  return takeoffLevelRank(level);
}

function blank(text: string, from: number, length: number, mark = " ") {
  return text.slice(0, from) + mark.repeat(length) + text.slice(from + length);
}

/** The level altitude a printed line carries, or null when the line is not exactly one level's altitude. */
export function readLevelAltitudeLine(line: string): LevelAltitudeCandidate | null {
  const text = collapse(line);
  if (!text || text.length > LEVEL_ALTITUDE_TEXT_MAX || OTHER_MEASURE.test(text) || OTHER_UNIT.test(text)) return null;
  const labels = readLevelLabels(text);
  const levels = new Set(labels.map((label) => label.level));
  if (levels.size !== 1) return null;
  // The numbers of the level tokens and of the datum are no altitude.
  let rest = text;
  for (const label of labels) rest = blank(rest, label.index, label.length, LABEL_MARK);
  let datum: string | null = null;
  for (const [pattern, name] of DATUMS) {
    pattern.lastIndex = 0;
    for (let match = pattern.exec(rest); match; match = pattern.exec(rest)) {
      datum ??= name;
      rest = blank(rest, match.index, match[0].length);
    }
  }
  if (!datum && !ALTITUDE_WORD.test(text)) return null;
  const altitudes = [...rest.matchAll(ALTITUDE_PATTERN)];
  if (altitudes.length !== 1) return null;
  const [, sign, units, decimals] = altitudes[0];
  const value = Number(`${units}.${decimals}`) * (sign === "-" || sign === "−" ? -1 : 1) || 0;
  if (!Number.isFinite(value) || value < LEVEL_ALTITUDE_RANGE.min || value > LEVEL_ALTITUDE_RANGE.max) return null;
  const fini = NATURE_FINI.test(text), brut = NATURE_BRUT.test(text);
  return {
    level: [...levels][0],
    altitude_m: Math.round(value * 1000) / 1000,
    altitude_nature: fini === brut ? "unknown" : fini ? "fini" : "brut",
    altitude_datum: datum,
    text,
  };
}

/**
 * The printed lines of a page from its placed text items. Items running left to right on one baseline are joined in
 * x order; a wide gap (a column, the title block beside a note) starts another line. An item that does not run left to
 * right is a line of its own, and also forms one line with the next such item in reading order (two adjacent items).
 */
export function groupTextItemsIntoLines(items: readonly LevelTextItem[]): string[] {
  const lines: string[] = [];
  const flat = items.filter((entry) => entry.leftToRight && entry.height > 0 && entry.str.trim());
  const sorted = [...flat].sort((left, right) => left.y - right.y || left.x - right.x);
  let row: LevelTextItem[] = [];
  const flush = () => {
    if (!row.length) return;
    row.sort((left, right) => left.x - right.x);
    let text = row[0].str, end = row[0].x + row[0].width, height = row[0].height;
    for (const next of row.slice(1)) {
      const gap = next.x - end;
      height = Math.max(height, next.height);
      if (gap > 2.5 * height) {
        lines.push(text);
        text = next.str;
      } else {
        text += gap > 0.1 * height || /\s$/u.test(text) ? ` ${next.str}` : next.str;
      }
      end = Math.max(end, next.x + next.width);
    }
    lines.push(text);
    row = [];
  };
  for (const entry of sorted) {
    const baseline = row.length ? row[0].y : entry.y;
    const tolerance = 0.35 * Math.max(entry.height, row[0]?.height ?? 0);
    if (row.length && Math.abs(entry.y - baseline) > tolerance) flush();
    row.push(entry);
  }
  flush();
  // A rotated item is a line of its own; it continues into the next rotated item only when that item follows it in the
  // page's order (blank items aside) and starts close to it: never across another text, nor to a number far away.
  items.forEach((entry, index) => {
    if (entry.leftToRight || !entry.str.trim()) return;
    lines.push(entry.str);
    if (entry.eol) return;
    let after = index + 1;
    while (after < items.length && !items[after].str.trim() && !items[after].eol) after += 1;
    const next = items[after];
    if (!next || next.leftToRight || !next.str.trim()) return;
    if (Math.hypot(next.x - entry.x, next.y - entry.y) <= Math.max(30, 12 * entry.str.length)) lines.push(`${entry.str} ${next.str}`);
  });
  return lines.map(collapse).filter(Boolean);
}

/** The level altitudes a page prints, once per level, nature, datum and altitude, in reading order. */
export function readLevelAltitudes(items: readonly LevelTextItem[]): LevelAltitudeCandidate[] {
  const seen = new Set<string>();
  const found: LevelAltitudeCandidate[] = [];
  for (const line of groupTextItemsIntoLines(items)) {
    const candidate = readLevelAltitudeLine(line);
    if (!candidate) continue;
    const key = [candidate.level, candidate.altitude_nature, candidate.altitude_datum, candidate.altitude_m].join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(candidate);
  }
  return found;
}
