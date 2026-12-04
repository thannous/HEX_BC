/**
 * The numbers a member's sentence says, found once for the assistant's two checks of a value said: the material request
 * (`checkDictatedLines`, TI-744) and the guided review of the takeoff (`takeoffReviewPrepareAction`, TI-745). Each
 * occurrence comes with where it stands and what it is, so that no check takes a rank, a size, a bound of a range, a part
 * of a date, one of two alternatives, a signed or a denied number for a quantity. Digits only: a number written in words
 * is not found, and its value stays to check.
 */

export type SaidNumberKind =
  /** « 12 », « 30,5 », « 1 200 », « 30m », « 120 m2 »: nothing else is said about it. */
  | "plain"
  /** « 8e », « 1er », « 3ème », « 8 ième », « 2nd », « 8° », « ligne 3 », « la 3 ». */
  | "rank"
  /** « -1 200 », « - 1 200 », « −5 », « +5 », « moins 5 ». */
  | "signed"
  /** A bound of « 12 à 15 », « de 12 m à 15 m », « entre 12 et 15 », « 12-15 », « 12 jusqu’au 15 », « 12 ~ 15 ». */
  | "range"
  /** A part of « le 12/03 », « 12/03/2026 », « 3 décembre », « 2026-12-03 », « 14h30 ». */
  | "date"
  /** One of « 40 ou 50 », « 40 coudes ou bien 50 », « 40 voire 50 », « soit 40 soit 50 ». */
  | "alternative"
  /** « DN 50 », « Ø 42 », « diamètre de 42 », « 42 mm », « 42×1,5 », « 42 par 1,5 », « 20/27 », « 3/4" », « M10 ». */
  | "dimension"
  /** A number a negation governs: « pas 40 », « pas de 40 », « non pas 40 », « jamais 40 ». */
  | "negated"
  /** « 5.2.1 », « n° 12 », « poste 4 », « article 4 », « lot 8 », « page 8 », « #8 », « réf. 12 », « code 12 ». */
  | "reference";

export type SaidNumber = {
  kind: SaidNumberKind;
  /** Where the occurrence starts and ends in the prepared sentence (`prepareSentence`), its marker included: « DN 50 ». */
  start: number;
  end: number;
  /** Its value when it is one number: « 1 200 » is 1200 and « 30,5 » is 30.5; null for « 42×1,5 » or « 5.2.1 ». */
  value: number | null;
  /** Its digits are grouped as thousands: « 1 200 », « 1’200 ». */
  grouped: boolean;
  /** The number alone of a marked size: « 42 » in « Ø 42 » or « 42 mm », « 50 » in « DN 50 », « 3/4 » in « 3/4" ». */
  size: { start: number; end: number } | null;
};

/** What decides the kind when an occurrence is several things at once: « pas 12 à 15 » is a range, « pas DN 40 » denied. */
const PRECEDENCE: readonly SaidNumberKind[] = ["date", "range", "alternative", "signed", "negated", "rank", "reference", "dimension"];

/** How far before or after a number its markers are looked for: a few words, never the whole sentence. */
const WINDOW = 48;
/** A space within a line. */
const H = "[^\\S\\n\\r]";
const DASH = "[\\-‐‑‒–—−﹣－⁻₋]";
const UNIT = "(?<!\\p{L})(?:m|ml|mm|cm|dm|km|m2|m3|kg|g|l|u|pcs?|pces?|pi[eè]ces?|m[eè]tres?|millim[eè]tres?|centim[eè]tres?|litres?|kilos?|unit[ée]s?)(?!\\p{L})";
const WORD = "\\p{L}+";
const START = "(?:^|[^\\p{L}])";
const pattern = (source: string) => new RegExp(source, "iu");

/** Digits, thousands grouped by a space or an apostrophe (« 1 200 », « 1’200 ») or not, then decimal or reference parts. */
const NUMBER = /(?<![0-9])(?:[0-9]{1,3}(?:[ ’'][0-9]{3})+(?![0-9])|[0-9]+)(?:[.,][0-9]+)*/g;
/** « m2 », « cm3 »: the power of a unit, not a number said. */
const UNIT_POWER_BEFORE = /(?:^|[^\p{L}])(?:m|cm|mm|dm)$/u;
const CROSS_GAP = pattern(`^${H}*(?:[x×*]|par|sur|fois)${H}*$`);
const TIME_GAP = pattern(`^${H}*h${H}*$`);
const SLASH_GAP = /^[/⁄]$/u;
/** The words after which « 12/03 » is a date; otherwise « 20/27 », « 3/4 » is a size. */
const DATE_WORD_BEFORE = pattern(`${START}(?:le|du|au|jusqu['’]au|d[eè]s le|depuis le)${H}*$`);
/** A connector stands as a word of its own: the « a » of « vannes » joins nothing. */
const connector = (words: string) => `(?<!\\p{L})(?:${words})(?!\\p{L})`;
const DASH_GAP = pattern(`^${H}*(?:${UNIT}${H}*)?(?:${DASH}|~)${H}*(?:${UNIT}${H}*)?$`);
const RANGE_GAP = pattern(`^${H}*(?:${WORD}${H}*)?,?${H}*${connector(`à|a|au|jusqu['’]?${H}*(?:à|au)`)}${H}*(?:${WORD}${H}*)?$`);
const BETWEEN_GAP = pattern(`^${H}*(?:${UNIT}${H}*)?${connector("et")}${H}*(?:${UNIT}${H}*)?$`);
const BETWEEN_BEFORE = pattern(`${START}entre${H}+$`);
const ALTERNATIVE_GAP = pattern(`^${H}*(?:${WORD}${H}*)?,?${H}*(?:${connector(`ou(?:${H}+(?:bien|alors))?|voire|sinon|soit`)}|/)${H}*(?:${WORD}${H}*)?$`);
const SIGN_BEFORE = pattern(`(?:${DASH}|\\+|${START}moins)${H}*$`);
const AT_LEAST_BEFORE = pattern(`${START}au${H}+moins${H}*$`);
/** A dash that opens a line, a space after it, is a bullet: « - 12 coudes ». */
const BULLET = pattern(`^${H}*${DASH}${H}+$`);
const SIZE_BEFORE = pattern(`(?:[Øø⌀]|${START}diam(?:[èe]tre)?\\.?(?:${H}+de)?)${H}*$`);
const NOMINAL_BEFORE = pattern(`${START}(?:d\\.?${H}*n|p\\.?${H}*n)\\.?${H}*:?${H}*$`);
const SIZE_AFTER = pattern(`^${H}*(?:(?:mm|cm|millim[eè]tres?|milli|centim[eè]tres?|pouces?)(?!\\p{L})|["″]|'')`);
const GLUED_LETTERS_BEFORE = /\p{L}+$/u;
const RANK_AFTER = /^( ?)(\p{L}+|°)/u;
const RANK_GLUED = /^(?:e|er|re|ere|eme|ieme|em|me|nd|nde|ers|res|es|eres|emes|iemes|nds|ndes|o|°)$/u;
const RANK_SPACED = /^(?:e|er|re|ere|eme|ieme|nd|nde|°)$/u;
const RANK_BEFORE = pattern(`${START}(?:lignes?|rang|la|le)${H}+$`);
const REFERENCE_BEFORE = pattern(`(?:${START}(?:postes?|articles?|lots?|pages?|r[ée]f[ée]rences?|r[ée]f\\.?|codes?|num[ée]ro|num\\.?|n${H}?°|no\\.)|#)${H}*:?${H}*#?${H}*$`);
const HOUR_AFTER = /^\s?h(?![\p{L}])/iu;
const MONTH = "janv(?:ier)?|f[ée]v(?:rier)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|ao[uû]t|sept(?:embre)?|oct(?:obre)?|nov(?:embre)?|d[ée]c(?:embre)?";
const DATES = [
  /(?<![0-9])[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?![0-9])/g,
  new RegExp(`(?<![0-9])[0-9]{1,2}(?:er)?\\s+(?:${MONTH})(?!\\p{L})(?:\\.?\\s+[0-9]{4}(?![0-9]))?`, "giu"),
  new RegExp(`(?<!\\p{L})(?:${MONTH})\\.?\\s+[0-9]{4}(?![0-9])`, "giu"),
];
/** A negation that governs the number right after it. « n’oublie pas 4 bouchons » asks for them. */
const NEGATION_BEFORE = pattern(`${START}(?:pas|jamais|aucune?|ni|sans|non${H}+pas)(?:${H}+(?:de|du|des)|${H}*d['’])?${H}*$`);
const NOT_FORGET_BEFORE = pattern(`oubli\\p{L}*${H}+pas(?:${H}+(?:de|du|des)|${H}*d['’])?${H}*$`);
// « n’ » denies, the n of « n° » does not.
const NEGATION = /(?<!\p{L})(?:pas|non|aucune?|jamais|ni|sans|ne|n)(?![\p{L}°])/u;

const plainLetters = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * A sentence as the checks read it: compatibility forms folded (NFKC: « ² » is 2, a full-width « － » a minus sign, a
 * thin space a space) and format characters dropped (a zero-width space). Every position this module gives is in it.
 */
export function prepareSentence(sentence: string) {
  return sentence.normalize("NFKC").replace(/\p{Cf}/gu, "");
}

/** Whether words deny: « pas », « ne », « n’ », « aucun », « jamais », « ni », « sans », « non ». */
export function saysNegation(words: string) {
  return NEGATION.test(plainLetters(words));
}

type Draft = {
  start: number; end: number; digits: string; parts: number; joined: "cross" | "time" | "slash" | null;
  kinds: Set<SaidNumberKind>; size: SaidNumber["size"];
};

/** Every number of `sentence`, in order, with what it is. */
export function saidNumbers(sentence: string): SaidNumber[] {
  const text = prepareSentence(sentence);
  const found: Draft[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const start = match.index;
    const end = start + match[0].length;
    if (/^[23]$/.test(match[0]) && UNIT_POWER_BEFORE.test(text.slice(Math.max(0, start - 4), start)) && !/[\p{L}0-9]/u.test(text[end] ?? "")) continue;
    const previous = found.at(-1);
    const gap = previous ? text.slice(previous.end, start) : "";
    // « 42×1,5 » and « 20/27 » are one size, « 14h30 » one time: none of their numbers is said alone.
    const joined = !previous || gap.length > WINDOW ? null : CROSS_GAP.test(gap) ? "cross"
      : TIME_GAP.test(gap) && match[0].length === 2 ? "time" : SLASH_GAP.test(gap) && previous.joined !== "cross" ? "slash" : null;
    if (previous && joined) {
      previous.joined = joined;
      previous.parts += 1;
      previous.end = end;
      continue;
    }
    found.push({ start, end, digits: match[0], parts: 1, joined: null, kinds: new Set(), size: null });
  }
  const dates = DATES.flatMap((date) => [...text.matchAll(date)].map(({ index, 0: said }) => [index, index + said.length]));
  found.forEach((number, index) => {
    const before = text.slice(Math.max(0, number.start - WINDOW), number.start);
    const after = text.slice(number.end, number.end + WINDOW);
    const digits = { start: number.start, end: number.end };
    if (number.joined === "cross") number.kinds.add("dimension");
    if (number.joined === "time" || dates.some(([start, end]) => start < number.end && number.start < end)) number.kinds.add("date");
    // « 12/03 » after « le » or with its year is a date; « 20/27 », « 3/4 » is a size.
    if (number.joined === "slash" && (number.parts > 2 || DATE_WORD_BEFORE.test(before))) number.kinds.add("date");
    else if (number.joined === "slash") {
      number.kinds.add("dimension");
      number.size = digits;
    }
    const rank = RANK_AFTER.exec(after);
    if (rank && (rank[1] ? RANK_SPACED : RANK_GLUED).test(plainLetters(rank[2]))) number.kinds.add("rank");
    if (RANK_BEFORE.test(before)) number.kinds.add("rank");
    if (HOUR_AFTER.test(after)) number.kinds.add("date");
    if (REFERENCE_BEFORE.test(before) || (!number.joined && number.digits.split(/[.,]/).length > 2)) number.kinds.add("reference");
    const sizeBefore = SIZE_BEFORE.exec(before);
    const nominal = sizeBefore ? null : NOMINAL_BEFORE.exec(before);
    const sizeAfter = SIZE_AFTER.exec(after);
    const marker = sizeBefore ?? nominal ?? (number.joined ? null : GLUED_LETTERS_BEFORE.exec(before));
    if (sizeBefore || nominal || sizeAfter) number.size = digits;
    if (marker) number.start -= marker[0].replace(/^[^\p{L}Øø⌀]+/u, "").length;
    if (sizeAfter) number.end += sizeAfter[0].length;
    if (marker || sizeAfter) number.kinds.add("dimension");
    // A sign stands right before the number, unless it opens the line as a bullet or « au moins » bounds it.
    const sinceLast = text.slice(Math.max(found[index - 1]?.end ?? 0, number.start - WINDOW), number.start);
    const line = text.slice(text.lastIndexOf("\n", number.start - 1) + 1, number.start);
    if (SIGN_BEFORE.test(sinceLast) && !AT_LEAST_BEFORE.test(sinceLast) && !BULLET.test(line)) number.kinds.add("signed");
    if (NEGATION_BEFORE.test(sinceLast) && !NOT_FORGET_BEFORE.test(sinceLast)) number.kinds.add("negated");
  });
  found.slice(1).forEach((number, index) => {
    const previous = found[index];
    const gap = text.slice(previous.end, number.start);
    // A rank or a reference bounds nothing: « mets la ligne 3 à 25 » says 25. No range runs over a line.
    if (gap.length > WINDOW || [previous, number].some(({ kinds }) => kinds.has("rank") || kinds.has("reference"))) return;
    const between = BETWEEN_GAP.test(gap) && BETWEEN_BEFORE.test(text.slice(Math.max(0, previous.start - WINDOW), previous.start));
    const pair = DASH_GAP.test(gap) || RANGE_GAP.test(gap) || between ? "range" : ALTERNATIVE_GAP.test(gap) ? "alternative" : null;
    if (pair) [previous, number].forEach(({ kinds }) => kinds.add(pair));
  });
  return found.map(({ start, end, digits, joined, kinds, size }) => {
    const parts = digits.replace(/[ ’']/g, "").split(/[.,]/);
    return {
      kind: PRECEDENCE.find((kind) => kinds.has(kind)) ?? "plain",
      start, end, size,
      value: joined || parts.length > 2 ? null : Number(parts.join(".")),
      grouped: /[ ’']/.test(digits),
    };
  });
}
