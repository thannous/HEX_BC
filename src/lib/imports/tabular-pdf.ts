import {
  attachImportRowProvenance,
  isImportReservedKey,
  type ImportRowProvenance,
} from "@/lib/imports/payload";
import { dpgfColumnRole, isDpgfHeading } from "./dpgf-column-role";
import type { ReviewedDpgfZone } from "./pdf-zone-contract";
import type { NormalizedImportRow } from "@/lib/imports/parser";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";

type JsonRecord = Record<string, unknown>;

export type TabularPdfReviewState =
  | "light_validation"
  | "reinforced_validation"
  | "manual_required";

export type TabularPdfTableDecision = "approve" | "review" | "reject";

export type TabularPdfTableIssueCode =
  | "missing_headers"
  | "duplicate_headers"
  | "empty_table"
  | "sparse_rows"
  | "row_width_mismatch"
  | "unlocated_price"
  | "no_dpgf_heading";

export type TabularPdfTableIssue = {
  code: TabularPdfTableIssueCode;
  severity: "warning" | "error";
  message: string;
};

export type TabularPdfReviewTable = {
  source_page: number;
  table_index: number;
  title: string | null;
  headers: string[];
  row_count: number;
  sample_rows: string[][];
  decision: TabularPdfTableDecision;
  issues: TabularPdfTableIssue[];
};

export type TabularPdfImportReview = {
  review_state: TabularPdfReviewState;
  import_filename: string | null;
  source_file_name: string | null;
  source_document_id: string | null;
  summary: {
    total_tables: number;
    approvable_tables: number;
    rejected_tables: number;
    total_rows: number;
    approvable_rows: number;
  };
  suggested_approved_tables: Array<{
    sourcePage: number;
    tableIndex: number;
  }>;
  tables: TabularPdfReviewTable[];
};

export type TabularPdfDetectedRow = {
  row_index: number;
  cells: string[];
  position_uncertain?: true;
};

export type TabularPdfDetectedTable = {
  source_page: number;
  table_index: number;
  title: string | null;
  headers: string[];
  rows: TabularPdfDetectedRow[];
};

type TabularPdfDefaults = {
  source_file_name: string | null;
  source_document_id: string | null;
};
export function parseInteger(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isInteger(parsed)) {
      return parsed;
    }
  }

  return null;
}

function parsePositiveInteger(value: unknown, fieldPath: string, minimum = 1) {
  const parsed = parseInteger(value);
  if (parsed === null || parsed < minimum) {
    const comparator = minimum === 0 ? ">= 0" : ">= 1";
    throw new Error(`${fieldPath} invalide. Utiliser un entier ${comparator}.`);
  }

  return parsed;
}

function normalizeHeader(value: unknown): string {
  if (typeof value !== "string") {
    if (value === null || value === undefined) {
      return "";
    }
    return String(value).trim();
  }

  return value.trim();
}

function normalizeCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value.trim();
  }
  return String(value).trim();
}

function dedupeHeaders(headers: string[]) {
  const names = headers.map((header, index) => header.trim() || `column_${index + 1}`);
  const originalNames = new Set(names);
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();
  return names.map(base => {
    let name = base;
    if (used.has(name) || isImportReservedKey(name)) {
      let suffix = nextSuffix.get(base) ?? 2;
      do {
        name = `${base}_${suffix++}`;
      } while (used.has(name) || originalNames.has(name));
      nextSuffix.set(base, suffix);
    }
    used.add(name);
    return name;
  });
}

function normalizeRowCellValue(value: string | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }

  return value.length > 0 ? value : null;
}

function hasNonNullValue(row: NormalizedImportRow) {
  return Object.values(row).some((value) => value !== null);
}

function buildApprovedTableKey(sourcePage: number, tableIndex: number) {
  return `${sourcePage}:${tableIndex}`;
}

function parseProvenanceDefaults(input: JsonRecord): TabularPdfDefaults {
  const validation = asRecord(input.validation);
  const nested = asRecord(
    input.provenanceDefaults ??
      input.provenance_defaults ??
      validation?.provenanceDefaults ??
      validation?.provenance_defaults
  );

  return {
    source_file_name:
      toNonEmptyString(
        nested?.sourceFileName ??
          nested?.source_file_name ??
          input.sourceFileName ??
          input.source_file_name
      ) ?? null,
    source_document_id:
      toNonEmptyString(
        nested?.sourceDocumentId ??
          nested?.source_document_id ??
          input.sourceDocumentId ??
          input.source_document_id
      ) ?? null,
  };
}

function parseTableRows(rows: unknown[], tableIndex: number): TabularPdfDetectedRow[] {
  return rows.map((row, rowIndex) => {
    const record = asRecord(row);
    if (!record) {
      throw new Error(
        `tables[${tableIndex}].rows[${rowIndex}] invalide. Utiliser un objet { cells }.`
      );
    }

    const cells = Array.isArray(record.cells)
      ? record.cells.map(normalizeCell)
      : null;

    if (!cells) {
      throw new Error(
        `tables[${tableIndex}].rows[${rowIndex}].cells invalide. Utiliser un tableau.`
      );
    }

    return {
      row_index: parsePositiveInteger(
        record.row_index ?? record.rowIndex ?? rowIndex,
        `tables[${tableIndex}].rows[${rowIndex}].row_index`,
        0
      ),
      cells,
      ...(record.position_uncertain === true && { position_uncertain: true as const }),
    };
  });
}

function parseDetectedTables(value: unknown): TabularPdfDetectedTable[] {
  const tables = Array.isArray(value) ? value : null;
  if (!tables) {
    throw new Error("tables est requis pour un DPGF PDF tabulaire.");
  }

  return tables.map((table, tableIndex) => {
    const record = asRecord(table);
    if (!record) {
      throw new Error(
        `tables[${tableIndex}] invalide. Utiliser un objet { page, headers, rows }.`
      );
    }

    const headers = Array.isArray(record.headers)
      ? record.headers.map(normalizeHeader)
      : null;
    const rows = Array.isArray(record.rows)
      ? parseTableRows(record.rows, tableIndex)
      : null;

    if (!headers) {
      throw new Error(
        `tables[${tableIndex}].headers invalide. Utiliser un tableau.`
      );
    }

    if (!rows) {
      throw new Error(`tables[${tableIndex}].rows invalide. Utiliser un tableau.`);
    }

    return {
      source_page: parsePositiveInteger(
        record.page ?? record.sourcePage ?? record.source_page,
        `tables[${tableIndex}].page`
      ),
      table_index: parsePositiveInteger(
        record.table_index ?? record.tableIndex ?? tableIndex,
        `tables[${tableIndex}].tableIndex`,
        0
      ),
      title: toNonEmptyString(record.title),
      headers,
      rows,
    };
  });
}

/**
 * The reader takes any run of lines with wide gaps for a table: a table of contents, a bulleted list, the lines of a
 * DPGF table cut off from their heading. Only a table whose first line is a DPGF heading is proposed; the others stay
 * listed for the member to tick, with this note.
 */
const NO_DPGF_HEADING: TabularPdfTableIssue = {
  code: "no_dpgf_heading",
  severity: "warning",
  message: "Aucun en-tête de DPGF reconnu (désignation avec quantité, prix unitaire ou total) : tableau non proposé. Cochez-le s’il fait partie du DPGF, ou utilisez « Lire une zone du PDF ».",
};

function summarizeTableIssues(table: TabularPdfDetectedTable): TabularPdfTableIssue[] {
  const issues = readingIssues(table);
  // A rejected table cannot be ticked: its own reason is enough.
  return isDpgfHeading(table.headers) || issues.some((issue) => issue.severity === "error") ? issues : [NO_DPGF_HEADING, ...issues];
}

function readingIssues(table: TabularPdfDetectedTable): TabularPdfTableIssue[] {
  const issues: TabularPdfTableIssue[] = [];
  const nonEmptyHeaders = table.headers.filter((header) => header.length > 0);

  if (nonEmptyHeaders.length < 2) {
    issues.push({
      code: "missing_headers",
      severity: "error",
      message: "Le tableau doit exposer au moins deux colonnes détectées.",
    });
  }

  const normalizedHeaders = nonEmptyHeaders.map((header) => header.toLowerCase());
  const duplicateHeaders = normalizedHeaders.length !== new Set(normalizedHeaders).size;
  if (duplicateHeaders) {
    issues.push({
      code: "duplicate_headers",
      severity: "warning",
      message: "Des en-têtes en double seront dédoublonnés avant le mapping.",
    });
  }

  if (table.rows.length === 0) {
    issues.push({
      code: "empty_table",
      severity: "error",
      message: "Le tableau détecté ne contient aucune ligne exploitable.",
    });
    return issues;
  }

  let sparseRowCount = 0;
  let mismatchedWidthCount = 0;

  table.rows.forEach((row) => {
    const nonEmptyCells = row.cells.filter((cell) => cell.length > 0).length;
    if (nonEmptyCells < 2) {
      sparseRowCount += 1;
    }

    if (table.headers.length > 0 && row.cells.length !== table.headers.length) {
      mismatchedWidthCount += 1;
    }
  });

  if (sparseRowCount === table.rows.length) {
    issues.push({
      code: "empty_table",
      severity: "error",
      message: "Les lignes détectées sont trop vides pour converger proprement vers le mapping.",
    });
  } else if (sparseRowCount > 0) {
    issues.push({
      code: "sparse_rows",
      severity: "warning",
      message: "Certaines lignes sont partielles et devront être revues avant validation.",
    });
  }

  if (mismatchedWidthCount > 0 || table.rows.some(row => row.position_uncertain)) {
    const hasQuantityOrPrice = table.headers.some(header => {
      const role = dpgfColumnRole(header);
      return role === "quantity" || role === "unit-price" || role === "total";
    });
    const lostPosition = table.rows.some(({ cells, position_uncertain }) =>
      position_uncertain || (cells.length < table.headers.length && cells.some(cell =>
        cell.trim().length > 0 && (hasQuantityOrPrice || /\d/.test(cell)))));
    if (lostPosition) {
      issues.push({
        code: "unlocated_price",
        severity: "error",
        message: "La position de certaines cellules chiffrées est incertaine. Utilisez « Lire une zone du PDF » pour vérifier la position des quantités et des montants.",
      });
      return issues;
    }
    issues.push({
      code: "row_width_mismatch",
      severity: "warning",
      message: "Le nombre de cellules varie selon les lignes de ce tableau.",
    });
  }

  return issues;
}

function decisionFromIssues(issues: TabularPdfTableIssue[]): TabularPdfTableDecision {
  if (issues.some((issue) => issue.severity === "error")) {
    return "reject";
  }

  if (issues.length > 0) {
    return "review";
  }

  return "approve";
}

export function buildTabularPdfImportReview(
  body: unknown
): TabularPdfImportReview {
  const input = asRecord(body);
  if (!input) {
    throw new Error("Payload JSON invalide.");
  }

  const defaults = parseProvenanceDefaults(input);
  const tables = parseDetectedTables(input.tables);

  const reviewedTables = tables.map<TabularPdfReviewTable>((table) => {
    const issues = summarizeTableIssues(table);

    return {
      source_page: table.source_page,
      table_index: table.table_index,
      title: table.title,
      headers: table.headers,
      row_count: table.rows.length,
      sample_rows: issues.some(issue => issue.code === "unlocated_price")
        ? [] : table.rows.slice(0, 3).map((row) => row.cells),
      decision: decisionFromIssues(issues),
      issues,
    };
  });

  // Proposed: readable, and under a DPGF heading. A table left to tick is neither proposed nor rejected.
  const approvableTables = reviewedTables.filter((table) =>
    table.decision !== "reject" && !table.issues.some((issue) => issue.code === NO_DPGF_HEADING.code));
  const suggestedApprovedTables = approvableTables.map((table) => ({
    sourcePage: table.source_page,
    tableIndex: table.table_index,
  }));
  const approvableRows = approvableTables.reduce((sum, table) => sum + table.row_count, 0);
  const totalRows = reviewedTables.reduce((sum, table) => sum + table.row_count, 0);
  const rejectedTables = reviewedTables.filter((table) => table.decision === "reject").length;

  let reviewState: TabularPdfReviewState = "manual_required";
  if (approvableTables.length > 0) {
    reviewState =
      approvableTables.length < reviewedTables.length || approvableTables.some((table) => table.decision === "review")
      ? "reinforced_validation"
      : "light_validation";
  }

  return {
    review_state: reviewState,
    import_filename: defaults.source_file_name,
    source_file_name: defaults.source_file_name,
    source_document_id: defaults.source_document_id,
    summary: {
      total_tables: reviewedTables.length,
      approvable_tables: approvableTables.length,
      rejected_tables: rejectedTables,
      total_rows: totalRows,
      approvable_rows: approvableRows,
    },
    suggested_approved_tables: suggestedApprovedTables,
    tables: reviewedTables,
  };
}

function buildRowObjectFromTableRow(
  headers: string[],
  cells: string[]
): NormalizedImportRow {
  const columnCount = Math.max(headers.length, cells.length);
  const normalizedHeaders = Array.from({ length: columnCount }, (_, index) => headers[index] ?? "");
  const dedupedHeaders = dedupeHeaders(normalizedHeaders);
  const record: NormalizedImportRow = Object.create(null);

  dedupedHeaders.forEach((header, index) => {
    record[header] = normalizeRowCellValue(cells[index]);
  });

  return record;
}

export function buildApprovedTabularPdfRows(input: {
  body: JsonRecord;
  approvedTables: Set<string>;
  reviewedRegions?: {
    byTable: ReadonlyMap<string, ReviewedDpgfZone>;
    sourceSha256: string;
  };
}): NormalizedImportRow[] {
  const defaults = parseProvenanceDefaults(input.body);
  const tables = parseDetectedTables(input.body.tables);
  const review = buildTabularPdfImportReview(input.body);
  const decisionByKey = new Map(
    review.tables.map((table) => [
      buildApprovedTableKey(table.source_page, table.table_index),
      table.decision,
    ])
  );

  const normalizedRows: NormalizedImportRow[] = [];

  tables.forEach((table) => {
    const key = buildApprovedTableKey(table.source_page, table.table_index);
    if (!input.approvedTables.has(key)) {
      return;
    }

    const decision = decisionByKey.get(key) ?? "reject";
    if (decision === "reject") {
      throw new Error(
        `Le tableau PDF ${key} est trop degrade pour converger vers le pipeline canonique.`
      );
    }

    table.rows.forEach((row) => {
      const normalizedRow = buildRowObjectFromTableRow(table.headers, row.cells);
      if (!hasNonNullValue(normalizedRow)) {
        return;
      }

      const provenance: ImportRowProvenance = {
        source_page: table.source_page,
        table_index: table.table_index,
        source_file_name: defaults.source_file_name,
        source_document_id: defaults.source_document_id,
      };

      const zone = input.reviewedRegions?.byTable.get(key);
      const review = zone && input.reviewedRegions ? {
        origin: "user_reviewed_region",
        reading_method: zone.method,
        box: zone.box,
        source_sha256: input.reviewedRegions.sourceSha256,
      } : {};
      normalizedRows.push(attachImportRowProvenance(normalizedRow, { ...provenance, ...review }));
    });
  });

  if (normalizedRows.length === 0) {
    throw new Error(
      "Aucune ligne exploitable n'a été retenue après validation des tableaux PDF."
    );
  }

  return normalizedRows;
}
