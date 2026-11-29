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

/** The format a reference is rendered with, and whether it is the file's own (SheetJS's shown text is then its text). */
type ReferenceFormat = { pattern: string; own: boolean };
const referenceFormats = new Map<string, ReferenceFormat>();
/** A workbook has a few dozen formats; the bound only keeps a long-lived server from growing the cache forever. */
const REFERENCE_FORMATS_KEPT = 512;

function referenceFormat(format: string | undefined): ReferenceFormat {
  if (format === undefined) return { pattern: "General", own: true };
  let known = referenceFormats.get(format);
  if (!known) {
    const pattern = numberFormatWithout(format, { decoration: true });
    known = { pattern: pattern.trim() ? pattern : "General", own: pattern === format };
    if (referenceFormats.size >= REFERENCE_FORMATS_KEPT) referenceFormats.clear();
    referenceFormats.set(format, known);
  }
  return known;
}

/** The separators a format groups digits with: comma, space, no-break space, narrow no-break space. */
const GROUPING = /[,\s  ]/gu;

/**
 * The text of a numeric reference cell, as all the Excel readers read it. The number is shown under its own format,
 * every section and condition kept so that the one Excel would use is used, without what never shows a character
 * of it (locale and colour tags, padding, fillers). Then:
 * - shown as the number itself once its grouping separators are out (« 3,250,614,312,345 », « 8 199 », « 8199.00 »,
 *   or « 3.25061E+12 », whose digits are lost): its digits;
 * - shown as fewer digits than it has (a scaling comma, « 0, »): its digits, never a truncated code;
 * - anything else, as shown: the zeros of a padded format (« 001234 »), phone groups (« 06 12 34 56 78 »), hyphens
 *   (« 00123-4567 »), the text a format adds (« 40 mm », « €1005 »).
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
  // What the file shows is the number itself once its separators are out: nothing to render (most cells).
  if (file && showsDigits(file, value, digits)) return digits;
  const { pattern, own } = referenceFormat(format);
  let text = own ? file : "";
  if (!text) {
    try {
      text = String(render(pattern)).trim();
    } catch {
      text = "";
    }
  }
  if (!text) text = file || digits;
  return showsDigits(text, value, digits) ? digits : text;
}

/** Whether a shown text stands for the number's digits: they are all it shows, or it shows too few of them. */
function showsDigits(text: string, value: number, digits: string): boolean {
  if (text === digits || SCIENTIFIC_NUMBER.test(text)) return true;
  const ungrouped = text.replace(GROUPING, "");
  if (ungrouped === digits) return true;
  if (!Number.isSafeInteger(value) || value < 0) return false;
  // Fixed decimals of a whole number (« 8,199.00 ») show no digit of a code.
  if (ungrouped.startsWith(digits) && /^\.0+$/u.test(ungrouped.slice(digits.length))) return true;
  // A scaling comma shows fewer digits than the number has: the code would be truncated.
  return /^\d+$/u.test(ungrouped) && ungrouped.length < digits.length;
}
