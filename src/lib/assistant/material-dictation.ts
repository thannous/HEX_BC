/**
 * TI-744: what the server may believe in a material request the model read from a dictation (or a written question).
 * The model structures the lines; it does not vouch for a figure. A quantity or a size is sure only when it is found,
 * in digits, in the words the member said (`saidNumbers`), and one number said vouches for one value at most, across
 * all the lines of one answer: « 3 coudes et des vannes » read as three of each leaves both to check. Otherwise the
 * member checks it on screen.
 */

import { prepareSentence, saidNumbers, type SaidNumber } from "./said-numbers";

const DIGIT = /\p{Nd}/u;

const LETTER = /\p{L}/u;

/**
 * Lower case, and spaces dropped except between two words: « laiton - chromé » is « laiton-chromé ».
 */
function words(text: string) {
  return prepareSentence(text).toLowerCase().replace(/\s+/gu, (space, offset: number, whole: string) =>
    LETTER.test(whole[offset - 1] ?? "") && LETTER.test(whole[offset + space.length] ?? "") ? " " : "");
}

/**
 * Whether a size written without digits (« inox ») is in `request`, case and spaces aside, as whole words: « Cu » is
 * not in « cuivre », nor « s c » in « coudes cuivre ».
 */
function wordsFound(value: string, request: string) {
  const wanted = words(value);
  if (!wanted) return false;
  const text = words(request);
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + 1)) {
    const end = at + wanted.length;
    if (LETTER.test(wanted[0]) && LETTER.test(text[at - 1] ?? "")) continue;
    if (LETTER.test(wanted[wanted.length - 1]) && LETTER.test(text[end] ?? "")) continue;
    return true;
  }
  return false;
}

/**
 * Where a size with digits is written in the request, case aside, the multiplication sign as an x, and spaces free only
 * where letters meet digits or around the cross: « DN 50 » is « dn50 » and « 42 x 1,5 » is « 42x1,5 », but « 12 6 »
 * is never « 126 ».
 */
function sizeWritings(value: string, request: string) {
  const chars = [...prepareSentence(value).toLowerCase().replace(/\s+/gu, "").replaceAll("×", "x")];
  const source = chars.map((char, index) => {
    const previous = chars[index - 1];
    const space = previous !== undefined && (LETTER.test(previous) !== LETTER.test(char) || previous === "x" || char === "x");
    return (space ? "\\s*" : "") + (char === "x" ? "[x×]" : char.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
  }).join("");
  const pattern = new RegExp(`${LETTER.test(chars[0]) ? "(?<!\\p{L})" : ""}${source}${LETTER.test(chars.at(-1)!) ? "(?!\\p{L})" : ""}`, "iuy");
  const spans: Array<[number, number]> = [];
  for (let at = 0; at < request.length; at += 1) {
    pattern.lastIndex = at;
    const match = pattern.exec(request);
    if (match) spans.push([at, at + match[0].length]);
  }
  return spans;
}

/** A number that may vouch for a value: neither a rank, a range, a date, an alternative, signed, denied nor thousands. */
const usable = ({ kind, grouped }: SaidNumber) => !grouped && (kind === "plain" || kind === "dimension");

/** The numbers said that may be `quantity`: plain ones of that value. A size (« DN 50 ») is never a quantity. */
function quantityCandidates(quantity: number, said: readonly SaidNumber[]) {
  return said.flatMap((number, index) => usable(number) && number.kind === "plain" && number.value === quantity ? [index] : []);
}

/**
 * The numbers said that may be `size`: an occurrence the size is written over, whole, with no digit of another number
 * (« 42 » is not in « 42×1,5 », nor « DN50 PN16 » over two sizes said), or the number alone of a marked size (« 42 » in
 * « Ø 42 » or « 42 mm », « 50 » in « DN 50 »).
 */
function sizeCandidates(size: string, request: string, said: readonly SaidNumber[]) {
  const spans = sizeWritings(size, request);
  return said.flatMap((number, index) => usable(number) && spans.some(([start, end]) => {
    const whole = start <= number.start && end >= number.end;
    const alone = number.size !== null && start === number.size.start && end === number.size.end;
    const digitsOutside = [...request.slice(start, end)].some((char, offset) =>
      DIGIT.test(char) && (start + offset < number.start || start + offset >= number.end));
    return (whole || alone) && !digitsOutside;
  }) ? [index] : []);
}

/**
 * Which values the numbers said vouch for, one number for one value at most. Values that compete for the same numbers
 * are sure together when there are numbers enough for all of them, and none of them otherwise: no guess at which one
 * the member meant. The answer does not depend on the order of the lines.
 */
function vouched(candidates: ReadonlyArray<readonly number[]>) {
  const group = candidates.map((_, index) => index);
  const root = (index: number): number => (group[index] === index ? index : (group[index] = root(group[index])));
  const firstClaim = new Map<number, number>();
  candidates.forEach((numbers, claim) => numbers.forEach((number) => {
    const other = firstClaim.get(number);
    if (other === undefined) firstClaim.set(number, claim);
    else group[root(claim)] = root(other);
  }));
  const holder = new Map<number, number>();
  const take = (claim: number, seen: Set<number>): boolean => candidates[claim].some((number) => {
    if (seen.has(number)) return false;
    seen.add(number);
    const current = holder.get(number);
    if (current !== undefined && !take(current, seen)) return false;
    holder.set(number, claim);
    return true;
  });
  const unmet = new Set(candidates.flatMap((_, claim) => (take(claim, new Set()) ? [] : [root(claim)])));
  return candidates.map((_, claim) => !unmet.has(root(claim)));
}

export type DictatedValues = { quantity: number | null; dimension: string | null };

export type DictatedLineCheck = {
  quantity: "found" | "not_found" | "missing";
  dimension: "found" | "not_found" | "none";
};

/**
 * The check of all the values of one answer against the words of the request: the lines of a dictated draft, or the
 * lines a correction adds and the values it changes. An empty request (WebMCP) leaves every value to check.
 */
export function checkDictatedLines(lines: readonly DictatedValues[], request: string): DictatedLineCheck[] {
  const text = prepareSentence(request);
  const said = saidNumbers(text);
  const claims = lines.flatMap(({ quantity, dimension }, line) => [
    ...(quantity === null ? [] : [{ line, field: "quantity" as const, numbers: quantityCandidates(quantity, said) }]),
    ...(dimension === null || !DIGIT.test(dimension) ? [] : [{ line, field: "dimension" as const, numbers: sizeCandidates(dimension, text, said) }]),
  ]);
  const sure = vouched(claims.map(({ numbers }) => numbers));
  const isSure = (line: number, field: "quantity" | "dimension") =>
    claims.some((claim, index) => claim.line === line && claim.field === field && sure[index]);
  return lines.map(({ quantity, dimension }, line) => ({
    quantity: quantity === null ? "missing" : isSure(line, "quantity") ? "found" : "not_found",
    dimension: dimension === null ? "none"
      : (DIGIT.test(dimension) ? isSure(line, "dimension") : wordsFound(dimension, text)) ? "found" : "not_found",
  }));
}

/** A technician's name compared without case, accents or spaces, as the name said. */
function technicianKey(name: string) {
  return name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/gu, "");
}

/**
 * The technician a dictated request prefills, among the company's technicians the member reads. With a name said:
 * the only active technician of that name, or nobody. With no name said: the only active technician whose current
 * affaire is this one, or nobody. A name said is never kept as a new technician.
 */
export function matchDictatedTechnician(
  spoken: string | undefined,
  technicians: ReadonlyArray<{ id: string; name: string; is_active: boolean; current_project_id: string | null }>,
  projectId: string,
): string | null {
  const active = technicians.filter(({ is_active }) => is_active);
  const key = technicianKey(spoken ?? "");
  const matches = key
    ? active.filter(({ name }) => technicianKey(name) === key)
    : active.filter(({ current_project_id }) => current_project_id === projectId);
  return matches.length === 1 ? matches[0].id : null;
}
