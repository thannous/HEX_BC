/**
 * The numbers a member's sentence says, found once for the assistant's two checks of a value said: the material request
 * (`checkDictatedLines`, TI-744) and the guided review of the takeoff (`takeoffReviewPrepareAction`, TI-745). Each
 * occurrence comes with where it stands and what it is, so that no check takes a rank, a size, a bound of a range, a part
 * of a date, one of two alternatives, a signed or a denied number for a quantity. Digits only: a number written in words
 * is not found, and its value stays to check.
 */

export type SaidNumberKind =
  /** « 12 », « 30,5 », « 1 200 », « 30m »: nothing else is said about it. */
  | "plain"
  /** « 8e », « 1er », « 1re », « 3ème », « 2nd », « ligne 3 ». */
  | "rank"
  /** « -1 200 », « - 1 200 », « −5 », « +5 ». */
  | "signed"
  /** A bound of « 12 à 15 », « de 12 à 15 », « entre 12 et 15 », « 12-15 », « 12 – 15 ». */
  | "range"
  /** A part of « 12/03 », « 12/03/2026 », « 3 décembre », « 2026-12-03 », « 14h30 ». */
  | "date"
  /** One of « 40 ou 50 », « 100/150 ». */
  | "alternative"
  /** « DN 50 », « Ø 42 », « diamètre 42 », « 42 mm », « 42×1,5 », « M10 »: a size, never a quantity. */
  | "dimension"
  /** « pas 40 », « je ne veux pas 40 ». */
  | "negated"
  /** « 5.2.1 », « n° 12 »: a reference, not a value. */
  | "reference";

export type SaidNumber = {
  kind: SaidNumberKind;
  /** Where the occurrence starts and ends in the sentence (NFC, UTF-16 units), its marker included: « DN 50 », « 42 mm ». */
  start: number;
  end: number;
  /** Its value when it is one number: « 1 200 » is 1200 and « 30,5 » is 30.5; null for « 42×1,5 » or « 5.2.1 ». */
  value: number | null;
  /** Its digits are grouped by a space, as thousands: « 1 200 ». */
  grouped: boolean;
  /** The number alone of a size marked by Ø, diamètre, mm, cm or the inch: « 42 » in « Ø 42 » or « 42 mm ». */
  size: { start: number; end: number } | null;
};

/** What decides the kind when an occurrence is several things at once: « pas 12 à 15 » is a range, « pas DN 40 » denied. */
const PRECEDENCE: readonly SaidNumberKind[] = ["date", "range", "alternative", "signed", "negated", "rank", "reference", "dimension"];

/** Digits, thousands grouped by a space (« 1 200 ») or not, then decimal or reference parts (« 30,5 », « 5.2.1 »). */
const NUMBER = /(?<![0-9])(?:[0-9]{1,3}(?:[   ][0-9]{3})+(?![0-9])|[0-9]+)(?:[.,][0-9]+)*/g;
const CROSS_GAP = /^\s*[x×*]\s*$/iu;
const TIME_GAP = /^\s*h\s*$/iu;
const RANGE_GAP = /^\s*(?:[-‐‑–—−]|à|a|au|jusqu[’']?\s*à)\s*$/iu;
const BETWEEN_GAP = /^\s*et\s*$/iu;
const BETWEEN_BEFORE = /(?:^|[^\p{L}])entre\s+$/iu;
const ALTERNATIVE_GAP = /^\s*(?:ou|\/)\s*$/iu;
const SIGN_BEFORE = /[-‐‑–—−+]\s*$/u;
const SIZE_BEFORE = /(?:[Øø⌀]|(?:^|[^\p{L}])diam(?:[èe]tre)?\.?)\s?$/iu;
const SIZE_AFTER = /^\s?(?:(?:mm|cm|pouces?)(?!\p{L})|["″]|'')/iu;
const NOMINAL_BEFORE = /(?:^|[^\p{L}])(?:dn|pn)\s?$/iu;
const GLUED_LETTERS_BEFORE = /\p{L}+$/u;
const GLUED_LETTERS_AFTER = /^\p{L}+/u;
const RANK_SUFFIX = /^(?:e|er|re|ere|eme|nd|nde|ers|res|es|eres|emes|nds|ndes|ᵉ|ᵉʳ|ʳᵉ)$/u;
const RANK_BEFORE = /(?:^|[^\p{L}])(?:lignes?|rang)\s+$/iu;
const REFERENCE_BEFORE = /(?:(?:^|[^\p{L}])n\s?°|(?:^|[^\p{L}])num(?:[ée]ro)?\.?)\s*$/iu;
const HOUR_AFTER = /^\s?h(?!\p{L})/iu;
const MONTH = "janv(?:ier)?|f[ée]v(?:rier)?|mars|avr(?:il)?|mai|juin|juil(?:let)?|ao[uû]t|sept(?:embre)?|oct(?:obre)?|nov(?:embre)?|d[ée]c(?:embre)?";
const DATES = [
  /(?<![0-9/])[0-9]{1,2}\/[0-9]{1,2}(?:\/[0-9]{2,4})?(?![0-9/])/g,
  /(?<![0-9])[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}(?![0-9])/g,
  new RegExp(`(?<![0-9])[0-9]{1,2}(?:er|ᵉʳ)?\\s+(?:${MONTH})(?!\\p{L})(?:\\.?\\s+[0-9]{4}(?![0-9]))?`, "giu"),
  new RegExp(`(?<!\\p{L})(?:${MONTH})\\.?\\s+[0-9]{4}(?![0-9])`, "giu"),
];
/** Where a clause ends: a negation said before it does not reach the numbers after it. */
const CLAUSE_BREAK = /[,;:.!?()\n]|(?<!\p{L})mais(?!\p{L})/giu;
// « n’ » denies, the n of « n° » does not.
const NEGATION = /(?<!\p{L})(?:pas|non|aucune?|jamais|ni|sans|ne|n)(?![\p{L}°])/u;

const plainLetters = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Whether words deny what follows them: « pas », « ne », « n’ », « aucun », « jamais », « ni », « sans », « non ». */
export function saysNegation(words: string) {
  return NEGATION.test(plainLetters(words));
}

type Draft = { start: number; end: number; digits: string; joined: boolean; kinds: Set<SaidNumberKind>; size: SaidNumber["size"] };

/** Every number of `sentence`, in order, with what it is. */
export function saidNumbers(sentence: string): SaidNumber[] {
  const text = sentence.normalize("NFC");
  const found: Draft[] = [];
  for (const match of text.matchAll(NUMBER)) {
    const start = match.index;
    const end = start + match[0].length;
    const previous = found.at(-1);
    const gap = previous ? text.slice(previous.end, start) : "";
    // « 42×1,5 » is one size, and « 14h30 » one time: neither of their numbers is said alone.
    if (previous && (CROSS_GAP.test(gap) || (TIME_GAP.test(gap) && match[0].length === 2))) {
      previous.kinds.add(CROSS_GAP.test(gap) ? "dimension" : "date");
      previous.end = end;
      previous.joined = true;
      continue;
    }
    found.push({ start, end, digits: match[0], joined: false, kinds: new Set(), size: null });
  }
  const dates = DATES.flatMap((pattern) => [...text.matchAll(pattern)].map(({ index, 0: date }) => [index, index + date.length]));
  found.forEach((number, index) => {
    const before = text.slice(0, number.start);
    const after = text.slice(number.end);
    const glued = GLUED_LETTERS_AFTER.exec(after)?.[0];
    if (dates.some(([start, end]) => start < number.end && number.start < end)) number.kinds.add("date");
    if (glued && RANK_SUFFIX.test(plainLetters(glued))) number.kinds.add("rank");
    if (RANK_BEFORE.test(before)) number.kinds.add("rank");
    if (HOUR_AFTER.test(after)) number.kinds.add("date");
    if (REFERENCE_BEFORE.test(before) || (!number.joined && (number.digits.match(/[.,]/g)?.length ?? 0) > 1)) number.kinds.add("reference");
    const sizeBefore = SIZE_BEFORE.exec(before);
    const sizeAfter = SIZE_AFTER.exec(after);
    const marker = sizeBefore ?? NOMINAL_BEFORE.exec(before) ?? GLUED_LETTERS_BEFORE.exec(before);
    if (sizeBefore || sizeAfter) number.size = { start: number.start, end: number.end };
    if (marker) number.start -= marker[0].replace(/^[^\p{L}Øø⌀]+/u, "").length;
    if (sizeAfter) number.end += sizeAfter[0].length;
    if (marker || sizeAfter) number.kinds.add("dimension");
    // A sign stands before the number with nothing else in between, unless it joins two numbers as a range.
    const sinceLast = text.slice(found[index - 1]?.end ?? 0, number.start);
    if (SIGN_BEFORE.test(sinceLast) && !(index > 0 && RANGE_GAP.test(sinceLast))) number.kinds.add("signed");
    const clause = Math.max(0, ...[...sinceLast.matchAll(CLAUSE_BREAK)].map(({ index: at, 0: mark }) => at + mark.length));
    if (saysNegation(sinceLast.slice(clause))) number.kinds.add("negated");
  });
  found.slice(1).forEach((number, index) => {
    const previous = found[index];
    const gap = text.slice(previous.end, number.start);
    const pair = RANGE_GAP.test(gap) || (BETWEEN_GAP.test(gap) && BETWEEN_BEFORE.test(text.slice(0, previous.start))) ? "range"
      : ALTERNATIVE_GAP.test(gap) ? "alternative" : null;
    if (pair) [previous, number].forEach(({ kinds }) => kinds.add(pair));
  });
  return found.map(({ start, end, digits, joined, kinds, size }) => {
    const parts = digits.replace(/[   ]/g, "").split(/[.,]/);
    return {
      kind: PRECEDENCE.find((kind) => kinds.has(kind)) ?? "plain",
      start, end, size,
      value: joined || parts.length > 2 ? null : Number(parts.join(".")),
      grouped: /[   ]/.test(digits),
    };
  });
}
