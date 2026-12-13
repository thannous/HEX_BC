import { dpgfColumnRole, type DpgfColumnRole } from "./dpgf-column-role";
import type { TabularPdfDetectedRow } from "./tabular-pdf";

export type CellBounds = [left: number, right: number];

/** A printed line under a DPGF heading: its cells from left to right and where each is printed. Null: a blank line. */
export type HeadedLine = { cells: string[]; bounds: CellBounds[] } | null;

/** A currency sign printed alone beside an amount, or in an empty accounting cell (« - € »): never a value. */
const CURRENCY_SIGN = /^[€$£]+$/u;
/** A dash printed alone: the sign of the amount beside it, or an empty accounting cell. */
const DASH = /^[-–—−]+$/u;
/** One number, as a quantity, a unit price or a total prints it. « Page 1/2 », a date or « 3 10,00 » are not one. */
const NUMBER = /^[-–—−+]?\s*(?:\d{1,3}(?:[\s.,']\d{3})+|\d+)(?:[.,]\d+)?(?:\s*€)?$/u;
/** What a quantity or a price column prints instead of a number. */
const NO_FIGURE = /^(?:pm|p\.m\.?|pour memoire|inclus|compris|neant|sans objet)$/;
/** The title of a summary, printed alone on its line. */
const SUMMARY_TITLE = /^recapitulatif(?:[^a-z]|$)/;
/** A line of totals: it closes what is above it and is never the designation of an item. */
const TOTAL_LINE = /^(?:sous[- ]?totaux|sous[- ]?total|total|totaux|montant|report|t\.?v\.?a)(?:[^a-z]|$)/;
/** Share of the narrower of two spans that must overlap for a cell to be printed in a column. */
const GROUPED = /\d\s+\d/u;
const SAME_COLUMN_OVERLAP = 0.5;
const GROWTH_PASSES = 3;
const WIDE_GAP = 3;
const FOOTER_LINES = 3;

const isFigure = (role: DpgfColumnRole) => role === "quantity" || role === "unit-price" || role === "total";
const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
/** Digits with no word but a currency: « (100,00) », « 100,00 EUR », « 1/2 » may be an amount, « Page 1/2 » is not. */
const mayBeAmount = (text: string) => /\d/u.test(text) && !/[a-z]/u.test(fold(text).replace(/\b(?:eur|euros?|ht|ttc)\b/gu, ""));
const isTotalLine = (designation: string) => TOTAL_LINE.test(fold(designation));

/**
 * The reading every table shares: a line that prints as many cells as the heading, each between the midpoints of the
 * neighbouring headings, or a labelled subtotal printed at the left edge of the designation and total headings.
 * Returns the cells under their headings, or null when the line is neither.
 */
export function readFullLine(roles: DpgfColumnRole[], header: CellBounds[], cells: string[], bounds: CellBounds[]): string[] | null {
  const description = roles.indexOf("description");
  const total = roles.indexOf("total");
  // Only a labelled subtotal directly under the actual description and total headings
  // can restore otherwise lost empty slots.
  if (cells.length === 2 && roles.length > 2 && description >= 0 && total > description &&
      roles.lastIndexOf("total") === total && roles.lastIndexOf("description") === description &&
      /^(?:sous[- ]?total|total)(?:\s+(?:HT|TTC|général))?\s*:?$/iu.test(cells[0]) &&
      /^-?\d[\d .,\u00a0\u202f]*(?:\s*€)?$/u.test(cells[1])) {
    const printedSlots = [description, total];
    if (printedSlots.every((slot, index) => header.every(([x], i) => (Math.abs(x - bounds[index][0]) <= 2) === (i === slot)))) {
      const aligned: string[] = Array(roles.length).fill("");
      aligned[description] = cells[0];
      aligned[total] = cells[1];
      return aligned;
    }
  }
  const boundaries = header.slice(1).map(([start], i) => (header[i][1] + start) / 2);
  return cells.length === roles.length && bounds.every(([left, right], i) =>
    left >= (boundaries[i - 1] ?? -Infinity) && right <= (boundaries[i] ?? Infinity)) ? cells : null;
}

type Cell = { text: string; left: number; right: number; column: number | null };
/** The cells of a printed line under their headings; null: a blank line. */
type ReadLine = string[] | "uncertain" | null;

const overlap = (a: CellBounds, left: number, right: number) => Math.min(a[1], right) - Math.max(a[0], left);

/**
 * The rows of a DPGF table read from where each cell is printed under its heading, for a table the line-by-line
 * reading loses: empty price columns, a designation on several lines, a number printed on a line of its own.
 *
 * Nothing is guessed. A cell belongs to a column when it is printed over that column's heading or over the values
 * already found under it, and over no other column; to the designation when it starts under the designation heading
 * and stops before the values on its right. A line read in full by the shared rule is kept as it is. When one cell
 * of the table has no such place, or a line reads as no row of a DPGF, the answer is null and the table keeps the
 * line-by-line reading: no line is dropped unseen, no value moves under another heading.
 *
 * The table stops before the title of a summary and before a page footer printed far below it; `consumed` counts the
 * lines read, the rest is left to the caller.
 */
export function readHeadedRows(
  headers: string[], header: CellBounds[], lines: HeadedLine[],
  onJoinedRow?: (from: number, to: number, cells: string[]) => void,
): { rows: TabularPdfDetectedRow[]; consumed: number } | null {
  const roles = headers.map(dpgfColumnRole);
  const description = roles.indexOf("description");
  if (description < 0 || header.length !== headers.length || header.some(([left, right], i) => right <= left || (i > 0 && left < header[i - 1][1]))) {
    return null;
  }
  // Quantities printed left of the designation have no heading to stop a designation that starts under them.
  if (roles.some((role, column) => column < description && isFigure(role))) return null;
  const fullLine = (line: HeadedLine) =>
    (line && line.bounds.length === line.cells.length ? readFullLine(roles, header, line.cells, line.bounds) : null);

  // A summary printed under the table repeats its amounts: it is not read with it. It names lots and amounts; a
  // cell printed after its title where the table prints item numbers, units or quantities makes that title the
  // first line of a designation as easily, and nothing is read.
  const summary = lines.findIndex((line) => line?.cells.length === 1 && SUMMARY_TITLE.test(fold(line.cells[0])));
  if (summary >= 0) {
    const under = (left: number, right: number) =>
      header.findIndex((_, column) => column === header.length - 1 || left + right < header[column][1] + header[column + 1][0]);
    const ofAnItem = (column: number) => column < description || roles[column] === "unit" || roles[column] === "quantity";
    if (lines.slice(summary + 1).some((line) => line?.bounds.some(([left, right]) => ofAnItem(under(left, right))))) return null;
    lines = lines.slice(0, summary);
  }
  // Up to three lines printed far below the table (three blank lines or more), when nothing else on the page is
  // printed that far apart: a page footer when they hold nothing that may be an amount and no more than two cells
  // each, and it is left out; items when every one reads in full. Anything else there may be either, and nothing
  // is read.
  const far = lines.flatMap((line, index) =>
    (line !== null && index >= WIDE_GAP && lines.slice(index - WIDE_GAP, index).every((above) => above === null) ? [index] : []));
  const apart = far.length === 1 && lines.slice(0, far[0]).some(Boolean) ? lines.slice(far[0]).filter((line) => line !== null) : [];
  if (apart.length && apart.length <= FOOTER_LINES && !apart.every(fullLine)) {
    if (apart.some((line) => line.cells.length > 2 || line.cells.some((cell) => mayBeAmount(cell) || NO_FIGURE.test(fold(cell))))) return null;
    lines = lines.slice(0, far[0]);
  }

  // 1. Lines the shared rule reads in full: kept as they are, and their cells show where each column prints.
  const cores = header.map(([left, right]): CellBounds => [left, right]);
  const full = lines.map(fullLine);
  lines.forEach((line, index) => {
    if (!line || !full[index] || line.cells.length !== headers.length) return;
    line.bounds.forEach(([left, right], column) => {
      if (column === description) return;
      cores[column] = [Math.min(cores[column][0], left), Math.max(cores[column][1], right)];
    });
  });

  // 2. Every other cell, but a currency sign alone.
  const placed = lines.map((line, index): Cell[] | null => {
    if (!line || full[index]) return null;
    if (line.bounds.length !== line.cells.length) return [];
    return line.cells.flatMap((text, cell): Cell[] =>
      CURRENCY_SIGN.test(text) ? [] : [{ text, left: line.bounds[cell][0], right: line.bounds[cell][1], column: null }]);
  });
  const cells = placed.flatMap((line) => line ?? []);
  // The headings are printed from left to right without overlap, and a column never reaches the ink of another
  // heading: a cell can only belong to the heading it is printed over, or to one of the two it is printed between.
  const headingBefore = (x: number) => {
    let low = 0;
    let high = header.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (header[middle][0] <= x) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  };
  // For each cell: the columns it may belong to; none when it is printed over several headings.
  const candidates = cells.map(({ left, right }) => {
    const before = headingBefore(left);
    const touched: number[] = [];
    for (let column = Math.max(before, 0); column < header.length && header[column][0] < right && touched.length < 2; column += 1) {
      if (overlap(header[column], left, right) > 0) touched.push(column);
    }
    if (touched.length > 1) return [];
    return (touched.length ? touched : [before, before + 1]).filter((column) => column >= 0 && column < header.length);
  });
  const printedIn = (cell: Cell, column: number) => {
    const core = cores[column];
    return overlap(core, cell.left, cell.right) >= SAME_COLUMN_OVERLAP * Math.min(cell.right - cell.left, core[1] - core[0]);
  };
  // A column other than the designation: its heading, the values of the full lines, then every cell printed over them.
  for (let pass = 0, grew = true; grew && pass < GROWTH_PASSES; pass += 1) {
    grew = false;
    cells.forEach((cell, index) => {
      // A number printed in groups may be two numbers: it shows where no column prints.
      if (GROUPED.test(cell.text)) return;
      for (const column of candidates[index]) {
        if (column === description || !printedIn(cell, column)) continue;
        const core = cores[column];
        if (cell.left < core[0] || cell.right > core[1]) {
          cores[column] = [Math.min(core[0], cell.left), Math.max(core[1], cell.right)];
          grew = true;
        }
      }
    });
  }
  // The designation: a text that starts under its heading, or left of it up to the heading before.
  const zone: CellBounds = [description > 0 ? header[description - 1][1] : -Infinity, header[description][1]];
  cells.forEach((cell, index) => {
    const columns = candidates[index].filter((column) => column !== description && printedIn(cell, column));
    const designation = cell.left >= zone[0] && cell.left < zone[1];
    if (columns.length === 1 && !designation) {
      // Two numbers printed close enough to read as one cell lie over two columns: over one only, or no place.
      const [column] = columns;
      const beside = [column - 1, column + 1].filter((other) => other >= 0 && other < header.length && other !== description);
      if (!beside.some((other) => overlap(cores[other], cell.left, cell.right) > 0)) cell.column = column;
    } else if (!columns.length && designation && candidates[index].length) {
      cell.column = description;
    }
  });

  const read = lines.map((line, index): ReadLine => {
    if (!line) return null;
    const whole = full[index];
    if (whole) return whole;
    const kept = placed[index]!;
    if (!kept.length && !line.cells.every((text) => CURRENCY_SIGN.test(text))) return "uncertain";
    const slots: string[][] = headers.map(() => []);
    for (const cell of kept) {
      if (cell.column === null) return "uncertain";
      slots[cell.column].push(cell.text);
    }
    const texts: string[] = [];
    for (const [column, printed] of slots.entries()) {
      if (column === description) {
        texts.push(printed.join(" "));
        continue;
      }
      // One printed value per column: a dash beside it is its sign, a dash alone an empty cell.
      const values = printed.filter((text) => !DASH.test(text));
      if (values.length > 1) return "uncertain";
      const text = values.length ? printed.join(" ") : "";
      if (isFigure(roles[column]) && text && !NUMBER.test(text) && !NO_FIGURE.test(fold(text))) return "uncertain";
      // A number alone is no unit: an amount printed under the wrong heading.
      if (roles[column] === "unit" && NUMBER.test(text)) return "uncertain";
      texts.push(text);
    }
    // A number printed in groups, « 3 125,00 », may be two numbers read as one cell, a quantity and its price: when
    // one of its groups lies wholly outside what the column prints elsewhere, on the side of an amount column the
    // line leaves empty. The groups are spread evenly over the cell. A line of totals prints one amount, and no
    // number starts with « 000 ».
    const mayBeTwoNumbers = (cell: Cell) => {
      const column = cell.column!;
      if (!GROUPED.test(cell.text) || !isFigure(roles[column]) || isTotalLine(texts[description])) return false;
      const free = (other: number) => other !== description && isFigure(roles[other]) && !kept.some((placed) => placed.column === other);
      const width = (cell.right - cell.left) / cell.text.length;
      return Array.from(cell.text.matchAll(/\s+/gu)).some((space) => {
        const second = cell.text.slice(space.index + space[0].length);
        if (!NUMBER.test(cell.text.slice(0, space.index)) || !NUMBER.test(second) || /^0\d/u.test(second)) return false;
        return (free(column + 1) && cell.left + (space.index + space[0].length) * width >= cores[column][1]) ||
          (free(column - 1) && cell.left + space.index * width <= cores[column][0]);
      });
    };
    if (kept.some(mayBeTwoNumbers)) return "uncertain";
    // A dash alone followed by a number in another column may be the sign of that number.
    if (kept.some((cell, at) => DASH.test(cell.text) && kept[at + 1] && kept[at + 1].column !== cell.column &&
        NUMBER.test(kept[at + 1].text))) return "uncertain";
    return texts;
  });

  // 3. One line without a certain reading and nothing is read: dropping it would lose a row unseen.
  if (read.includes("uncertain")) return null;
  const body = read as Exclude<ReadLine, "uncertain">[];
  const printedUnder = (role: DpgfColumnRole) => body.some((line) => line?.some((text, column) => roles[column] === role && text));
  const figures = roles.flatMap((role, column) => (isFigure(role) ? [column] : []));
  // The table prints one number at least: a heading repeated over a summary or a list of titles is no table to price.
  if (!body.some((line) => line && figures.some((column) => /\d/u.test(line[column])))) return null;
  // Unit prices with no quantity anywhere are quantities printed under the first letters of the next heading, or
  // read with their price as one number, as often as prices.
  if (roles.includes("quantity") && !printedUnder("quantity") && printedUnder("unit-price")) return null;
  // After the last item of the table, a number that nothing names, no item number, no unit and no label of a
  // total, may be a page number or a year in a footer. An item is named by its number, or by its unit when the
  // table does not number its items.
  const figured = (line: string[]) => figures.some((column) => /\d/u.test(line[column])) && !isTotalLine(line[description]);
  const numbered = (line: string[]) => line.slice(0, description).some(Boolean);
  const items = body.filter((line): line is string[] => line !== null && figured(line));
  const numbers = items.filter(numbered).length;
  const named = numbers >= 2 && numbers >= items.length - FOOTER_LINES
    ? numbered
    : (line: string[]) => numbered(line) || line.some((text, column) => text && roles[column] === "unit");
  const lastItem = body.findLastIndex((line) => line !== null && figured(line) && named(line));
  if (lastItem >= 0 && body.slice(lastItem + 1).some((line) => line !== null && figured(line))) return null;
  // A designation runs over the columns on its right when its line leaves them empty: it must stop before anything
  // the table prints there, on any line, or a value might be part of it.
  let rightOfDesignation = header[description + 1]?.[0] ?? Infinity;
  const designations: number[] = [];
  placed.forEach((line) => line?.forEach((cell) => {
    if (cell.column === description) designations.push(cell.right);
    else if (cell.column! > description) rightOfDesignation = Math.min(rightOfDesignation, cell.left);
  }));
  lines.forEach((line, index) => {
    if (line && full[index] && line.cells.length === headers.length) {
      line.bounds.slice(description + 1).forEach(([left]) => { rightOfDesignation = Math.min(rightOfDesignation, left); });
    }
  });
  if (designations.some((right) => right > rightOfDesignation)) return null;

  const spans: [number, number][] | undefined = onJoinedRow ? [] : undefined;
  const rows = joinDesignations(body, roles, description, spans);
  if (rows && spans && onJoinedRow) spans.forEach(([from, to], index) => {
    if (from !== to) onJoinedRow(from, to, rows[index].cells);
  });
  return rows && { rows, consumed: lines.length };
}

/**
 * Joins the lines of one designation. Quantities and amounts stay on the row of the line that prints them; only
 * lines of text and a number printed on a line of its own are attached to it. Null when values are printed without
 * a designation and none waits for them.
 */
function joinDesignations(
  lines: (string[] | null)[], roles: DpgfColumnRole[], description: number, spans?: [number, number][],
): TabularPdfDetectedRow[] | null {
  const valued = (cells: string[]) => cells.some((cell, column) => column > description && cell);
  const totals = (cells: string[]) => isTotalLine(cells[description]);
  // A line that printed only a currency sign or dashes holds nothing and separates nothing.
  const printed = lines.flatMap((line, index) => !line || line.some(Boolean) ? [{ line, index }] : []);

  // Where the page prints the values of a designation on several lines: on its last line (« bottom ») or on its
  // first (« top »). Groups of three lines or more, set apart by blank lines, with a single line of values say so:
  // two at least, and more than twice the groups that show the contrary. For « bottom »: text under the last values
  // of a group, or under values printed on its first line. For « top »: text above the first values of a group, or
  // above values printed on its last line. Otherwise every printed line stays a row. Lines of totals say nothing.
  const votes = { bottom: 0, top: 0 };
  const against = { bottom: 0, top: 0 };
  let group: string[][] = [];
  for (const { line } of [...printed, { line: null }]) {
    if (line) {
      if (!totals(line)) group.push(line);
      continue;
    }
    const values = group.flatMap((cells, index) => (valued(cells) ? [index] : []));
    if (values.length) {
      const closes = values.at(-1) === group.length - 1;
      const opens = values[0] === 0;
      const textBetween = values.at(-1)! - values[0] >= values.length;
      if (!closes || (opens && textBetween)) against.bottom += 1;
      if (!opens || (closes && textBetween)) against.top += 1;
      if (group.length >= 3 && values.length === 1) {
        if (closes) votes.bottom += 1;
        else if (opens) votes.top += 1;
      }
    }
    group = [];
  }
  const wins = (side: "bottom" | "top") => votes[side] >= 2 && votes[side] > 2 * against[side];
  const joins = wins("bottom") ? "bottom" : wins("top") ? "top" : null;

  const rows: TabularPdfDetectedRow[] = [];
  let pending: string[][] | null = null;
  let pendingValued = false;
  let pendingText = false;
  let pendingNumbered = false;
  let first = 0, last = 0;
  const numbered = (cells: string[]) => cells.slice(0, description).some(Boolean);
  const flush = () => {
    if (pending) {
      rows.push({ row_index: rows.length, cells: pending.map((texts) => texts.join(" ")) });
      spans?.push([first, last]);
    }
    pending = null;
    pendingValued = false;
    pendingText = false;
    pendingNumbered = false;
  };
  const add = (cells: string[], index: number) => {
    // Two lines that both print a number in the same column are two rows.
    if (pending?.some((texts, column) => column !== description && texts.length && cells[column])) flush();
    if (!pending) {
      pending = roles.map(() => []);
      first = index;
    }
    last = index;
    cells.forEach((cell, column) => cell && pending![column].push(cell));
    pendingValued ||= valued(cells);
    pendingText ||= Boolean(cells[description]);
    pendingNumbered ||= numbered(cells);
  };
  for (const [index, { line, index: sourceIndex }] of printed.entries()) {
    if (!line) {
      flush();
      continue;
    }
    // Values printed without a designation close the designation printed above them, when the page prints values
    // last and that designation has none yet. Anywhere else nothing says what they measure, and an amount may be
    // the total of the item above as well as an unlabelled subtotal: nothing is read.
    if (valued(line) && !line[description] && (joins !== "bottom" || pendingValued || !pendingText)) return null;
    if (!joins || totals(line)) {
      flush();
      add(line, sourceIndex);
      flush();
    } else if (joins === "bottom") {
      // The line of values closes the row.
      if (pendingValued) flush();
      add(line, sourceIndex);
    } else {
      // A value or a number opens a row; the lines of text under it continue its designation. A number printed
      // under values that have none, with text under it, may be theirs, printed at mid-height, as well as the
      // number of a title.
      const next = printed[index + 1]?.line;
      if (numbered(line) && !valued(line) && pendingValued && !pendingNumbered && next && !valued(next) && !numbered(next)) return null;
      if (line.some((cell, column) => column !== description && cell)) flush();
      add(line, sourceIndex);
    }
  }
  flush();
  return rows;
}
