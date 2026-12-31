import type { PastHeadings, TextFileEncoding } from "@/lib/text/delimited";

/** What the import hook and its two workers (CSV, workbook) send each other. */
export type ParseWorkerRequest = {
  requestId: string;
  buffer: ArrayBuffer;
  headerRowNumber?: number | null;
};

export type ParsedImportRow = Record<string, string | number | boolean | null>;

/** A row of a workbook also carries its place and its styles, under a reserved key. */
export type ParsedFile<Row = ParsedImportRow> = {
  rows: Row[];
  rowLineNumbers?: number[];
  /** Of a CSV: the lines whose values may stand under another heading. */
  pastHeadings?: PastHeadings;
  detectedEncoding?: TextFileEncoding;
  /** Of a workbook: the worksheet row where the table read starts (its row 1), as Excel numbers it. */
  sheetFirstRow?: number | null;
};

export type ParseWorkerResponse<Row = ParsedImportRow> =
  | ({ requestId: string; ok: true } & ParsedFile<Row>)
  | {
    requestId: string;
    ok: false;
    error: string;
    /** The row whose quote is never closed: no other reader would read the file better. */
    openQuoteRow?: number;
  };
