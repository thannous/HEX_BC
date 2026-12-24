/**
 * The one reading of a delimited text file (CSV, semicolons, tabs) the member picks: its characters, its separators and
 * its cells. A French Excel saves it in Windows-1252; other software often writes 1/2" without doubling the quote. Each
 * reader keeps what is its own: which separators it accepts, its bounds, its columns.
 */

export type TextFileEncoding = "utf-8" | "windows-1252" | "utf-16le" | "utf-16be";

/** The text of a file, its byte order mark dropped: UTF-16 by its mark, UTF-8, else Windows-1252. */
export function decodeTextFile(bytes: ArrayBuffer | Uint8Array): { text: string; encoding: TextFileEncoding } {
  const [first, second] = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  const read = (encoding: TextFileEncoding, fatal = false) => ({ text: new TextDecoder(encoding, { fatal }).decode(bytes), encoding });
  if (first === 0xff && second === 0xfe) return read("utf-16le");
  if (first === 0xfe && second === 0xff) return read("utf-16be");
  try {
    return read("utf-8", true);
  } catch {
    return read("windows-1252");
  }
}

/** A quote that opens a cell and is not closed where a cell ends: what follows cannot be split into rows safely. */
export class OpenQuoteError extends Error {
  constructor(readonly row: number) {
    super(`Le fichier CSV contient un guillemet non refermé (à partir de la ligne ${row}) : corrigez-le puis réessayez.`);
    this.name = "OpenQuoteError";
  }
}

/** Why a row of `rowsPastHeadings` is not taken: it holds for a value there and for a separator too many. */
export const ROW_PAST_HEADINGS = "La ligne continue après la dernière colonne titrée : donnez un titre à la colonne en plus, ou vérifiez les guillemets et les séparateurs de la ligne";

/** What a CSV's reader tells of the rows past the headings, by line of the file. */
export type PastHeadings = {
  /** `rowsPastHeadings`. */
  lines: number[];
  /** `shiftedRows`. */
  shiftedLines: number[];
  /** The first column after the last titled one, from 1. */
  firstColumn: number;
};

/** The columns of a table up to its last titled one. */
export function titledColumns(headings: readonly string[] = []): number {
  return headings.findLastIndex((heading) => heading.trim()) + 1;
}

const holdsQuote = (row: readonly string[]) => row.some((cell) => cell.includes("\""));
const filledFrom = (row: readonly string[], column: number) => row.some((cell, at) => at >= column && cell.trim());

/** The most cells of the headings and of the rows under them without a quote: a quoted row with more was shifted. */
function plainWidth(rows: readonly (readonly string[])[], headingIndex: number): number {
  let width = rows[headingIndex]?.length ?? 0;
  for (let index = headingIndex + 1; index < rows.length; index += 1) {
    if (rows[index]!.length > width && !holdsQuote(rows[index]!)) width = rows[index]!.length;
  }
  return width;
}

/**
 * The rows under the headings (indexes) whose values may stand under another heading, a price or a quantity among them:
 * a cell of the file held the separator (`"Tube 1/2", cuivre"`, `12,50` between commas). Such a row fills a cell past the
 * last heading, or holds a quote and more cells than the rows without one: only separators past the table shift nothing.
 * Not seen: a shift that stays within the headings, or within the widest row without a quote (`R1,Tube,12,50,` under
 * Référence, Désignation, Prix, Unité: the unit was empty, the price reads 12).
 */
export function rowsPastHeadings(rows: readonly (readonly string[])[], headingIndex: number): Set<number> {
  const titled = titledColumns(rows[headingIndex]);
  const width = plainWidth(rows, headingIndex);
  const past = new Set<number>();
  for (let index = headingIndex + 1; index < rows.length; index += 1) {
    const row = rows[index]!;
    if (row.length > titled && (filledFrom(row, titled) || (row.length > width && holdsQuote(row)))) past.add(index);
  }
  return past;
}

/**
 * Those of `rowsPastHeadings` a column without a heading does not explain. When more than half of the rows that reach the
 * last titled column go on after it, the table has such a column (a total, a merged « Prix »): only the quoted rows longer
 * than the others are left. Titles and rows not priced reach no price: they do not count.
 */
export function shiftedRows(rows: readonly (readonly string[])[], headingIndex: number): Set<number> {
  const past = rowsPastHeadings(rows, headingIndex);
  const titled = titledColumns(rows[headingIndex]);
  const reaching = rows.filter((row, index) => index > headingIndex && filledFrom(row, titled - 1)).length;
  const filled = [...past].filter((index) => filledFrom(rows[index]!, titled)).length;
  if (filled * 2 <= reaching) return past;
  const width = plainWidth(rows, headingIndex);
  return new Set([...past].filter((index) => rows[index]!.length > width && holdsQuote(rows[index]!)));
}

const QUOTE = 34;
const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;
const isLineBreak = (code: number) => code === LINE_FEED || code === CARRIAGE_RETURN;
/** Space, tab, no-break space, narrow no-break space. */
const isBlank = (code: number) => code === 32 || code === 9 || code === 160 || code === 0x202f;

function countQuotes(text: string, from: number, to: number) {
  let count = 0;
  for (let index = from; index < to; index += 1) if (text.charCodeAt(index) === QUOTE) count += 1;
  return count;
}

/**
 * How often each candidate separates two cells, in each of the first `maxRecords` records that are not blank. A quote
 * opens a cell at its start only, and a separator or a line break between quotes does not count.
 */
export function countSeparators(text: string, candidates: readonly string[], maxRecords = Infinity): number[][] {
  const records: number[][] = [];
  let counts = candidates.map(() => 0);
  let filled = false;
  let quoted = false;
  let atCellStart = true;
  const endRecord = () => {
    if (filled) records.push(counts);
    counts = candidates.map(() => 0);
    filled = false;
    atCellStart = true;
  };
  for (let index = 0; index < text.length && records.length < maxRecords; index += 1) {
    const code = text.charCodeAt(index);
    if (quoted) {
      if (code !== QUOTE) continue;
      if (text.charCodeAt(index + 1) === QUOTE) index += 1;
      else quoted = false;
    } else if (code === QUOTE && atCellStart) {
      quoted = true;
      filled = true;
      atCellStart = false;
    } else if (isLineBreak(code)) {
      endRecord();
    } else {
      const candidate = candidates.indexOf(text[index]!);
      if (candidate >= 0) counts[candidate]! += 1;
      atCellStart = candidate >= 0 || (atCellStart && isBlank(code));
      if (text[index]!.trim()) filled = true;
    }
  }
  if (records.length < maxRecords) endRecord();
  return records;
}

/**
 * The rows of a delimited text, every cell as written, and where the reading stopped (`maxRows` read, or the end). A row
 * ends at a line feed, a carriage return or both; a line break that ends the text opens no row.
 *
 * A quote opens a cell at its start only, blanks aside; anywhere else it is a character, such as an inch mark. The cell
 * then runs to its closing quote, doubled quotes, separators and line breaks included. When that quote is not where a
 * cell ends, the file does not double its quotes: up to the next separator or line break, the cell is read without the
 * quotes around it (`"Coude 1/2" laiton"`), or as written when its quotes and those left on its line pair up
 * (`"Press" coude`). Otherwise throws an `OpenQuoteError`, rather than merge rows or shift columns.
 */
export function splitDelimited(text: string, separator: string, maxRows = Infinity): { rows: string[][]; end: number } {
  const length = text.length;
  const separatorCode = separator.charCodeAt(0);
  const endsCell = (at: number) => {
    const code = text.charCodeAt(at);
    return at >= length || code === separatorCode || isLineBreak(code);
  };
  const afterBlanks = (at: number) => {
    let next = at;
    for (let code = text.charCodeAt(next); isBlank(code) && code !== separatorCode; code = text.charCodeAt(next)) next += 1;
    return next;
  };

  const rows: string[][] = [];
  let row: string[] = [];
  let index = 0;

  // The quotes left on a line, counted once per line however many of its cells ask.
  let line = { from: 0, end: -1, quotes: 0 };
  const quotesAfter = (at: number) => {
    if (at > line.end) {
      let end = at;
      while (end < length && !isLineBreak(text.charCodeAt(end))) end += 1;
      line = { from: at, end, quotes: countQuotes(text, at, end) };
    } else {
      line.quotes -= countQuotes(text, line.from, at);
      line.from = at;
    }
    return line.quotes;
  };

  /** The cell whose quote opens at `start`; leaves `index` where the cell ends. */
  const quotedCell = (start: number) => {
    let close = text.indexOf("\"", start + 1);
    let doubled = false;
    while (close !== -1 && text.charCodeAt(close + 1) === QUOTE) {
      doubled = true;
      close = text.indexOf("\"", close + 2);
    }
    index = close === -1 ? length : afterBlanks(close + 1);
    if (close !== -1 && endsCell(index)) {
      const cell = text.slice(start + 1, close);
      return doubled ? cell.replaceAll("\"\"", "\"") : cell;
    }
    index = start;
    while (!endsCell(index)) index += 1;
    const cell = text.slice(start, index).trimEnd();
    if (cell.length > 1 && cell.endsWith("\"")) return cell.slice(1, -1);
    if (countQuotes(cell, 0, cell.length) % 2 === 0 && quotesAfter(index) % 2 === 0) return cell;
    throw new OpenQuoteError(rows.length + 1);
  };

  while (rows.length < maxRows && (index < length || row.length > 0)) {
    const start = index;
    index = afterBlanks(start);
    if (text.charCodeAt(index) === QUOTE) {
      row.push(quotedCell(index));
    } else {
      while (!endsCell(index)) index += 1;
      row.push(text.slice(start, index));
    }
    if (text.charCodeAt(index) === separatorCode) {
      index += 1;
      continue;
    }
    rows.push(row);
    row = [];
    index += text.charCodeAt(index) === CARRIAGE_RETURN && text.charCodeAt(index + 1) === LINE_FEED ? 2 : 1;
  }
  return { rows, end: Math.min(index, length) };
}
