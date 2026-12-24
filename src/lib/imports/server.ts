import { createHash, randomUUID } from "crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import {
  readActiveTenantMembership,
  readAuthenticatedUser,
  type ActiveTenantMembership,
} from "@/lib/auth/tenant-context";
import { apiErrorFactories, type ApiErrorCode } from "@/lib/http/api-error";
import type { ApiSuccessResponse } from "@/lib/http/api-response";
import {
  mapPostgrestError,
  toErrorResponse as toSharedErrorResponse,
} from "@/lib/http/errors";
import type { Database } from "@/types/database";

import {
  detectImportSourceFormat,
  normalizeRowsFromJson,
  parseImportFile,
  type ImportSourceFormat,
  type NormalizedImportRow,
} from "./parser";
import {
  attachImportRowProvenance,
  IMPORT_ROW_PROVENANCE_KEY,
  type ImportRowProvenance,
} from "./payload";
import {
  buildApprovedTabularPdfRows,
  buildTabularPdfImportReview,
  parseInteger,
} from "./tabular-pdf";
import { extractTabularPdfLayoutFromFile, extractTabularPdfTablesFromFile } from "./tabular-pdf-extraction";
import { MAX_PDF_ZONE_REVIEW_BYTES, reviewedPdfSelectionSchema, type ReviewedPdfSelection } from "./pdf-zone-contract";
import { buildReviewedPdfRows } from "./reviewed-pdf-rows";
import { normalizeHeaderRowNumber } from "./header-row";
import { EMPTY_IMPORT_MESSAGE } from "./empty-import";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";
import { selectColumns } from "@/lib/supabase/select-columns";

const DPGF_IMPORTS_BUCKET = "dpgf-imports";
export const MAX_IMPORT_FILE_SIZE_BYTES = 50 * 1024 * 1024;
const IMPORT_ROWS_BATCH_SIZE = 5_000;

type Supabase = SupabaseClient<Database>;
/** What IMPORT_SELECT_COLUMNS reads of an import. */
type ImportRow = Omit<Database["public"]["Tables"]["dpgf_imports"]["Row"], "tenant_id" | "sheet_first_row">;
type ImportInsert = Database["public"]["Tables"]["dpgf_imports"]["Insert"];
type ImportUpdate = Database["public"]["Tables"]["dpgf_imports"]["Update"];
type JsonRecord = Record<string, unknown>;
type ImportSourceKind = "tabular" | "tabular_pdf";
type PersistedImportSourceFormat = ImportSourceFormat | "pdf";
type AuthenticatedContext = {
  supabase: Supabase;
  userId: string;
  tenantId: string;
  tenantRole: ActiveTenantMembership["role"];
  isTenantAdmin: boolean;
};

export type { ApiSuccessResponse } from "@/lib/http/api-response";

export type ListUserImportsOptions = {
  projectId?: string | null;
};

const IMPORT_SELECT_COLUMNS = selectColumns(
  "id",
  "created_at",
  "updated_at",
  "user_id",
  "filename",
  "source_format",
  "status",
  "row_count",
  "error_message",
  "parse_mode",
  "storage_path",
  "file_size_bytes",
  "project_id",
);

export class ImportsApiError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 500;
  readonly code: ApiErrorCode | string;
  readonly details?: unknown;

  constructor({
    status,
    code,
    message,
    details,
  }: {
    status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 500;
    code: ApiErrorCode | string;
    message: string;
    details?: unknown;
  }) {
    super(message);
    this.name = "ImportsApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

// These responses can carry renewed session cookies even on an auth error.
const importResponseHeaders = {
  "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
};

export function ok<T>(data: T, status: 200 | 201 = 200) {
  return NextResponse.json<ApiSuccessResponse<T>>(
    {
      ok: true,
      data,
    },
    { status, headers: importResponseHeaders }
  );
}

const importsErrors = apiErrorFactories((init) => new ImportsApiError(init));

export const { badRequest } = importsErrors;
const { unauthorized, forbidden, notFound, conflict, internalError } = importsErrors;

export function unsupportedMediaType(message: string, details?: unknown) {
  return new ImportsApiError({
    status: 415,
    code: "UNSUPPORTED_MEDIA_TYPE",
    message,
    details,
  });
}

function mapSupabaseError(error: PostgrestError, fallbackMessage: string): ImportsApiError {
  return mapPostgrestError(error, fallbackMessage, {
    forbidden,
    notFound,
    conflict,
    badRequest,
  });
}

export function toErrorResponse(error: unknown) {
  const response = toSharedErrorResponse(error, {
    isApiError: (value): value is ImportsApiError => value instanceof ImportsApiError,
    createInternalError: () => internalError(),
    unexpectedLogMessage: "Unexpected imports API error",
    detailsMode: "never",
    detailsLogScope: "imports",
  });
  for (const [name, value] of Object.entries(importResponseHeaders)) response.headers.set(name, value);
  return response;
}
function toSafeErrorMessage(error: unknown) {
  if (error instanceof ImportsApiError) {
    return error.message;
  }

  if (error instanceof Error) {
    return error.message;
  }

  return "Erreur inconnue.";
}
function sanitizeFilename(filename: string) {
  const normalized = filename
    .replace(/[\\/]+/g, "-")
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");

  return normalized.length > 0 ? normalized : "import";
}

function parseFileSizeBytes(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw badRequest("fileSizeBytes invalide.");
  }

  return Math.trunc(numeric);
}

function parseOptionalHeaderRowNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim().length === 0) return null;

  const parsed = normalizeHeaderRowNumber(value);
  if (parsed === null) {
    throw badRequest("headerRowNumber invalide. Utiliser un entier >= 1.");
  }

  return parsed;
}

function parseOptionalProjectId(value: unknown): string | null {
  if (value === null || value === undefined) return null;

  if (typeof value !== "string") {
    throw badRequest("projectId invalide. Utiliser un UUID.");
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) return null;

  const uuidRegex =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(trimmed)) {
    throw badRequest("projectId invalide. Utiliser un UUID.");
  }

  return trimmed;
}

/** A worksheet row (1 to 1 048 576, Excel's last), or nothing: a value out of range is dropped, never stored. */
function parseSheetFirstRow(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 1_048_576 ? value : null;
}

function normalizeSourceFormat(value: unknown, fallback: ImportSourceFormat): ImportSourceFormat {
  if (typeof value !== "string") return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "json" || normalized === "csv" || normalized === "xlsx") {
    return normalized;
  }

  return fallback;
}

function resolveSourceFormatInput(input: JsonRecord): ImportSourceFormat {
  const direct =
    input.sourceFormat ??
    input.source_format ??
    input.parser ??
    null;

  return normalizeSourceFormat(direct, "json");
}

function isTabularPdfRowEnvelope(value: unknown) {
  const record = asRecord(value);
  if (!record) {
    return false;
  }

  const cellsRecord = asRecord(record.cells ?? record.row ?? record.payload);
  if (!cellsRecord) {
    return false;
  }

  return (
    asRecord(record.provenance ?? record[IMPORT_ROW_PROVENANCE_KEY] ?? record.source) !== null
  );
}

function hasTabularPdfMarkers(input: JsonRecord, rows: unknown[]) {
  const validation = asRecord(input.validation);

  if (
    input.tables !== undefined ||
    input.detectedTables !== undefined ||
    input.approvedTables !== undefined ||
    input.approved_tables !== undefined ||
    input.provenanceDefaults !== undefined ||
    input.provenance_defaults !== undefined ||
    validation?.approvedTables !== undefined ||
    validation?.approved_tables !== undefined ||
    validation?.provenanceDefaults !== undefined ||
    validation?.provenance_defaults !== undefined
  ) {
    return true;
  }

  return rows.some((row) => isTabularPdfRowEnvelope(row));
}

function resolveSourceKindInput(input: JsonRecord, rows: unknown[]): ImportSourceKind {
  const direct = input.sourceKind ?? input.source_kind ?? null;
  if (direct !== null) {
    if (typeof direct !== "string") {
      throw badRequest("sourceKind invalide. Utiliser 'tabular' ou 'tabular_pdf'.");
    }

    const normalized = direct.trim().toLowerCase();
    if (normalized === "tabular" || normalized === "tabular_pdf") {
      return normalized;
    }

    throw badRequest("sourceKind invalide. Utiliser 'tabular' ou 'tabular_pdf'.");
  }

  if (hasTabularPdfMarkers(input, rows)) {
    throw badRequest("Le payload DPGF PDF doit définir sourceKind=\"tabular_pdf\".");
  }

  return "tabular";
}

function parsePositiveInteger(
  value: unknown,
  fieldPath: string,
  minimum = 1
) {
  const parsed = parseInteger(value);
  if (parsed === null || parsed < minimum) {
    const comparator = minimum === 0 ? ">= 0" : ">= 1";
    throw badRequest(`${fieldPath} invalide. Utiliser un entier ${comparator}.`);
  }

  return parsed;
}

function buildApprovedPdfTableKey(sourcePage: number, tableIndex: number) {
  return `${sourcePage}:${tableIndex}`;
}

function parseApprovedPdfTables(value: unknown) {
  const tables = Array.isArray(value) ? value : [];
  const approvedTables = new Set<string>();

  tables.forEach((entry, index) => {
    const record = asRecord(entry);
    if (!record) {
      throw badRequest(
        `validation.approvedTables[${index}] invalide. Utiliser un objet { sourcePage, tableIndex }.`
      );
    }

    const sourcePage = parsePositiveInteger(
      record.sourcePage ?? record.source_page ?? record.pageNumber ?? record.page_number,
      `validation.approvedTables[${index}].sourcePage`
    );
    const tableIndex = parsePositiveInteger(
      record.tableIndex ?? record.table_index,
      `validation.approvedTables[${index}].tableIndex`,
      0
    );

    approvedTables.add(buildApprovedPdfTableKey(sourcePage, tableIndex));
  });

  return approvedTables;
}

function parsePdfProvenanceDefaults(value: unknown) {
  const record = asRecord(value);
  return {
    source_file_name: toNonEmptyString(
      record?.sourceFileName ?? record?.source_file_name
    ),
    source_document_id: toNonEmptyString(
      record?.sourceDocumentId ?? record?.source_document_id
    ),
  };
}

function resolvePdfProvenanceDefaults(input: JsonRecord) {
  const validation = asRecord(input.validation);
  const nestedDefaults = parsePdfProvenanceDefaults(
    input.provenanceDefaults ??
      input.provenance_defaults ??
      validation?.provenanceDefaults ??
      validation?.provenance_defaults
  );
  const topLevelDefaults = parsePdfProvenanceDefaults({
    sourceFileName: input.sourceFileName ?? input.source_file_name,
    sourceDocumentId: input.sourceDocumentId ?? input.source_document_id,
  });

  return {
    source_file_name:
      nestedDefaults.source_file_name ?? topLevelDefaults.source_file_name ?? null,
    source_document_id:
      nestedDefaults.source_document_id ?? topLevelDefaults.source_document_id ?? null,
  };
}

function resolvePdfImportFilename(input: JsonRecord, rows: unknown[]) {
  const provenanceDefaults = resolvePdfProvenanceDefaults(input);

  if (provenanceDefaults.source_file_name) {
    return sanitizeFilename(provenanceDefaults.source_file_name);
  }

  for (const row of rows) {
    const rowRecord = asRecord(row);
    if (!rowRecord) {
      continue;
    }

    const provenance = asRecord(
      rowRecord.provenance ?? rowRecord[IMPORT_ROW_PROVENANCE_KEY] ?? rowRecord.source
    );
    const sourceFileName = toNonEmptyString(
      provenance?.sourceFileName ?? provenance?.source_file_name
    );
    if (sourceFileName) {
      return sanitizeFilename(sourceFileName);
    }
  }

  return null;
}

function resolveJsonImportRecordMetadata(
  input: JsonRecord,
  rows: unknown[],
  sourceKind: ImportSourceKind,
  fallback: {
    filename: string;
    sourceFormat: PersistedImportSourceFormat;
  }
): {
  filename: string;
  sourceFormat: PersistedImportSourceFormat;
} {
  if (sourceKind !== "tabular_pdf") {
    return fallback;
  }

  return {
    filename: resolvePdfImportFilename(input, rows) ?? fallback.filename,
    sourceFormat: "pdf",
  };
}

function parsePdfRowProvenance(
  value: unknown,
  rowIndex: number,
  defaults: {
    source_file_name: string | null;
    source_document_id: string | null;
  }
): ImportRowProvenance {
  const record = asRecord(value);
  if (!record) {
    throw badRequest(
      `rows[${rowIndex}].provenance invalide. Utiliser un objet { sourcePage, tableIndex }.`
    );
  }

  return {
    source_page: parsePositiveInteger(
      record.sourcePage ?? record.source_page ?? record.pageNumber ?? record.page_number,
      `rows[${rowIndex}].provenance.sourcePage`
    ),
    table_index: parsePositiveInteger(
      record.tableIndex ?? record.table_index,
      `rows[${rowIndex}].provenance.tableIndex`,
      0
    ),
    source_file_name:
      toNonEmptyString(record.sourceFileName ?? record.source_file_name) ??
      defaults.source_file_name ??
      null,
    source_document_id:
      toNonEmptyString(record.sourceDocumentId ?? record.source_document_id) ??
      defaults.source_document_id ??
      null,
  };
}

function normalizeJsonRowsFromInput(
  rows: unknown[],
  input: JsonRecord,
  sourceKind: ImportSourceKind
) {
  if (sourceKind !== "tabular_pdf") {
    return normalizeRowsFromJson(rows);
  }

  const validation = asRecord(input.validation);
  const approvedTables = parseApprovedPdfTables(
    validation?.approvedTables ??
      validation?.approved_tables ??
      input.approvedTables ??
      input.approved_tables
  );

  if (approvedTables.size === 0) {
    throw badRequest(
      "Le payload DPGF PDF doit inclure validation.approvedTables avec au moins un tableau retenu."
    );
  }

  const provenanceDefaults = resolvePdfProvenanceDefaults(input);

  const normalizedRows: NormalizedImportRow[] = [];

  rows.forEach((row, index) => {
    const rowRecord = asRecord(row);
    if (!rowRecord) {
      throw badRequest(`La ligne ${index + 1} n'est pas un objet JSON valide.`);
    }

    const cellsRecord = asRecord(rowRecord.cells ?? rowRecord.row ?? rowRecord.payload);
    if (!cellsRecord) {
      throw badRequest(
        `La ligne ${index + 1} du DPGF PDF doit fournir un objet cells distinct de la provenance.`
      );
    }

    const [normalizedCells] = normalizeRowsFromJson([cellsRecord]);
    if (!normalizedCells) {
      return;
    }

    const provenance = parsePdfRowProvenance(
      rowRecord.provenance ?? rowRecord[IMPORT_ROW_PROVENANCE_KEY] ?? rowRecord.source,
      index,
      provenanceDefaults
    );

    const approvedKey = buildApprovedPdfTableKey(
      provenance.source_page,
      provenance.table_index
    );
    if (!approvedTables.has(approvedKey)) {
      throw badRequest(
        `La ligne ${index + 1} référence un tableau PDF non approuve (${approvedKey}).`
      );
    }

    normalizedRows.push(attachImportRowProvenance(normalizedCells, provenance));
  });

  return normalizedRows;
}

function getUploadContentType(file: File) {
  const trimmedType = file.type ? file.type.trim() : "";
  return trimmedType.length > 0 ? trimmedType : undefined;
}

function isPdfImportFile(file: File) {
  const lowerName = file.name.toLowerCase();
  const lowerType = (file.type ?? "").toLowerCase();

  return lowerName.endsWith(".pdf") || lowerType.includes("pdf");
}

function toTabularPdfImportBody(input: {
  file: File;
  sourceDocumentId: string | null;
  tables: Awaited<ReturnType<typeof extractTabularPdfTablesFromFile>>;
}) {
  return {
    sourceFileName: input.file.name,
    sourceDocumentId: input.sourceDocumentId,
    tables: input.tables.map((table) => ({
      page: table.source_page,
      tableIndex: table.table_index,
      title: table.title,
      headers: table.headers,
      rows: table.rows.map((row) => ({
        rowIndex: row.row_index,
        cells: row.cells,
        ...(row.position_uncertain && { position_uncertain: true as const }),
      })),
    })),
  };
}

function buildSuggestedApprovedPdfTables(review: ReturnType<typeof buildTabularPdfImportReview>) {
  return new Set(
    review.suggested_approved_tables.map((table) =>
      buildApprovedPdfTableKey(table.sourcePage, table.tableIndex)
    )
  );
}

function buildStoragePath(userId: string, filename: string) {
  const safeFilename = sanitizeFilename(filename);
  return `${userId}/${new Date().toISOString().slice(0, 10)}/${randomUUID()}-${safeFilename}`;
}

function validateImportFile(file: File) {
  if (file.size <= 0) {
    throw badRequest("Le fichier est vide.");
  }

  if (file.size > MAX_IMPORT_FILE_SIZE_BYTES) {
    throw badRequest("Le fichier dépasse 50 Mo.");
  }
}

export async function requireTabularPdfReviewAccess() {
  await getAuthenticatedContext("route");
}

export async function validateTabularPdfReviewFile(file: File) {
  validateImportFile(file);

  if (!isPdfImportFile(file)) {
    throw unsupportedMediaType("Le fichier doit être un PDF.");
  }

  const header = await file.slice(0, 5).text();
  if (header !== "%PDF-") {
    throw unsupportedMediaType("Le fichier doit être un PDF valide.");
  }
}

async function getAuthenticatedContext(cookieMode?: "route"): Promise<AuthenticatedContext> {
  const { supabase, user, error: userError } = cookieMode
    ? await readAuthenticatedUser(cookieMode)
    : await readAuthenticatedUser();

  if (userError || !user) {
    throw unauthorized();
  }

  const { membership, error: membershipError } =
    await readActiveTenantMembership(supabase, user.id);

  if (membershipError) {
    throw mapSupabaseError(
      membershipError,
      "Impossible de charger le tenant courant."
    );
  }

  if (!membership) {
    throw forbidden("Aucun tenant actif pour cet utilisateur.");
  }

  return {
    supabase,
    userId: user.id,
    tenantId: membership.tenant_id,
    tenantRole: membership.role,
    isTenantAdmin: membership.role === "admin",
  };
}

function requireImportWriteRole(context: AuthenticatedContext) {
  if (context.tenantRole !== "admin" && context.tenantRole !== "engineer") {
    throw forbidden(
      "Seuls les ingénieurs et administrateurs peuvent créer ou modifier un import DPGF."
    );
  }
}

export async function requireImportWriteAccess(cookieMode?: "route") {
  const context = await getAuthenticatedContext(cookieMode);
  requireImportWriteRole(context);
  return context;
}

async function ensureProjectCanBeLinked(params: {
  supabase: Supabase;
  projectId: string | null;
  tenantId: string;
  userId: string;
  isTenantAdmin: boolean;
}) {
  const { supabase, projectId, tenantId, userId, isTenantAdmin } = params;
  if (!projectId) return;

  let projectQuery = supabase
    .from("estimate_projects")
    .select("id")
    .eq("id", projectId)
    .eq("tenant_id", tenantId)
    .eq("is_archived", false);

  if (!isTenantAdmin) {
    projectQuery = projectQuery.eq("user_id", userId);
  }

  const { data: project, error } = await projectQuery.maybeSingle();
  if (error) {
    throw mapSupabaseError(error, "Impossible de vérifier le projet cible.");
  }
  if (!project) {
    throw badRequest("Projet cible introuvable ou non autorisé.");
  }
}

async function createImportRecord(
  supabase: Supabase,
  payload: ImportInsert
): Promise<ImportRow> {
  const { data, error } = await supabase
    .from("dpgf_imports")
    .insert(payload)
    .select(IMPORT_SELECT_COLUMNS)
    .single();

  if (error) {
    throw mapSupabaseError(error, "Impossible de créer l'import.");
  }

  if (!data) {
    throw internalError("Impossible de créer l'import.");
  }

  return data;
}

async function updateImportRecord(
  supabase: Supabase,
  importId: string,
  payload: ImportUpdate,
  fallbackMessage: string
): Promise<ImportRow> {
  const { data, error } = await supabase
    .from("dpgf_imports")
    .update(payload)
    .eq("id", importId)
    .select(IMPORT_SELECT_COLUMNS)
    .single();

  if (error) {
    throw mapSupabaseError(error, fallbackMessage);
  }

  if (!data) {
    throw internalError(fallbackMessage);
  }

  return data;
}

async function markImportAsFailed(
  supabase: Supabase,
  importId: string,
  errorMessage: string
) {
  await supabase
    .from("dpgf_imports")
    .update({
      status: "failed",
      error_message: errorMessage.slice(0, 1000),
    })
    .eq("id", importId);
}

async function insertRawRows(
  supabase: Supabase,
  tenantId: string,
  importId: string,
  rows: NormalizedImportRow[]
) {
  for (let offset = 0; offset < rows.length; offset += IMPORT_ROWS_BATCH_SIZE) {
    // The import's right is checked once in the database, not once per row.
    const { error } = await supabase.rpc("write_dpgf_import_rows", {
      p_tenant_id: tenantId,
      p_import_id: importId,
      p_first_row_index: offset,
      p_payloads: rows.slice(offset, offset + IMPORT_ROWS_BATCH_SIZE),
    });
    if (error) {
      throw mapSupabaseError(error, "Impossible d'enregistrer les lignes importées.");
    }
  }
}

/** An import without lines would be completed with nothing to map: it is refused with its reason (N13). */
function requireImportRows(rows: readonly unknown[]) {
  if (rows.length === 0) throw badRequest(EMPTY_IMPORT_MESSAGE);
}

function formatUnexpectedImportError(error: unknown): ImportsApiError {
  if (error instanceof ImportsApiError) {
    return error;
  }

  if (error instanceof Error) {
    return badRequest(error.message);
  }

  return internalError();
}

export async function listUserImports(options?: ListUserImportsOptions) {
  const { supabase, userId, tenantId, isTenantAdmin } = await getAuthenticatedContext("route");
  const projectId = parseOptionalProjectId(options?.projectId ?? null);

  let query = supabase
    .from("dpgf_imports")
    .select(IMPORT_SELECT_COLUMNS)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false });

  if (!isTenantAdmin) {
    query = query.eq("user_id", userId);
  }

  if (projectId) {
    query = query.eq("project_id", projectId);
  }

  const { data, error } = await query;

  if (error) {
    throw mapSupabaseError(error, "Impossible de récupérer les imports.");
  }

  return data ?? [];
}

export async function createImportFromJsonBody(body: unknown, admittedContext?: AuthenticatedContext) {
  const input = asRecord(body);
  if (!input) {
    throw badRequest("Payload JSON invalide.");
  }

  const rawRowsInput = Array.isArray(input.rows) ? input.rows : null;
  const rawTablesInput = Array.isArray(input.tables) ? input.tables : null;
  if (!rawRowsInput && !rawTablesInput) {
    throw badRequest(
      "Le payload doit fournir rows ou tables pour converger vers le pipeline canonique."
    );
  }

  const filename = sanitizeFilename(
    toNonEmptyString(input.filename) ??
      toNonEmptyString(input.fileName) ??
      "import.json"
  );
  const sourceFormat = resolveSourceFormatInput(input);
  const sourceKind = resolveSourceKindInput(input, rawRowsInput ?? rawTablesInput ?? []);
  const rawRows = rawRowsInput;

  if (!rawRows && !rawTablesInput) {
    throw badRequest("Le champ rows est requis et doit être un tableau.");
  }

  const importMetadata = resolveJsonImportRecordMetadata(input, rawRows ?? [], sourceKind, {
    filename,
    sourceFormat,
  });
  const storagePath = toNonEmptyString(input.storagePath);
  const fileSizeBytes = parseFileSizeBytes(input.fileSizeBytes);
  const projectId = parseOptionalProjectId(input.projectId ?? input.project_id ?? null);
  const context = admittedContext ?? await getAuthenticatedContext();
  requireImportWriteRole(context);
  const { supabase, userId, tenantId, isTenantAdmin } = context;

  let importRecord: ImportRow | null = null;

  try {
    await ensureProjectCanBeLinked({
      supabase,
      projectId,
      tenantId,
      userId,
      isTenantAdmin,
    });

    const approvedPdfTables = parseApprovedPdfTables(
      asRecord(input.validation)?.approvedTables ??
        asRecord(input.validation)?.approved_tables ??
        input.approvedTables ??
        input.approved_tables
    );

    if (rawTablesInput && sourceKind !== "tabular_pdf") {
      throw badRequest('Le payload DPGF PDF doit définir sourceKind="tabular_pdf".');
    }

    if (sourceKind === "tabular_pdf" && rawTablesInput && approvedPdfTables.size === 0) {
      throw badRequest(
        "Le payload DPGF PDF doit inclure validation.approvedTables avec au moins un tableau retenu."
      );
    }

    const normalizedRows =
      sourceKind === "tabular_pdf" && rawTablesInput
        ? buildApprovedTabularPdfRows({
            body: input,
            approvedTables: approvedPdfTables,
          })
        : normalizeJsonRowsFromInput(rawRows ?? [], input, sourceKind);
    requireImportRows(normalizedRows);

    importRecord = await createImportRecord(supabase, {
      tenant_id: tenantId,
      user_id: userId,
      filename: importMetadata.filename,
      source_format: importMetadata.sourceFormat,
      status: "parsing",
      row_count: 0,
      parse_mode: "worker",
      storage_path: storagePath,
      file_size_bytes: fileSizeBytes,
      project_id: projectId,
    });

    await insertRawRows(supabase, tenantId, importRecord.id, normalizedRows);

    return await updateImportRecord(
      supabase,
      importRecord.id,
      {
        status: "completed",
        row_count: normalizedRows.length,
        error_message: null,
        // Where the browser's parser found the table on its worksheet (a workbook only): the list shows a row by the
        // number Excel gives it. It changes nothing a row stores.
        sheet_first_row: importMetadata.sourceFormat === "xlsx" ? parseSheetFirstRow(input.sheetFirstRow) : null,
      },
      "Impossible de finaliser l'import JSON."
    );
  } catch (error) {
    if (importRecord) {
      await markImportAsFailed(supabase, importRecord.id, toSafeErrorMessage(error));
    }

    throw formatUnexpectedImportError(error);
  }
}

export function reviewTabularPdfImport(body: unknown) {
  try {
    return buildTabularPdfImportReview(body);
  } catch (error) {
    if (error instanceof Error) {
      throw badRequest(error.message);
    }

    throw badRequest("Payload tabular_pdf invalide.");
  }
}

export async function reviewTabularPdfImportFile(input: {
  file: File;
  sourceDocumentId?: string | null;
}) {
  const tables = await extractTabularPdfTablesFromFile(input.file);
  const sourceDocumentId = input.sourceDocumentId ?? null;
  const body = toTabularPdfImportBody({ file: input.file, sourceDocumentId, tables });
  const review = reviewTabularPdfImport(body);
  return {
    source_file_name: input.file.name,
    source_document_id: sourceDocumentId,
    tables: body.tables,
    review,
  };
}

export async function createImportFromMultipartFormData(
  formData: FormData,
  options: {
    trustedIntakeDocumentId?: string;
    approvedIntakePdfTables?: Array<{ sourcePage: number; tableIndex: number }>;
    reviewedPdfSelection?: ReviewedPdfSelection;
    context?: AuthenticatedContext;
  } = {}
) {
  const { trustedIntakeDocumentId, approvedIntakePdfTables } = options;
  const fileEntry = formData.get("file");
  if (!(fileEntry instanceof File)) {
    throw badRequest("Aucun fichier fourni.");
  }

  const headerRowNumber = parseOptionalHeaderRowNumber(
    formData.get("headerRowNumber")
  );
  const projectId = parseOptionalProjectId(
    formData.get("projectId") ?? formData.get("project_id")
  );

  validateImportFile(fileEntry);

  const context = options.context ?? await getAuthenticatedContext();
  requireImportWriteRole(context);
  const { supabase, userId, tenantId, isTenantAdmin } = context;
  const filename = sanitizeFilename(
    toNonEmptyString(formData.get("filename")) ??
      toNonEmptyString(fileEntry.name) ??
      "import"
  );
  const sourceDocumentId = trustedIntakeDocumentId ?? toNonEmptyString(
    formData.get("sourceDocumentId") ?? formData.get("source_document_id")
  );
  const isPdf = isPdfImportFile(fileEntry);
  let selection = options.reviewedPdfSelection;
  const supplied = formData.get("reviewedPdfSelection");
  if (supplied !== null) {
    if (sourceDocumentId || typeof supplied !== "string" ||
        Buffer.byteLength(supplied, "utf8") > MAX_PDF_ZONE_REVIEW_BYTES) {
      throw badRequest("Transcription PDF invalide. Rouvrez la pièce dans son affaire.");
    }
    try {
      selection = reviewedPdfSelectionSchema.parse(JSON.parse(supplied));
    } catch {
      throw badRequest("La transcription des zones PDF est invalide.");
    }
  }
  const sourceFormat: PersistedImportSourceFormat = isPdf
    ? "pdf"
    : detectImportSourceFormat(fileEntry.name, fileEntry.type);
  const storagePath = buildStoragePath(userId, filename);

  await ensureProjectCanBeLinked({
    supabase,
    projectId,
    tenantId,
    userId,
    isTenantAdmin,
  });

  let reviewedRows: NormalizedImportRow[] | undefined;
  if (selection) {
    await validateTabularPdfReviewFile(fileEntry);
    const digest = createHash("sha256").update(new Uint8Array(await fileEntry.arrayBuffer())).digest("hex");
    if (digest !== selection.sourceSha256) {
      throw conflict("Le PDF a changé. Relisez les zones avant de les importer.");
    }
    const layout = await extractTabularPdfLayoutFromFile(fileEntry);
    try {
      reviewedRows = buildReviewedPdfRows({
        selection, fileName: fileEntry.name, sourceDocumentId,
        pageCount: layout.pageCount, nativeTables: layout.tables,
      });
    } catch (error) {
      throw badRequest(error instanceof Error ? error.message : "Zones PDF invalides.");
    }
  }
  // A spreadsheet is read before anything is stored: a file without lines, or one that cannot be read, leaves no
  // failed import behind, which would become the affaire's latest DPGF and hide the good one (N13).
  const parsedSpreadsheet = isPdf
    ? null
    : await parseImportFile(fileEntry, { headerRowNumber }).catch((error: unknown) => {
        // The member reads a French reason; the reader's own text stays in the server logs.
        if (error instanceof Error && error.cause !== undefined) {
          console.warn("dpgf_import_parse_failed", { filename, cause: String(error.cause) });
        }
        throw formatUnexpectedImportError(error);
      });
  if (parsedSpreadsheet) requireImportRows(parsedSpreadsheet.rows);

  const { error: uploadError } = await supabase.storage
    .from(DPGF_IMPORTS_BUCKET)
    .upload(storagePath, fileEntry, {
      contentType: getUploadContentType(fileEntry),
      upsert: false,
    });

  if (uploadError) {
    throw badRequest("Impossible de téléverser le fichier.", uploadError);
  }

  let importRecord: ImportRow | null = null;

  try {
    importRecord = await createImportRecord(supabase, {
      tenant_id: tenantId,
      user_id: userId,
      filename,
      source_format: sourceFormat,
      status: "parsing",
      row_count: 0,
      parse_mode: "server",
      storage_path: storagePath,
      file_size_bytes: fileEntry.size,
      project_id: projectId,
    });

    const parsed = parsedSpreadsheet ?? await (async () => {
      if (reviewedRows) return { sourceFormat: "pdf" as const, rows: reviewedRows };
      const tables = await extractTabularPdfTablesFromFile(fileEntry);
      const tabularPdfBody = toTabularPdfImportBody({
        file: fileEntry,
        sourceDocumentId,
        tables,
      });
      const review = buildTabularPdfImportReview(tabularPdfBody);
      const approvedTables = trustedIntakeDocumentId && approvedIntakePdfTables
        ? parseApprovedPdfTables(approvedIntakePdfTables)
        : buildSuggestedApprovedPdfTables(review);
      if (approvedTables.size === 0) {
        // Tables without a DPGF heading are read but never imported unasked (a table of contents, a list).
        throw badRequest(review.tables.some((table) => table.decision !== "reject")
          ? "Aucun tableau de ce PDF ne porte un en-tête de DPGF reconnu. Relisez le PDF pour choisir les tableaux à importer."
          : "Aucun tableau exploitable n'a été détecté dans ce PDF DPGF."
        );
      }

      return {
        sourceFormat: "pdf" as const,
        rows: buildApprovedTabularPdfRows({
          body: tabularPdfBody,
          approvedTables,
        }),
      };
    })();

    const rows = trustedIntakeDocumentId && !isPdf
      ? parsed.rows.map((row) => attachImportRowProvenance(row, {
          source_page: null, table_index: null, source_file_name: fileEntry.name,
          source_document_id: trustedIntakeDocumentId,
        }))
      : parsed.rows;
    requireImportRows(rows);
    await insertRawRows(supabase, tenantId, importRecord.id, rows);

    return await updateImportRecord(
      supabase,
      importRecord.id,
      {
        status: "completed",
        row_count: parsed.rows.length,
        source_format: parsed.sourceFormat,
        error_message: null,
        sheet_first_row: "sheetFirstRow" in parsed ? parsed.sheetFirstRow ?? null : null,
      },
      "Impossible de finaliser l'import du fichier."
    );
  } catch (error) {
    if (importRecord) {
      await markImportAsFailed(supabase, importRecord.id, toSafeErrorMessage(error));
    } else {
      await supabase.storage.from(DPGF_IMPORTS_BUCKET).remove([storagePath]);
    }

    throw formatUnexpectedImportError(error);
  }
}
