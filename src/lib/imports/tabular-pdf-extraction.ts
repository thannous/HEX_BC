import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import type { Worker } from "node:worker_threads";
import { dpgfColumnRole, isDpgfHeading } from "./dpgf-column-role";
import { readFullLine, readHeadedRows, type CellBounds, type HeadedLine } from "./tabular-pdf-headed-table";

import type {
  TabularPdfDetectedRow,
  TabularPdfDetectedTable,
} from "@/lib/imports/tabular-pdf";

type PdfTextItem = {
  str: string;
  transform: number[];
  width: number;
  height: number;
  hasEOL: boolean;
};

type NativePdfLayout = { text: string; positions: (CellBounds[] | null)[][] };
type PdfLayout = string | NativePdfLayout;

type PdfTextContent = {
  items: unknown[];
};

type LayoutLine = {
  y: number;
  items: PdfTextItem[];
};

const execFileAsync = promisify(execFile);
const PDF_EXTRACTION_MAX_PAGES = 200;
const PDF_EXTRACTION_MAX_ITEMS_PER_PAGE = 20_000;
const PDF_EXTRACTION_MAX_TOTAL_ITEMS = 100_000;
const PDF_EXTRACTION_MAX_LAYOUT_BYTES = 5 * 1024 * 1024;
const PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS = 20_000;
const PDF_EXTRACTION_MAX_RAW_ITEM_CHARS = 20_000;
const PDF_EXTRACTION_TIMEOUT_MS = 15_000;

const PDF_JS_WORKER_SCRIPT = String.raw`
const { parentPort, workerData } = require("node:worker_threads");

class PdfExtractionBudgetError extends Error {}

const limits = workerData.limits;

function budgetError(message) {
  return new PdfExtractionBudgetError(message);
}

class PdfExtractionOutputBudget {
  constructor(maxBytes) {
    this.maxBytes = maxBytes;
    this.consumedBytes = 0;
  }

  reserveAscii(length) {
    this.reserveBytes(length);
  }

  reserveText(value) {
    this.reserveBytes(Buffer.byteLength(value, "utf8"));
  }

  reserveBytes(length) {
    if (
      !Number.isSafeInteger(length) ||
      length < 0 ||
      this.consumedBytes + length > this.maxBytes
    ) {
      throw budgetError("Le texte extrait du PDF depasse la limite autorisee.");
    }
    this.consumedBytes += length;
  }
}

function asPdfTextItem(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  if (
    typeof value.str !== "string" ||
    !Array.isArray(value.transform) ||
    typeof value.width !== "number" ||
    typeof value.height !== "number" ||
    typeof value.hasEOL !== "boolean"
  ) {
    return null;
  }

  if (value.str.length > limits.maxRawItemChars) {
    throw budgetError(
      "Un élément texte du PDF depasse la taille maximale autorisee."
    );
  }

  const transform = value.transform.map((entry) => Number(entry));
  if (
    transform.length < 6 ||
    transform.some((entry) => !Number.isFinite(entry)) ||
    !Number.isFinite(value.width) ||
    !Number.isFinite(value.height)
  ) {
    return null;
  }

  return {
    str: value.str.replace(/[\t\r\n\f\v]/gu, " "),
    transform,
    width: value.width,
    height: value.height,
    hasEOL: value.hasEOL,
  };
}

function median(values) {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[middle - 1] + sorted[middle]) / 2;
  }
  return sorted[middle] ?? null;
}

function estimateCharacterUnit(items) {
  const units = items
    .filter((item) => item.str.trim().length > 0 && item.width > 0)
    .map((item) => item.width / item.str.length)
    .filter((width) => Number.isFinite(width) && width > 0);

  const medianUnit = median(units);
  if (medianUnit === null) {
    return 4;
  }

  return Math.min(Math.max(medianUnit * 0.9, 2.5), 12);
}

function getItemX(item) {
  return Number(item.transform[4] ?? 0);
}

function getItemY(item) {
  return Number(item.transform[5] ?? 0);
}

function buildLayoutLines(items) {
  const sorted = [...items].sort((left, right) => {
    const deltaY = getItemY(right) - getItemY(left);
    if (Math.abs(deltaY) > 2) {
      return deltaY;
    }
    return getItemX(left) - getItemX(right);
  });

  const lines = [];

  for (const item of sorted) {
    const itemY = getItemY(item);
    const existing = lines.at(-1);
    if (existing && Math.abs(existing.y - itemY) <= 2) {
      existing.items.push(item);
      continue;
    }

    lines.push({ y: itemY, items: [item] });
  }

  return lines
    .sort((left, right) => right.y - left.y)
    .map((line) => ({
      ...line,
      items: line.items.sort((left, right) => getItemX(left) - getItemX(right)),
    }));
}

function renderLayoutLine(line, outputBudget) {
  const positionedItems = line.items.filter(
    (item) => item.str.length > 0 || item.hasEOL
  );
  if (positionedItems.length === 0) {
    return "";
  }

  const firstTextItem = positionedItems.find((item) => item.str.length > 0);
  if (!firstTextItem) {
    return "";
  }

  const charUnit = estimateCharacterUnit(positionedItems);
  const baseX = getItemX(firstTextItem);
  let rightmostX = baseX;
  let output = "";

  for (const item of positionedItems) {
    const itemX = getItemX(item);
    const targetColumn = Math.max(0, Math.round((itemX - baseX) / charUnit));
    if (targetColumn > limits.maxRenderedLineChars) {
      throw budgetError("Une ligne du PDF depasse la largeur maximale autorisee.");
    }

    // Round the measured gap once. Rounding both positions can add a second
    // space beside a single printed space and turn it into a column break.
    const gap = Math.max(0, Math.round((itemX - rightmostX) / charUnit));
    if (gap > 0) {
      if (output.length + gap > limits.maxRenderedLineChars) {
        throw budgetError("Une ligne du PDF depasse la largeur maximale autorisee.");
      }
      outputBudget.reserveAscii(gap);
      output += " ".repeat(gap);
    }

    const renderedSpan = item.width > 0
      ? Math.max(1, Math.round(item.width / charUnit))
      : Math.max(1, item.str.length);
    if (
      renderedSpan > limits.maxRenderedLineChars ||
      output.length + (item.str.trim().length === 0
        ? renderedSpan
        : item.str.length) > limits.maxRenderedLineChars
    ) {
      throw budgetError("Une ligne du PDF depasse la largeur maximale autorisee.");
    }

    if (item.str.trim().length === 0) {
      outputBudget.reserveAscii(renderedSpan);
      output += " ".repeat(renderedSpan);
    } else {
      outputBudget.reserveText(item.str);
      output += item.str;
    }

    const measuredWidth = item.width > 0 ? item.width : renderedSpan * charUnit;
    rightmostX = Math.max(rightmostX, itemX + measuredWidth);
  }

  return output.trimEnd();
}

function estimateLineUnit(lines) {
  const yGaps = lines
    .slice(1)
    .map((line, index) => lines[index].y - line.y)
    .filter((gap) => Number.isFinite(gap) && gap > 0);
  const medianGap = median(yGaps);
  if (medianGap !== null) {
    return Math.max(medianGap, 1);
  }

  const textHeights = lines
    .flatMap((line) => line.items)
    .map((item) => item.height)
    .filter((height) => Number.isFinite(height) && height > 0);
  const medianHeight = median(textHeights);
  if (medianHeight !== null) {
    return Math.max(medianHeight * 1.25, 1);
  }

  return 14;
}

// Keep geometry apart from source text. A tab or pipe printed in a PDF is never a position receipt.
function physicalCells(line, rendered) {
  const cells = rendered.trim().split(/\s{2,}/);
  if (!cells[0] || cells.length > 128 || rendered.includes("|")) return null;
  const tokens = line.items.filter(item => item.str.trim());
  let tokenIndex = 0;
  const bounds = [];
  for (const cell of cells) {
    const expected = cell.replace(/\s+/g, "");
    let offset = 0;
    let left = Infinity;
    let right = -Infinity;
    while (offset < expected.length && tokenIndex < tokens.length) {
      const token = tokens[tokenIndex++];
      const value = token.str.replace(/\s+/g, "");
      if (!expected.startsWith(value, offset) || token.width <= 0) return null;
      offset += value.length;
      left = Math.min(left, getItemX(token));
      right = Math.max(right, getItemX(token) + token.width);
    }
    if (offset !== expected.length || !Number.isFinite(left) || !Number.isFinite(right)) return null;
    bounds.push([left, right]);
  }
  return tokenIndex === tokens.length ? bounds : null;
}

function buildPageLayoutText(content, outputBudget, pagePositions) {
  if (content.items.length > limits.maxItemsPerPage) {
    throw budgetError(
      "Le PDF depasse " + limits.maxItemsPerPage + " éléments texte sur une page."
    );
  }

  const textItems = content.items
    .map(asPdfTextItem)
    .filter((item) => item !== null);

  const layoutLines = buildLayoutLines(textItems);
  const lineUnit = estimateLineUnit(layoutLines);
  let pageOutput = "";
  layoutLines.forEach((line, index) => {
    const renderedLine = renderLayoutLine(line, outputBudget);
    pagePositions.push(physicalCells(line, renderedLine));
    pageOutput += renderedLine;
    const nextLine = layoutLines[index + 1];
    if (!nextLine) {
      return;
    }

    const yGap = line.y - nextLine.y;
    const blankLineCount = Math.max(
      0,
      Math.min(3, Math.round(yGap / lineUnit) - 1)
    );
    for (let blank = 0; blank < blankLineCount; blank += 1) pagePositions.push(null);
    const separatorLength = 1 + blankLineCount;
    outputBudget.reserveAscii(separatorLength);
    pageOutput += "\n".repeat(separatorLength);
  });

  return pageOutput;
}

async function extractLayoutText() {
  const pdfjs = await import(workerData.pdfJsModuleUrl);
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(workerData.fileBytes),
    disableWorker: true,
    enableScripting: false,
    isEvalSupported: false,
    standardFontDataUrl: workerData.standardFontDataUrl,
    useWorkerFetch: false,
  });
  try {
    const document = await loadingTask.promise;
    if (document.numPages > limits.maxPages) {
      throw budgetError(
        "Le PDF depasse la limite de " + limits.maxPages + " pages."
      );
    }

    let layoutText = "";
    const positions = [];
    let totalItemCount = 0;
    const outputBudget = new PdfExtractionOutputBudget(limits.maxLayoutBytes);

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent({ disableNormalization: true });
      totalItemCount += content.items.length;
      if (totalItemCount > limits.maxTotalItems) {
        throw budgetError(
          "Le PDF depasse la limite de " + limits.maxTotalItems + " éléments texte."
        );
      }

      if (pageNumber > 1) {
        outputBudget.reserveAscii(1);
        layoutText += "\f";
      }
      const pagePositions = [];
      layoutText += buildPageLayoutText(content, outputBudget, pagePositions);
      positions.push(pagePositions);
    }

    return { text: layoutText, positions };
  } finally {
    await loadingTask.destroy();
  }
}

extractLayoutText()
  .then((layout) => {
    parentPort.postMessage({ ok: true, layout });
  })
  .catch((error) => {
    parentPort.postMessage({
      ok: false,
      kind: error instanceof PdfExtractionBudgetError ? "budget" : "parser",
      error:
        error && typeof error === "object" && typeof error.message === "string"
          ? error.message
          : "Impossible de parser le PDF.",
    });
  });
`;

class PdfExtractionBudgetError extends Error {}

class PdfExtractionOutputBudget {
  private consumedBytes = 0;

  constructor(private readonly maxBytes: number) {}

  reserveAscii(length: number) {
    this.reserveBytes(length);
  }

  reserveText(value: string) {
    this.reserveBytes(Buffer.byteLength(value, "utf8"));
  }

  private reserveBytes(length: number) {
    if (
      !Number.isSafeInteger(length) ||
      length < 0 ||
      this.consumedBytes + length > this.maxBytes
    ) {
      throw budgetError("Le texte extrait du PDF depasse la limite autorisee.");
    }
    this.consumedBytes += length;
  }
}

function budgetError(message: string) {
  return new PdfExtractionBudgetError(message);
}

async function waitWithinDeadline<T>(
  promise: Promise<T>,
  deadline: number
): Promise<T> {
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) {
    throw budgetError("Le délai maximal d'analyse PDF est dépassé.");
  }

  let timeout: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(
          () => reject(budgetError("Le délai maximal d'analyse PDF est dépassé.")),
          remainingMs
        );
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

function splitLayoutPages(layoutText: string) {
  return layoutText
    .split("\f")
    .map((page) => page.replace(/\r/g, "").trimEnd());
}

function splitColumns(rawLine: string) {
  const line = rawLine.trim();
  if (line.length === 0) {
    return [];
  }

  const pipeColumns = line
    .split("|")
    .map((column) => column.trim())
    .filter((column) => column.length > 0);
  if (pipeColumns.length >= 2) {
    return pipeColumns;
  }

  return line
    .split(/\s{2,}/)
    .map((column) => column.trim())
    .filter((column) => column.length > 0);
}

type DetectedLayoutLine = { text: string; bounds?: CellBounds[] | null };

function readPositionedRows(lines: DetectedLayoutLine[], headers: string[]): TabularPdfDetectedRow[] {
  const header = lines[0];
  const roles = headers.map(dpgfColumnRole);
  const financial = roles.some(role => role === "quantity" || role === "unit-price" || role === "total");
  const bounds = header.bounds;
  return lines.slice(1).map(({ text, bounds: rowBounds }, row_index) => {
    const cells = splitColumns(text);
    const row = { row_index, cells };
    if (header.bounds === undefined || (!financial && !cells.some(cell => /\d/u.test(cell)))) return row;
    if (!bounds || !rowBounds || bounds.length !== headers.length || rowBounds.length !== cells.length) {
      return { ...row, position_uncertain: true };
    }
    // A full line, or a labelled subtotal under the description and total headings. Other short rows go to manual review.
    const read = readFullLine(roles, bounds, cells, rowBounds);
    return read ? { row_index, cells: read } : { ...row, position_uncertain: true };
  });
}

function buildDetectedTable(input: {
  pageNumber: number;
  tableIndex: number;
  title: string | null;
  lines: DetectedLayoutLine[];
}): TabularPdfDetectedTable | null {
  if (input.lines.length < 2) return null;
  const headers = splitColumns(input.lines[0].text);
  if (headers.length < 2) return null;
  return {
    source_page: input.pageNumber,
    table_index: input.tableIndex,
    title: input.title,
    headers,
    rows: readPositionedRows(input.lines, headers),
  };
}

type LineRun = { start: number; lines: DetectedLayoutLine[]; title: string | null };

/** Runs of lines with wide gaps, each read as a table whose first line is its heading. */
function detectLineRuns(lines: DetectedLayoutLine[]): LineRun[] {
  const runs: LineRun[] = [];
  let title: string | null = null;
  let current: DetectedLayoutLine[] = [];
  const flush = (next: number) => {
    if (current.length) runs.push({ start: next - current.length, lines: current, title });
    current = [];
  };
  lines.forEach((line, index) => {
    const cells = splitColumns(line.text);
    if (cells.length < 2) {
      flush(index);
      if (line.text.trim()) title = line.text.trim();
      return;
    }
    if (current.length >= 2 && isDpgfHeading(cells)) {
      flush(index);
      title = null;
    }
    current.push(line);
  });
  flush(lines.length);
  return runs;
}

function detectTablesOnPage(pageText: string, pageNumber: number, positions?: (CellBounds[] | null)[]) {
  const detectedTables: TabularPdfDetectedTable[] = [];
  const lines = pageText.split("\n").map((raw, index): DetectedLayoutLine =>
    ({ text: raw.trimEnd(), bounds: positions && (positions[index] ?? null) }));
  const pushRun = (run: LineRun) => {
    const table = buildDetectedTable({ pageNumber, tableIndex: detectedTables.length, title: run.title, lines: run.lines });
    if (table) detectedTables.push(table);
  };
  const runs = detectLineRuns(lines);
  const startsWithHeading = (run: LineRun) => isDpgfHeading(splitColumns(run.lines[0].text));

  // The runs of lines stand as they are read, but for a run that starts with a DPGF heading printed with its place
  // on the page and is not read with every cell in place: its table is then read from the place of each cell, down
  // to the next run that starts with a DPGF heading, and what follows its last line is read by runs again. When
  // that reading gives up, the runs stand too.
  for (let index = 0; index < runs.length; index += 1) {
    const run = runs[index];
    const [heading] = run.lines;
    const headers = splitColumns(heading.text);
    const readByRuns = run.lines.length > 1 && !readPositionedRows(run.lines, headers).some((row) => row.position_uncertain);
    if (readByRuns || !heading.bounds || heading.bounds.length !== headers.length || !startsWithHeading(run)) {
      pushRun(run);
      continue;
    }
    let next = index + 1;
    while (next < runs.length && !startsWithHeading(runs[next])) next += 1;
    const body = lines.slice(run.start + 1, runs[next]?.start ?? lines.length);
    const located: HeadedLine[] = [];
    const everyLineLocated = body.every((line) => {
      const cells = splitColumns(line.text);
      if (cells.length && line.bounds?.length !== cells.length) return false;
      located.push(line.bounds && cells.length ? { cells, bounds: line.bounds } : null);
      return true;
    });
    const table = everyLineLocated ? readHeadedRows(headers, heading.bounds, located) : null;
    if (!table) {
      pushRun(run);
      continue;
    }
    detectedTables.push({ source_page: pageNumber, table_index: detectedTables.length, title: run.title, headers, rows: table.rows });
    detectLineRuns(body.slice(table.consumed)).forEach(pushRun);
    index = next - 1;
  }
  return detectedTables;
}

function asPdfTextItem(value: unknown): PdfTextItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const candidate = value as Partial<PdfTextItem>;
  if (
    typeof candidate.str !== "string" ||
    !Array.isArray(candidate.transform) ||
    typeof candidate.width !== "number" ||
    typeof candidate.height !== "number" ||
    typeof candidate.hasEOL !== "boolean"
  ) {
    return null;
  }

  if (candidate.str.length > PDF_EXTRACTION_MAX_RAW_ITEM_CHARS) {
    throw budgetError(
      "Un élément texte du PDF depasse la taille maximale autorisee."
    );
  }

  const transform = candidate.transform.map((entry) => Number(entry));
  if (
    transform.length < 6 ||
    transform.some((entry) => !Number.isFinite(entry)) ||
    !Number.isFinite(candidate.width) ||
    !Number.isFinite(candidate.height)
  ) {
    return null;
  }

  return {
    str: candidate.str.replace(/[\t\r\n\f\v]/gu, " "),
    transform,
    width: candidate.width,
    height: candidate.height,
    hasEOL: candidate.hasEOL,
  };
}

function median(values: number[]) {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[middle - 1] + sorted[middle]) / 2;
  }
  return sorted[middle] ?? null;
}

function estimateCharacterUnit(items: PdfTextItem[]) {
  const units = items
    .filter((item) => item.str.trim().length > 0 && item.width > 0)
    .map((item) => item.width / item.str.length)
    .filter((width) => Number.isFinite(width) && width > 0);

  const medianUnit = median(units);
  if (medianUnit === null) {
    return 4;
  }

  return Math.min(Math.max(medianUnit * 0.9, 2.5), 12);
}

function getItemX(item: PdfTextItem) {
  return Number(item.transform[4] ?? 0);
}

function getItemY(item: PdfTextItem) {
  return Number(item.transform[5] ?? 0);
}

function buildLayoutLines(items: PdfTextItem[]) {
  const sorted = [...items].sort((left, right) => {
    const deltaY = getItemY(right) - getItemY(left);
    if (Math.abs(deltaY) > 2) {
      return deltaY;
    }
    return getItemX(left) - getItemX(right);
  });

  const lines: LayoutLine[] = [];

  for (const item of sorted) {
    const itemY = getItemY(item);
    const existing = lines.at(-1);
    if (existing) {
      if (Math.abs(existing.y - itemY) <= 2) {
        existing.items.push(item);
        continue;
      }
    }

    lines.push({
      y: itemY,
      items: [item],
    });
  }

  return lines
    .sort((left, right) => right.y - left.y)
    .map((line) => ({
      ...line,
      items: line.items.sort((left, right) => getItemX(left) - getItemX(right)),
    }));
}

function renderLayoutLine(
  line: LayoutLine,
  outputBudget: PdfExtractionOutputBudget
) {
  const positionedItems = line.items.filter(
    (item) => item.str.length > 0 || item.hasEOL
  );
  if (positionedItems.length === 0) {
    return "";
  }

  const firstTextItem = positionedItems.find((item) => item.str.length > 0);
  if (!firstTextItem) {
    return "";
  }

  const charUnit = estimateCharacterUnit(positionedItems);
  const baseX = getItemX(firstTextItem);
  let rightmostX = baseX;
  let output = "";

  for (const item of positionedItems) {
    const itemX = getItemX(item);
    const targetColumn = Math.max(0, Math.round((itemX - baseX) / charUnit));
    if (targetColumn > PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS) {
      throw budgetError("Une ligne du PDF depasse la largeur maximale autorisee.");
    }

    // Round the measured gap once. Rounding both positions can add a second
    // space beside a single printed space and turn it into a column break.
    const gap = Math.max(0, Math.round((itemX - rightmostX) / charUnit));
    if (gap > 0) {
      if (output.length + gap > PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS) {
        throw budgetError("Une ligne du PDF depasse la largeur maximale autorisee.");
      }
      outputBudget.reserveAscii(gap);
      output += " ".repeat(gap);
    }

    const renderedSpan = item.width > 0
      ? Math.max(1, Math.round(item.width / charUnit))
      : Math.max(1, item.str.length);
    if (
      renderedSpan > PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS ||
      output.length + (item.str.trim().length === 0
        ? renderedSpan
        : item.str.length) > PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS
    ) {
      throw budgetError("Une ligne du PDF depasse la largeur maximale autorisee.");
    }

    if (item.str.trim().length === 0) {
      outputBudget.reserveAscii(renderedSpan);
      output += " ".repeat(renderedSpan);
    } else {
      outputBudget.reserveText(item.str);
      output += item.str;
    }

    const measuredWidth = item.width > 0 ? item.width : renderedSpan * charUnit;
    rightmostX = Math.max(rightmostX, itemX + measuredWidth);
  }

  return output.trimEnd();
}

function estimateLineUnit(lines: LayoutLine[]) {
  const yGaps = lines
    .slice(1)
    .map((line, index) => lines[index].y - line.y)
    .filter((gap) => Number.isFinite(gap) && gap > 0);
  const medianGap = median(yGaps);
  if (medianGap !== null) {
    return Math.max(medianGap, 1);
  }

  const textHeights = lines
    .flatMap((line) => line.items)
    .map((item) => item.height)
    .filter((height) => Number.isFinite(height) && height > 0);
  const medianHeight = median(textHeights);
  if (medianHeight !== null) {
    return Math.max(medianHeight * 1.25, 1);
  }

  return 14;
}

function buildPageLayoutText(
  content: PdfTextContent,
  outputBudget = new PdfExtractionOutputBudget(PDF_EXTRACTION_MAX_LAYOUT_BYTES)
) {
  if (content.items.length > PDF_EXTRACTION_MAX_ITEMS_PER_PAGE) {
    throw budgetError(
      `Le PDF depasse ${PDF_EXTRACTION_MAX_ITEMS_PER_PAGE} éléments texte sur une page.`
    );
  }

  const textItems = content.items
    .map(asPdfTextItem)
    .filter((item): item is PdfTextItem => item !== null);

  const layoutLines = buildLayoutLines(textItems);
  const lineUnit = estimateLineUnit(layoutLines);
  let pageOutput = "";

  layoutLines.forEach((line, index) => {
    const renderedLine = renderLayoutLine(line, outputBudget);
    pageOutput += renderedLine;
    const nextLine = layoutLines[index + 1];
    if (!nextLine) {
      return;
    }

    const yGap = line.y - nextLine.y;
    const blankLineCount = Math.max(
      0,
      Math.min(3, Math.round(yGap / lineUnit) - 1)
    );
    const separatorLength = 1 + blankLineCount;
    outputBudget.reserveAscii(separatorLength);
    pageOutput += "\n".repeat(separatorLength);
  });

  return pageOutput;
}

function getStandardFontDataUrl() {
  return `${join(
    process.cwd(),
    "node_modules",
    "pdfjs-dist",
    "standard_fonts"
  )}/`;
}

async function getPdfJsModuleUrl(
  requireFactory?: typeof import("node:module").createRequire
) {
  // Resolve through Node's native API: Webpack rewrites both static and dynamic
  // node:module imports in production route bundles.
  const factory = requireFactory ?? process.getBuiltinModule("node:module").createRequire;
  const requireFromProject = factory(
    join(process.cwd(), "package.json")
  );
  const pdfJsModuleSpecifier = [
    "pdfjs-dist",
    "legacy",
    "build",
    "pdf.mjs",
  ].join("/");

  return pathToFileURL(requireFromProject.resolve(pdfJsModuleSpecifier)).href;
}

type PdfJsWorker = Pick<Worker, "once" | "terminate">;
type PdfJsWorkerFactory = (
  fileBytes: ArrayBuffer
) => PdfJsWorker | Promise<PdfJsWorker>;

async function createPdfJsWorker(fileBytes: ArrayBuffer): Promise<PdfJsWorker> {
  const { Worker } = await import("node:worker_threads");
  const pdfJsModuleUrl = await getPdfJsModuleUrl();

  return new Worker(PDF_JS_WORKER_SCRIPT, {
    eval: true,
    workerData: {
      fileBytes,
      pdfJsModuleUrl,
      standardFontDataUrl: getStandardFontDataUrl(),
      limits: {
        maxPages: PDF_EXTRACTION_MAX_PAGES,
        maxItemsPerPage: PDF_EXTRACTION_MAX_ITEMS_PER_PAGE,
        maxTotalItems: PDF_EXTRACTION_MAX_TOTAL_ITEMS,
        maxLayoutBytes: PDF_EXTRACTION_MAX_LAYOUT_BYTES,
        maxRenderedLineChars: PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS,
        maxRawItemChars: PDF_EXTRACTION_MAX_RAW_ITEM_CHARS,
      },
    },
    transferList: [fileBytes],
  });
}

async function runPdfJsWorkerWithDeadline(
  fileBytes: ArrayBuffer,
  timeoutMs = PDF_EXTRACTION_TIMEOUT_MS,
  workerFactory: PdfJsWorkerFactory = createPdfJsWorker
): Promise<NativePdfLayout> {
  const effectiveTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.trunc(timeoutMs)
      : PDF_EXTRACTION_TIMEOUT_MS;
  const worker = await workerFactory(fileBytes);

  return new Promise((resolve, reject) => {
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const settle = (callback: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      void worker.terminate().then(callback, callback);
    };

    timeout = setTimeout(() => {
      settle(() => {
        reject(budgetError("Le délai maximal d'analyse PDF est dépassé."));
      });
    }, effectiveTimeoutMs);

    worker.once("message", (message: unknown) => {
      settle(() => {
        if (!message || typeof message !== "object" || Array.isArray(message)) {
          reject(new Error("Réponse du worker PDF invalide."));
          return;
        }

        const record = message as Record<string, unknown>;
        const layout = record.layout as NativePdfLayout | undefined;
        if (record.ok === true && layout && typeof layout.text === "string" && Array.isArray(layout.positions)) {
          resolve(layout);
          return;
        }

        const errorMessage =
          typeof record.error === "string" && record.error.trim().length > 0
            ? record.error
            : "Impossible de parser le PDF.";
        reject(
          record.kind === "budget"
            ? budgetError(errorMessage)
            : new Error(errorMessage)
        );
      });
    });

    worker.once("error", (error: Error) => {
      settle(() => {
        reject(error);
      });
    });

    worker.once("exit", (code) => {
      if (settled) {
        return;
      }
      settle(() => {
        reject(
          new Error(
            code === 0
              ? "Le worker PDF s'est arrete sans résultat."
              : `Le worker PDF s'est arrete avec le code ${code}.`
          )
        );
      });
    });
  });
}

async function extractLayoutTextFromPdfWithPdfJs(file: File) {
  return runPdfJsWorkerWithDeadline(await file.arrayBuffer());
}

type PdftotextRunner = (
  executable: string,
  args: string[],
  options: {
    encoding: "utf8";
    maxBuffer: number;
    timeout: number;
    windowsHide: true;
  }
) => Promise<{ stdout: string | Buffer }>;

const runPdftotext: PdftotextRunner = async (executable, args, options) => {
  const result = await execFileAsync(executable, args, options);
  return { stdout: result.stdout };
};

function isChildProcessOutputOverflow(error: unknown) {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
  );
}

async function extractLayoutTextFromPdfWithPdftotext(
  file: File,
  runner: PdftotextRunner = runPdftotext
) {
  const tempDir = await mkdtemp(join(tmpdir(), "timax-tabular-pdf-"));
  const pdfPath = join(tempDir, "input.pdf");

  try {
    await writeFile(pdfPath, Buffer.from(await file.arrayBuffer()));
    let result: { stdout: string | Buffer };
    try {
      result = await runner(
        "pdftotext",
        [
        "-f",
        "1",
        "-l",
        String(PDF_EXTRACTION_MAX_PAGES),
        "-layout",
        "-enc",
        "UTF-8",
        pdfPath,
          "-",
        ],
        {
          encoding: "utf8",
          maxBuffer: PDF_EXTRACTION_MAX_LAYOUT_BYTES,
          timeout: PDF_EXTRACTION_TIMEOUT_MS,
          windowsHide: true,
        }
      );
    } catch (error) {
      if (isChildProcessOutputOverflow(error)) {
        throw budgetError("Le texte extrait du PDF depasse la limite autorisee.");
      }
      throw error;
    }

    const layoutText = typeof result.stdout === "string"
      ? result.stdout
      : result.stdout.toString("utf8");
    if (Buffer.byteLength(layoutText, "utf8") > PDF_EXTRACTION_MAX_LAYOUT_BYTES) {
      throw budgetError("Le texte extrait du PDF depasse la limite autorisee.");
    }
    // Poppler terminates the last physical page with a form feed; PDF.js only separates pages.
    const text = layoutText.replace(/\f$/u, "");
    let breaks = 0;
    for (const char of text) {
      if ((char === "\n" || char === "\f") && ++breaks > PDF_EXTRACTION_MAX_TOTAL_ITEMS) {
        throw budgetError("Le PDF dépasse le nombre maximal de lignes de mise en page.");
      }
    }
    const positions = splitLayoutPages(text).map(page => page.split("\n").map(line => {
      // Poppler's -layout columns share one fixed-width ruler on the page. Tab/pipe
      // output has no independent ruler from which to prove an amount's position.
      if (line.length > PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS || line.includes("\t") || line.includes("|")) return null;
      const cells = Array.from(line.matchAll(/\S+(?: \S+)*/gu), match =>
        [match.index, match.index + match[0].length] as CellBounds);
      return cells.length >= 1 && cells.length <= 128 ? cells : null;
    }));
    return { text, positions };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

type PdfLayoutExtractor = (file: File) => Promise<PdfLayout>;

async function extractLayoutTextFromPdf(
  file: File,
  pdfJsExtractor: PdfLayoutExtractor = extractLayoutTextFromPdfWithPdfJs,
  pdftotextExtractor: PdfLayoutExtractor = extractLayoutTextFromPdfWithPdftotext
) {
  try {
    return await pdfJsExtractor(file);
  } catch (pdfJsError) {
    if (pdfJsError instanceof PdfExtractionBudgetError) {
      throw pdfJsError;
    }

    try {
      return await pdftotextExtractor(file);
    } catch (fallbackError) {
      if (fallbackError instanceof PdfExtractionBudgetError) {
        throw fallbackError;
      }
      throw pdfJsError;
    }
  }
}

function detectLayout(layout: PdfLayout) {
  const pages = splitLayoutPages(typeof layout === "string" ? layout : layout.text);
  return {
    pageCount: pages.length,
    tables: pages.flatMap((page, index) => detectTablesOnPage(page, index + 1,
      typeof layout === "string" ? undefined : layout.positions[index])),
  };
}

export function detectTabularPdfTablesFromLayout(layout: PdfLayout) {
  return detectLayout(layout).tables;
}

/** Text and positions from a single bounded reading. The layout fallback has no positions. */
export async function extractTabularPdfSource(file: File) {
  try {
    return await extractLayoutTextFromPdf(file);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Extraction PDF tabulaire indisponible.";
    throw new Error(
      `Impossible d'analyser le PDF tabulaire. ${message}`,
      { cause: error },
    );
  }
}

export function positionedTabularPdfPages(layout: PdfLayout) {
  if (typeof layout === "string") return [];
  return splitLayoutPages(layout.text).map((page, index) => page.split("\n").map((text, line) => ({
    cells: splitColumns(text), bounds: layout.positions[index]?.[line] ?? null,
  })));
}

export async function extractTabularPdfLayoutFromFile(file: File) {
  return detectLayout(await extractTabularPdfSource(file));
}

export async function extractTabularPdfTablesFromFile(file: File) {
  return (await extractTabularPdfLayoutFromFile(file)).tables;
}

export const __testing__ = {
  buildPageLayoutText,
  extractLayoutTextFromPdf,
  extractLayoutTextFromPdfWithPdftotext,
  getPdfJsModuleUrl,
  runPdfJsWorkerWithDeadline,
  waitWithinDeadline,
  PDF_EXTRACTION_MAX_LAYOUT_BYTES,
  PDF_EXTRACTION_MAX_ITEMS_PER_PAGE,
  PDF_EXTRACTION_MAX_RAW_ITEM_CHARS,
  PDF_EXTRACTION_MAX_RENDERED_LINE_CHARS,
  PDF_EXTRACTION_TIMEOUT_MS,
};
