/**
 * What a spreadsheet number reads as where the reader takes it for text, shared by the Excel readers (the catalogue
 * import, material requests, the supplier base). Pure: SheetJS is passed in as a `render` function, so that the
 * browser reader keeps loading it only when a file is chosen.
 */

/** What Excel shows for a long number in General format or a scientific one (« 3.25061E+12 »): digits are lost. */
export const SCIENTIFIC_NUMBER = /^[-+]?\d+(?:[.,]\d+)?e[-+]?\d+$/iu;

/** A locale tag (« [$-40C] », « [$-fr-FR] »), which SheetJS shows as « $ ». A currency tag (« [$€-40C] ») is text. */
const LOCALE_TAG = /^\[\$-[^\]]*\]$/u;
/** A colour tag (« [Red] », « [Color10] »): it colours the text, it never adds to it. */
const COLOUR_TAG = /^\[(?:black|blue|cyan|green|magenta|red|white|yellow|colou?r\s*\d+)\]$/iu;

type FormatParts = {
  /** Drop the commas that group thousands between two digit placeholders (« #,##0 » becomes « ###0 »). */
  grouping?: boolean;
  /** Drop what only decorates the number: colour tags, padding (« _) », « _€ ») and fillers (« * »). */
  decoration?: boolean;
};

/**
 * A number format without what is no text of the number: always the locale tags Excel writes for a French format
 * (« [$-40C] », which SheetJS shows as « $ »); with `grouping`, the commas that group thousands (« 1,200 mm » would be
 * read 1,2 mm); with `decoration`, colour tags, padding and fillers. Sections, conditions, quoted or escaped text, a
 * scaling comma (« 0, ») and a currency tag (« [$€-40C] ») are left as they are.
 */
export function numberFormatWithout(format: string, parts: FormatParts = {}): string {
  let kept = "";
  for (let at = 0; at < format.length; at += 1) {
    const character = format[at];
    if (character === "\"" || character === "[") {
      const closing = format.indexOf(character === "[" ? "]" : "\"", at + 1);
      const end = closing < 0 ? format.length - 1 : closing;
      const section = format.slice(at, end + 1);
      if (character === "\"" || !(LOCALE_TAG.test(section) || (parts.decoration && COLOUR_TAG.test(section)))) kept += section;
      at = end;
    } else if (character === "\\" || character === "_" || character === "*") {
      // The next character is text (« \, »), a space of its width (« _) ») or a filler (« * »).
      if (character === "\\" || !parts.decoration) kept += format.slice(at, at + 2);
      at += 1;
    } else if (!(parts.grouping && character === "," && /[#0?]/.test(format[at - 1] ?? "") && /[#0?]/.test(format[at + 1] ?? ""))) {
      kept += character;
    }
  }
  return kept;
}

/**
 * What the number part of a format licenses the reader to undo in its shown text, read outside quoted and escaped
 * text (a « . », « , » or space written as text licenses nothing):
 * - `grouping`: the separators it groups thousands with: a comma between digit placeholders (« #,##0 »), or spaces it
 *   places every three digits from the right (« # ##0 », « 0 000 »). Other spaces between digits
 *   (« 00 00 00 00 00 », « 0000 0000 ») are groups the code is written with;
 * - `decimals`: a decimal point followed by a digit placeholder (« 0.00 », « 0.### »);
 * - `scales`: a comma follows the last digit placeholder of a number (« 0, », « #,##0, »), so the number is shown
 *   divided by a thousand;
 * - `exponent`: « General » or an exponent (« 0.00E+00 »), which may show the number in scientific notation.
 */
type Layout = { grouping: RegExp | null; decimals: boolean; scales: boolean; exponent: boolean };
/** The format a reference is rendered with, whether it is the file's own (SheetJS's shown text is then its text). */
type ReferenceFormat = Layout & { pattern: string; own: boolean };
const referenceFormats = new Map<string, ReferenceFormat>();
/** A workbook has a few dozen formats; the bound only keeps a long-lived server from growing the cache forever. */
const REFERENCE_FORMATS_KEPT = 512;

const COMMA_GROUPING = /,/gu;
/** Comma, space, no-break space, narrow no-break space. */
const COMMA_AND_SPACE_GROUPING = /[,\s\u00a0\u202f]/gu;
const PLACEHOLDER = /[0#?]/u;
const SPACE = /[ \u00a0\u202f]/u;

const NO_SHORTCUT: Layout = { grouping: null, decimals: false, scales: false, exponent: false };
const GENERAL: Layout = { grouping: null, decimals: false, scales: false, exponent: true };

/** The sections of a format (« ; » outside quoted text and brackets). */
function formatSections(pattern: string): string[] {
  const sections: string[] = [];
  let begin = 0;
  for (let at = 0; at < pattern.length; at += 1) {
    const character = pattern[at];
    if (character === "\\") at += 1;
    else if (character === "\"" || character === "[") {
      const closing = pattern.indexOf(character === "[" ? "]" : "\"", at + 1);
      at = closing < 0 ? pattern.length : closing;
    } else if (character === ";") {
      sections.push(pattern.slice(begin, at));
      begin = at + 1;
    }
  }
  sections.push(pattern.slice(begin));
  return sections;
}

/**
 * What the number part of a format licenses (`Layout`). Each section that shows a number (digit placeholders, a date
 * or time, « General ») is read on its own; a section of text alone (« "-" », « @ ») shows none, and without conditions
 * the third section shows only zero, which has neither (« "-"?? » in an accounting format). When the other sections
 * disagree, the one Excel uses for a value is not known here: nothing is licensed, so the shown text is kept. A format
 * with no section that shows a number (« @ », text alone) shows a number as « General » does, scientific notation
 * included: it licenses what « General » does.
 */
function digitLayout(pattern: string): Layout {
  const sections = formatSections(pattern);
  const conditional = sections.some((section) => /^\s*(?:\[[^\]]*\])*\[[<>=]/u.test(section));
  const layouts = sections
    .filter((_, index) => conditional || index !== 2)
    .map(sectionLayout)
    .filter((layout): layout is Layout => layout !== null);
  const [first] = layouts;
  if (!first) return GENERAL;
  const agree = layouts.every((layout) => layout.grouping === first.grouping && layout.decimals === first.decimals
    && layout.scales === first.scales && layout.exponent === first.exponent);
  return agree ? first : NO_SHORTCUT;
}

/** The layout of one section; null when it shows no number. */
function sectionLayout(section: string): Layout | null {
  let comma = false;
  let scales = false;
  let point = false;
  let exponent = false;
  let spaces = false;
  let otherGroups = false;
  let shows = false;
  // The integer digits of the section: placeholders, possibly split by commas and spaces. `groups` are the lengths
  // between spaces, commas not counted.
  let groups: number[] = [];
  let decimals = false;
  const close = () => {
    if (groups.length > 1) {
      spaces = true;
      if (groups.slice(1).some((length) => length !== 3)) otherGroups = true;
    }
    groups = [];
  };
  for (let at = 0; at < section.length; at += 1) {
    const character = section[at];
    const next = section[at + 1] ?? "";
    if (character === "\"" || character === "[") {
      close();
      const closing = section.indexOf(character === "[" ? "]" : "\"", at + 1);
      // An elapsed time (« [h] ») shows the number.
      if (character === "[" && /^\[[hms]+\]$/iu.test(section.slice(at, closing + 1))) shows = true;
      at = closing < 0 ? section.length : closing;
      decimals = false;
    } else if (PLACEHOLDER.test(character)) {
      shows = true;
      if (decimals) continue;
      if (groups.length === 0) groups.push(0);
      groups[groups.length - 1] += 1;
    } else if (groups.length > 0 && !decimals && character === "," && PLACEHOLDER.test(next)) {
      comma = true;
    } else if (groups.length > 0 && !decimals && (SPACE.test(character) || (character === "\\" && SPACE.test(next)))) {
      const after = character === "\\" ? section[at + 2] ?? "" : next;
      if (character === "\\") at += 1;
      if (PLACEHOLDER.test(after)) groups.push(0);
      else close();
    } else if (character === "," && /[0#?,]/u.test(section[at - 1] ?? "") && !PLACEHOLDER.test(next)) {
      // A comma after the last digit placeholder (« 0, », « #,##0,, ») divides the number by a thousand.
      scales = true;
      close();
    } else if (character === "\\") {
      close();
      at += 1;
    } else if (/^general/iu.test(section.slice(at, at + 7))) {
      close();
      shows = true;
      exponent = true;
      at += 6;
    } else {
      close();
      if ((character === "E" || character === "e") && (next === "+" || next === "-")) exponent = true;
      // A date or time code shows the number too.
      else if (/[ymdhs]/iu.test(character)) shows = true;
      decimals = character === ".";
      if (decimals && PLACEHOLDER.test(next)) point = true;
    }
  }
  close();
  if (!shows) return null;
  const grouping = spaces && !otherGroups ? COMMA_AND_SPACE_GROUPING : comma ? COMMA_GROUPING : null;
  return { grouping, decimals: point, scales, exponent };
}

function referenceFormat(format: string | undefined): ReferenceFormat {
  if (format === undefined) return { pattern: "General", own: true, ...GENERAL };
  let known = referenceFormats.get(format);
  if (!known) {
    const pattern = numberFormatWithout(format, { decoration: true });
    known = { pattern: pattern.trim() ? pattern : "General", own: pattern === format, ...digitLayout(pattern) };
    if (referenceFormats.size >= REFERENCE_FORMATS_KEPT) referenceFormats.clear();
    referenceFormats.set(format, known);
  }
  return known;
}

/**
 * The text of a numeric reference cell, as all the Excel readers read it. The number is shown under its own format,
 * every section and condition kept so that the one Excel would use is used, without what never shows a character
 * of it (locale and colour tags, padding, fillers). Then:
 * - shown as the number itself once the format's thousands separators are out (« 3,250,614,312,345 », « 8 199 »),
 *   with decimals that show no digit (« 8199.00 », « 1234. »), or in scientific notation, whose digits are lost
 *   (« 3.25061E+12 »): its digits;
 * - shown as a smaller whole number than it is under a format that scales (« 0, », « #,##0, »): its digits, never a
 *   truncated code. A date shown in digits only (« 2025 » under « yyyy ») is not a scaled number and is kept;
 * - anything else, as shown: the zeros of a padded format (« 001234 »), groups the format writes the code with
 *   (« 12 34 56 78 90 », « 06 12 34 56 78 »), hyphens (« 00123-4567 »), the text a format adds (« 40 mm »,
 *   « €1005 »).
 * `render` shows the number under a format (SheetJS's `SSF.format`); `shown`, what the file shows (SheetJS's `w`),
 * is read as is when the format had nothing to drop, and when `render` fails or gives nothing.
 */
export function workbookNumericReferenceText(
  value: number,
  format: string | undefined,
  render: (format: string) => string,
  shown?: string,
): string {
  const digits = String(value);
  const file = shown?.trim() ?? "";
  const shape = referenceFormat(format);
  const { pattern, own } = shape;
  // What the file shows is the number itself once its separators are out: nothing to render (most cells).
  if (file && showsDigits(file, value, digits, shape)) return digits;
  let text = own ? file : "";
  if (!text) {
    try {
      text = String(render(pattern)).trim();
    } catch {
      text = "";
    }
  }
  if (!text) text = file || digits;
  return showsDigits(text, value, digits, shape) ? digits : text;
}

/**
 * Whether a shown text stands for the number's digits: they are all it shows, or it shows them in a way its format
 * licenses (`Layout`): grouped, with decimals that show no digit, in scientific notation, or truncated by scaling.
 */
function showsDigits(text: string, value: number, digits: string, { grouping, decimals, scales, exponent }: ReferenceFormat): boolean {
  if (text === digits || (exponent && SCIENTIFIC_NUMBER.test(text))) return true;
  const ungrouped = grouping ? text.replace(grouping, "") : text;
  if (ungrouped === digits) return true;
  if (!Number.isSafeInteger(value)) return false;
  // Decimals of a whole number (« 8,199.00 », « 1234. » under « 0.### ») show no digit of a code.
  if (decimals && ungrouped.startsWith(digits) && /^\.0*$/u.test(ungrouped.slice(digits.length))) return true;
  // A scaling comma shows a smaller number than the cell holds (« 1 » for 1234, « 0 » for -5): the code would be
  // truncated. Zero padding shows the same number (« 001234 ») and is kept.
  return scales && /^-?\d+$/u.test(ungrouped) && Math.abs(Number(ungrouped)) < Math.abs(value);
}
