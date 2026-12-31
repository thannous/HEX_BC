import { Workbook } from "exceljs";
import * as XLSX from "xlsx";

import { resolveHeaderRowIndex } from "../lib/imports/header-row";
import type { ParseWorkerRequest, ParseWorkerResponse } from "../lib/imports/parse-worker-messages";
import { attachImportRowStructure } from "../lib/imports/payload";
import { convertPercentFormattedCells } from "../lib/imports/percent-cells";
import { resolveSheetMatrixOrigin } from "../lib/imports/sheet-matrix-origin";
import { selectDpgfSheetIndex } from "../lib/imports/sheet-selection";
import {
  buildHeaders,
  hasNonReservedValue,
  normalizeCellValue,
  type NormalizedImportRow,
} from "../lib/imports/tabular-normalization";

type ParsedImportRow = NormalizedImportRow;

type ParsedWorkbookRowStyle = {
  sourceRowNumber: number;
  boldColumnIndexes: number[];
  mergedColumnIndexes: number[];
  outlineLevel: number | null;
};

async function extractRowStyles(
  buffer: ArrayBuffer,
  sheetName: string,
  valueSheet: XLSX.WorkSheet,
  matrix: unknown[][]
): Promise<ParsedWorkbookRowStyle[]> {
  const fallback = Array.from({ length: matrix.length }, (_, index) => ({
    sourceRowNumber: index + 1,
    boldColumnIndexes: [],
    mergedColumnIndexes: [],
    outlineLevel: null,
  }));

  try {
    const styleWorkbook = new Workbook();
    await styleWorkbook.xlsx.load(buffer as never);
    const styleSheet =
      styleWorkbook.getWorksheet(sheetName) ?? styleWorkbook.worksheets[0];
    if (!styleSheet) return fallback;

    const origin = resolveSheetMatrixOrigin(valueSheet);
    // The matrix's own columns, the only ones a header keeps: ExcelJS creates every cell it is asked
    // for, so reading further would widen each row the next one reads.
    const matrixWidth = matrix.reduce(
      (width, row) => Math.max(width, Array.isArray(row) ? row.length : 0),
      0
    );
    return fallback.map((entry, rowIndex) => {
      const styleRow = styleSheet.getRow(origin.row + rowIndex);
      const boldColumnIndexes: number[] = [];
      const mergedColumnIndexes: number[] = [];

      for (let columnIndex = 0; columnIndex < matrixWidth; columnIndex += 1) {
        const cell = styleRow.getCell(origin.column + columnIndex);
        if (cell.font?.bold === true) boldColumnIndexes.push(columnIndex);
        if (cell.isMerged) mergedColumnIndexes.push(columnIndex);
      }

      const outlineLevel = styleRow.outlineLevel;
      return {
        sourceRowNumber: entry.sourceRowNumber,
        boldColumnIndexes,
        mergedColumnIndexes,
        outlineLevel:
          typeof outlineLevel === "number" && Number.isInteger(outlineLevel) && outlineLevel > 0
            ? outlineLevel
            : null,
      };
    });
  } catch {
    return fallback;
  }
}

function toImportRows(
  matrix: unknown[][],
  sheetName: string,
  rowStyles: ParsedWorkbookRowStyle[],
  headerRowNumber?: number | null
): ParsedImportRow[] {
  if (matrix.length === 0) return [];

  const columnCount = matrix.reduce(
    (max, row) => Math.max(max, Array.isArray(row) ? row.length : 0),
    0
  );
  const headerRowIndex = resolveHeaderRowIndex(matrix, { headerRowNumber });
  const rawHeaderRow = Array.isArray(matrix[headerRowIndex])
    ? matrix[headerRowIndex]
    : [];
  const headers = buildHeaders(rawHeaderRow, columnCount);

  const rows: ParsedImportRow[] = [];
  for (
    let sourceIndex = headerRowIndex + 1;
    sourceIndex < matrix.length;
    sourceIndex += 1
  ) {
    const sourceRow = Array.isArray(matrix[sourceIndex]) ? matrix[sourceIndex] : [];
    const row: ParsedImportRow = {};

    headers.forEach((header, columnIndex) => {
      row[header] = normalizeCellValue(sourceRow[columnIndex]);
    });

    if (!hasNonReservedValue(row)) continue;

    const rowStyle = rowStyles[sourceIndex];
    rows.push(
      attachImportRowStructure(row, {
        sheet_name: sheetName,
        source_row_number: rowStyle?.sourceRowNumber ?? sourceIndex + 1,
        bold_columns: (rowStyle?.boldColumnIndexes ?? []).flatMap(
          (index) => headers[index] ?? []
        ),
        merged_columns: (rowStyle?.mergedColumnIndexes ?? []).flatMap(
          (index) => headers[index] ?? []
        ),
        outline_level: rowStyle?.outlineLevel ?? null,
        column_order: headers,
      })
    );
  }

  return rows;
}

export async function parseWorkbook(
  buffer: ArrayBuffer,
  headerRowNumber?: number | null
): Promise<ParsedImportRow[]> {
  return (await parseWorkbookWithOrigin(buffer, headerRowNumber)).rows;
}

/**
 * The rows and the worksheet row where the table read starts: a row's `source_row_number` counts from there (the
 * table's row), and `sheetFirstRow + source_row_number - 1` is the row Excel shows.
 */
export async function parseWorkbookWithOrigin(
  buffer: ArrayBuffer,
  headerRowNumber?: number | null
): Promise<{ rows: ParsedImportRow[]; sheetFirstRow: number | null }> {
  const workbook = XLSX.read(buffer, {
    type: "array",
    raw: true,
    cellDates: false,
    // Number formats (`z`) tell a percent-formatted cell from a plain number (2.3 review).
    cellNF: true,
  });

  const sheetMatrices = workbook.SheetNames.map((sheetName) => {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) return [];

    convertPercentFormattedCells(sheet);
    return XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: null,
      blankrows: true,
      raw: true,
    }) as unknown[][];
  });
  const selectedSheetIndex = selectDpgfSheetIndex(
    workbook.SheetNames,
    sheetMatrices
  );
  const selectedSheetName = workbook.SheetNames[selectedSheetIndex];
  const matrix = sheetMatrices[selectedSheetIndex];
  const selectedSheet = selectedSheetName ? workbook.Sheets[selectedSheetName] : undefined;
  if (!selectedSheetName || !matrix || !selectedSheet) return { rows: [], sheetFirstRow: null };

  const rowStyles = await extractRowStyles(buffer, selectedSheetName, selectedSheet, matrix);

  return {
    rows: toImportRows(matrix, selectedSheetName, rowStyles, headerRowNumber),
    sheetFirstRow: resolveSheetMatrixOrigin(selectedSheet).row,
  };
}

function postResponse(response: ParseWorkerResponse<ParsedImportRow>) {
  self.postMessage(response);
}

if (typeof self !== "undefined") {
  self.onmessage = async (event: MessageEvent<ParseWorkerRequest>) => {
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
      const { rows, sheetFirstRow } = await parseWorkbookWithOrigin(payload.buffer, payload.headerRowNumber ?? null);
      postResponse({
        requestId,
        ok: true,
        rows,
        sheetFirstRow,
      });
    } catch (error) {
      postResponse({
        requestId,
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "Le parsing XLSX a echoue dans le worker.",
      });
    }
  };
}
