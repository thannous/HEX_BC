/**
 * TI-744: what the server may believe in a material request the model read from a dictation (or a written
 * question). The model structures the lines; it does not vouch for a figure. A quantity or a size is sure only
 * when it is found as such, in digits, in the words the member said; otherwise the member checks it on screen.
 */

const DIGIT = /\p{Nd}/u;

const LETTER = /\p{L}/u;

/**
 * Lower case, the multiplication sign written as an x, and spaces dropped between a letter and a digit: « DN 50 » is
 * « dn50 » and « 42 x 1,5 » is « 42x1,5 ». A space stays, as one, where it separates two words, and before a digit
 * that follows a digit or a comma: « 12 6 » never becomes « 126 », nor « 50, 30 » the decimal « 50,30 ».
 */
function normalize(text: string) {
  return text.normalize("NFC").toLowerCase().replaceAll("×", "x")
    .replace(/\s+/gu, (space, offset: number, whole: string) => {
      const before = whole[offset - 1] ?? "";
      const after = whole[offset + space.length] ?? "";
      return (/[\p{Nd},.]/u.test(before) && DIGIT.test(after)) || (LETTER.test(before) && LETTER.test(after)) ? " " : "";
    });
}

/** A digit, or a decimal separator that continues a number (« 1,5 »): what may not touch a figure found. */
function continuesNumber(text: string, at: number, step: -1 | 1) {
  const next = text[at] ?? "";
  return DIGIT.test(next) || ((next === "," || next === ".") && DIGIT.test(text[at + step] ?? ""));
}

/**
 * Whether `value` appears in `request`, case and spaces aside, without a neighbouring digit or letter making it up:
 * « 2 » is not in « 12 », « 42 » or « 1,25 », « Cu » not in « cuivre ». A number written in words is not found: its
 * line stays to check.
 */
export function foundInRequest(value: string, request: string) {
  const wanted = normalize(value);
  if (!wanted) return false;
  const text = normalize(request);
  const first = wanted[0];
  const last = wanted[wanted.length - 1];
  for (let at = text.indexOf(wanted); at !== -1; at = text.indexOf(wanted, at + 1)) {
    const end = at + wanted.length;
    if (DIGIT.test(first) && continuesNumber(text, at - 1, -1)) continue;
    if (DIGIT.test(last) && continuesNumber(text, end, 1)) continue;
    // Letters are found as whole words: « m » is not in « mètres », nor « s c » in « coudes cuivre ».
    if (LETTER.test(first) && LETTER.test(text[at - 1] ?? "")) continue;
    if (LETTER.test(last) && LETTER.test(text[end] ?? "")) continue;
    return true;
  }
  return false;
}

/** The ways a quantity is written in digits: « 30 », « 30,5 » or « 30.5 ». */
function quantityWritings(quantity: number) {
  const plain = String(quantity);
  return plain.includes(".") ? [plain.replace(".", ","), plain] : [plain];
}

export type DictatedLineCheck = {
  quantity: "found" | "not_found" | "missing";
  dimension: "found" | "not_found" | "none";
};

/** The check of one proposed line against the words of the request. */
export function checkDictatedLine(line: { quantity: number | null; dimension: string | null }, request: string): DictatedLineCheck {
  return {
    quantity: line.quantity === null ? "missing"
      : quantityWritings(line.quantity).some((writing) => foundInRequest(writing, request)) ? "found" : "not_found",
    dimension: line.dimension === null ? "none" : foundInRequest(line.dimension, request) ? "found" : "not_found",
  };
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
