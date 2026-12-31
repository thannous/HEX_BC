import { resolveHeaderRowIndex } from "../lib/imports/header-row";
import type { ParsedImportRow, ParseWorkerRequest, ParseWorkerResponse } from "../lib/imports/parse-worker-messages";
import {
  countSeparators, decodeTextFile, OpenQuoteError, rowsPastHeadings, shiftedRows, splitDelimited, titledColumns, type PastHeadings,
} from "../lib/text/delimited";

const CANDIDATE_DELIMITERS = [",", ";", "\t", "|"];

function sanitizeHeader(value: string, index: number): string {
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : `col_${index + 1}`;
}

function buildHeaders(rawHeaders: string[]): string[] {
  const collisionCount = new Map<string, number>();

  return rawHeaders.map((value, index) => {
    const base = sanitizeHeader(value, index);
    const nextCount = (collisionCount.get(base) ?? 0) + 1;
    collisionCount.set(base, nextCount);
    return nextCount === 1 ? base : `${base}_${nextCount}`;
  });
}

function isEmptyRow(row: string[]): boolean {
  return row.every((cell) => cell.trim().length === 0);
}

function detectDelimiter(text: string): string {
  const [counts = []] = countSeparators(text, CANDIDATE_DELIMITERS, 1);
  return CANDIDATE_DELIMITERS[counts.indexOf(Math.max(...counts))] ?? ",";
}

function toImportRows(
  matrix: string[][],
  headerRowNumber?: number | null
): { rows: ParsedImportRow[]; rowLineNumbers: number[]; pastHeadings: PastHeadings } {
  if (matrix.length === 0) {
    return {
      rows: [],
      rowLineNumbers: [],
      pastHeadings: { lines: [], shiftedLines: [], firstColumn: 1 },
    };
  }

  const headerIndex = resolveHeaderRowIndex(matrix, { headerRowNumber });
  const headers = buildHeaders(matrix[headerIndex] ?? []);
  const rows: ParsedImportRow[] = [];
  const rowLineNumbers: number[] = [];

  for (let rowIndex = headerIndex + 1; rowIndex < matrix.length; rowIndex += 1) {
    const sourceRow = matrix[rowIndex] ?? [];
    if (isEmptyRow(sourceRow)) continue;

    const row: ParsedImportRow = {};
    const maxLength = Math.max(headers.length, sourceRow.length);

    for (let cellIndex = 0; cellIndex < maxLength; cellIndex += 1) {
      const key = headers[cellIndex] ?? `col_${cellIndex + 1}`;
      row[key] = (sourceRow[cellIndex] ?? "").trim();
    }

    rows.push(row);
    rowLineNumbers.push(rowIndex + 1);
  }

  const past = rowsPastHeadings(matrix, headerIndex);
  return {
    rows,
    rowLineNumbers,
    pastHeadings: {
      lines: [...past].map((index) => index + 1),
      shiftedLines: [...shiftedRows(matrix, headerIndex, past)].map((index) => index + 1),
      firstColumn: titledColumns(matrix[headerIndex]) + 1,
    },
  };
}

function postResponse(response: ParseWorkerResponse) {
  self.postMessage(response);
}

if (typeof self !== "undefined") {
  self.onmessage = (event: MessageEvent<ParseWorkerRequest>) => {
    const payload = event.data;
    const requestId = payload?.requestId;

    if (!requestId || !(payload.buffer instanceof ArrayBuffer)) {
      postResponse({
        requestId: requestId ?? "unknown",
        ok: false,
        error: "Requete worker invalide.",
      });
      return;
    }

    try {
      const { text, encoding: detectedEncoding } = decodeTextFile(payload.buffer);
      const { rows: matrix } = splitDelimited(text, detectDelimiter(text));
      const parsed = toImportRows(matrix, payload.headerRowNumber ?? null);

      postResponse({
        requestId,
        ok: true,
        rows: parsed.rows,
        rowLineNumbers: parsed.rowLineNumbers,
        pastHeadings: parsed.pastHeadings,
        detectedEncoding,
      });
    } catch (error) {
      postResponse({
        requestId,
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "Le parsing CSV a echoue dans le worker.",
        openQuoteRow: error instanceof OpenQuoteError ? error.row : undefined,
      });
    }
  };
}

export {};
