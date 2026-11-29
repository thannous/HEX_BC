/**
 * What a spreadsheet number reads as where the reader takes it for text, shared by the Excel readers (the catalogue
 * import, material requests, the supplier base). Pure: SheetJS is passed in as a `render` function, so that the
 * browser reader keeps loading it only when a file is chosen.
 */

/** What Excel shows for a long number in General format or a scientific one (« 3.25061E+12 »): digits are lost. */
const SCIENTIFIC = /^[-+]?\d+(?:[.,]\d+)?e[-+]?\d+$/iu;

/** A locale tag (« [$-40C] », « [$-fr-FR] »), which SheetJS shows as « $ ». A currency tag (« [$€-40C] ») is text. */
const LOCALE_TAG = /^\[\$-[^\]]*\]$/u;

/**
 * A number format without what is no text of the number: the locale tags Excel writes for a French format
 * (« [$-40C] », which SheetJS shows as « $ ») and, when `grouping` is dropped too, the commas that group thousands
 * (« 1,200 mm » would be read 1,2 mm). Quoted or escaped text, a scaling comma (« 0, ») and a currency tag
 * (« [$€-40C] ») are left as they are.
 */
export function numberFormatWithout(format: string, grouping: boolean): string {
  let kept = "";
  for (let at = 0; at < format.length; at += 1) {
    const character = format[at];
    if (character === "\"" || character === "[") {
      const closing = format.indexOf(character === "[" ? "]" : "\"", at + 1);
      const end = closing < 0 ? format.length - 1 : closing;
      const section = format.slice(at, end + 1);
      if (character === "\"" || !LOCALE_TAG.test(section)) kept += section;
      at = end;
    } else if (character === "\\" || character === "_" || character === "*") {
      // The next character is text (« \, »), a space of its width (« _) ») or a filler (« * »).
      kept += format.slice(at, at + 2);
      at += 1;
    } else if (!(grouping && character === "," && /[#0?]/.test(format[at - 1] ?? "") && /[#0?]/.test(format[at + 1] ?? ""))) {
      kept += character;
    }
  }
  return kept;
}

/**
 * The format a positive number is shown with, without what never shows a digit: its first section only (an
 * accounting format's others are for negatives, zero and text), without locale tags, padding (« _- », « _€ »),
 * fillers (« * ») and empty quoted text, and without the spaces left at its ends. « General » when nothing is left.
 */
export function numericReferenceFormat(format: string | undefined): string {
  const source = format ?? "";
  let kept = "";
  for (let at = 0; at < source.length; at += 1) {
    const character = source[at];
    if (character === ";") break;
    if (character === "\"" || character === "[") {
      const closing = source.indexOf(character === "[" ? "]" : "\"", at + 1);
      const end = closing < 0 ? source.length - 1 : closing;
      const section = source.slice(at, end + 1);
      if (section !== "\"\"" && !LOCALE_TAG.test(section)) kept += section;
      at = end;
    } else if (character === "_" || character === "*") {
      at += 1;
    } else if (character === "\\") {
      kept += source.slice(at, at + 2);
      at += 1;
    } else {
      kept += character;
    }
  }
  return kept.replace(/^(?:\s|\\\s)+|(?:\s|\\\s)+$/gu, "") || "General";
}

/** Digit placeholders, grouped by commas or spaces, with optional decimals: a way to show a number, no text of it. */
const PLAIN = /^[#0]+(?:(?:,|\s|\\\s)[#0]+)*(?:\.[#0]+)?$/u;

/**
 * The text of a numeric reference cell, as all the Excel readers read it. Excel's shown text loses digits in General
 * or scientific format (« 3.25061E+12 ») and adds separators with a thousands or an accounting format (« 8 199 »,
 * « 3,250,614,312,345 »), and SheetJS shows a locale tag as « $ ». Once the format is reduced to what shows digits
 * (`numericReferenceFormat`): a safe integer under General or a plain number format reads as its digits; a
 * zero-padded format (« 000000 ») keeps the zeros it shows; any other format keeps what it shows (« 40 mm »,
 * « €1005 »), and the digits when that is scientific. `render` shows the number under a format (SheetJS's
 * `SSF.format`); `shown`, what the file shows, is read if `render` fails.
 */
export function workbookNumericReferenceText(
  value: number,
  format: string | undefined,
  render: (format: string) => string,
  shown?: string,
): string {
  const pattern = numericReferenceFormat(format);
  const general = /^general$/iu.test(pattern);
  const integerPart = pattern.split(".")[0]?.replace(/,|\s|\\/gu, "") ?? "";
  const padded = /^0{2,}$/u.test(integerPart);
  if (!padded && (general || PLAIN.test(pattern)) && Number.isSafeInteger(value)) return String(value);
  let text: string;
  try {
    text = String(render(pattern)).trim();
  } catch {
    text = (shown ?? String(value)).trim();
  }
  return SCIENTIFIC.test(text) ? String(value) : text;
}
