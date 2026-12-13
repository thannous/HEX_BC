import { readAllRows } from "@/lib/supabase/read-all";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { cache } from "react";

import {
  readActiveTenantMembership,
  readAuthenticatedUser,
} from "@/lib/auth/tenant-context";
import { apiErrorFactories, type ApiErrorCode } from "@/lib/http/api-error";
import type { ApiSuccessResponse } from "@/lib/http/api-response";
import {
  mapPostgrestError,
  toErrorResponse as toSharedErrorResponse,
} from "@/lib/http/errors";
import type { Database, Json } from "@/types/database";
import {
  isImportReservedKey,
  readImportRowStructure,
} from "@/lib/imports/payload";
import { detectImportProfile } from "@/lib/imports/optima-profile";
import { readDpgfImportReviewState } from "@/lib/imports/rows-digest-server";
import { analyzeImportStructure } from "@/lib/imports/structure";
import {
  isMajorationHeaderWords,
  readMajorationUnitSuffix,
} from "@/lib/imports/tabular-normalization";

import {
  IMPOSED_PU_MAPPING_TARGET,
  REQUIRED_MAPPING_TARGET_FIELDS,
  filterMappingToSourceColumns,
  mappingRecordSchema,
  mappingTargetFieldSchema,
  type MappingTargetField,
  type SourceToTargetMapping,
} from "./schemas";
import { stripAccents } from "@/lib/text/fold";

type Supabase = SupabaseClient<Database>;
type JsonRecord = { [key: string]: Json | undefined };

type MappingRow = Database["public"]["Tables"]["dpgf_mappings"]["Row"];
type MappingInsert = Database["public"]["Tables"]["dpgf_mappings"]["Insert"];
type MappedRowInsert = Database["public"]["Tables"]["dpgf_rows_mapped"]["Insert"];
type TemplateRow = Database["public"]["Tables"]["mapping_templates"]["Row"];
type TemplateInsert = Database["public"]["Tables"]["mapping_templates"]["Insert"];
type MemoryRow = Database["public"]["Tables"]["mapping_memory"]["Row"];
type AuthenticatedContext = {
  supabase: Supabase;
  userId: string;
  tenantId: string;
  isTenantAdmin: boolean;
};

export type { ApiFailureResponse, ApiSuccessResponse } from "@/lib/http/api-response";

export type MappingValidation = {
  is_valid: boolean;
  missing_required_fields: MappingTargetField[];
  duplicate_target_assignments: Array<{ target: MappingTargetField; sources: string[] }>;
  mapped_sources_count: number;
  mapped_targets_count: number;
};

export type MappingPreviewRow = {
  row_index: number;
  raw_row: JsonRecord;
  mapped_row: JsonRecord;
  missing_required_fields: MappingTargetField[];
};

export type MappingDuplicateGroup = {
  key: string;
  hex_code: string;
  designation: string;
  row_indices: number[];
  count: number;
};

export type MappingImportStats = {
  total_rows: number;
  source_columns_count: number;
  mapped_source_columns_count: number;
  unresolved_source_columns_count: number;
};

export type MappingSuggestion = {
  suggestions: SourceToTargetMapping;
  source_columns: string[];
  templates: TemplateRow[];
  sample_values: Record<string, string[]>;
  confidence_by_source: Record<string, MappingSuggestionConfidence>;
  template_exact_match: MappingTemplateExactMatch | null;
  auto_validation: MappingAutoValidation;
  import_stats: MappingImportStats;
};

export type MappingConfidenceBand = "high" | "medium" | "low";
export type MappingSuggestionOrigin = "template" | "profile" | "memory" | "heuristic";

export type MappingSuggestionConfidence = {
  target_field: MappingTargetField;
  score: number;
  band: MappingConfidenceBand;
  origin: MappingSuggestionOrigin;
  usage_count: number | null;
  memory_confidence: number | null;
};

export type MappingTemplateExactMatch = {
  id: string;
  name: string;
  supplier_name: string | null;
  score: number;
};

export type MappingAutoValidation = {
  can_auto_validate: boolean;
  threshold: number;
  required_fields: MappingTargetField[];
  missing_required_fields: MappingTargetField[];
  low_confidence_required_fields: MappingTargetField[];
};

type MappingSuggestionCandidate = {
  source_column: string;
  target_field: MappingTargetField;
  score: number;
  origin: MappingSuggestionOrigin;
  usage_count: number | null;
  memory_confidence: number | null;
};

const HIGH_CONFIDENCE_THRESHOLD = 0.8;
const MEDIUM_CONFIDENCE_THRESHOLD = 0.5;
const MEMORY_CONFIDENCE_WEIGHT = 0.4;
const MEMORY_USAGE_WEIGHT = 0.6;
const MEMORY_USAGE_LOG_BASE = Math.log(6);
// A declared import profile (OPTIMA, editor export) states the meaning of its columns: it wins
// over memory and heuristics, never over a template the user saved for these exact columns.
const PROFILE_SUGGESTION_SCORE = 0.9;
const DECLARED_MAJORATION_TARGETS = new Set<MappingTargetField>([
  "h_mo_majoration_percent",
  "h_mo_majoration_coefficient",
  "h_mo_majoration_additive",
]);
const MAPPING_TARGET_FIELD_SET = new Set<MappingTargetField>(mappingTargetFieldSchema.options);

export class MappingsApiError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 500;
  readonly code: ApiErrorCode | string;
  readonly details?: unknown;

  constructor({
    status,
    code,
    message,
    details,
  }: {
    status: 400 | 401 | 403 | 404 | 409 | 500;
    code: ApiErrorCode | string;
    message: string;
    details?: unknown;
  }) {
    super(message);
    this.name = "MappingsApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function ok<T>(data: T, status: 200 | 201 = 200) {
  return NextResponse.json<ApiSuccessResponse<T>>(
    {
      ok: true,
      data,
    },
    { status }
  );
}

const mappingsErrors = apiErrorFactories((init) => new MappingsApiError(init));

export const { badRequest } = mappingsErrors;
const { unauthorized, forbidden, notFound, conflict, internalError } = mappingsErrors;

function mapSupabaseError(error: PostgrestError, fallbackMessage: string): MappingsApiError {
  return mapPostgrestError(error, fallbackMessage, {
    forbidden,
    notFound,
    conflict,
    badRequest,
  });
}

export function toErrorResponse(error: unknown) {
  return toSharedErrorResponse(error, {
    isApiError: (value): value is MappingsApiError => value instanceof MappingsApiError,
    mapZodError: (zodError) =>
      badRequest(
        "Payload invalide.",
        {
          issues: zodError.issues.map((issue) => ({
            path: issue.path.join("."),
            code: issue.code,
            message: issue.message,
          })),
        },
        "VALIDATION_ERROR"
      ),
    createInternalError: () => internalError(),
    unexpectedLogMessage: "Unexpected mappings API error",
    detailsMode: "never",
    detailsLogScope: "mappings",
  });
}

function asRecord(value: unknown): JsonRecord | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  return value as JsonRecord;
}

function normalizeText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value).trim();

  try {
    return JSON.stringify(value).trim();
  } catch {
    return String(value).trim();
  }
}

function normalizeComparisonToken(value: unknown): string {
  return normalizeText(value).toLowerCase();
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function roundScore(value: number): number {
  return Number(clampScore(value).toFixed(4));
}

function getConfidenceBand(score: number): MappingConfidenceBand {
  if (score > HIGH_CONFIDENCE_THRESHOLD) return "high";
  if (score >= MEDIUM_CONFIDENCE_THRESHOLD) return "medium";
  return "low";
}

function normalizeSourceColumnKey(sourceColumn: string): string {
  return stripAccents(sourceColumn.trim().toLowerCase()).replace(/\s+/g, " ");
}

function toJsonValue(value: unknown): Json {
  if (value === null) return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((entry) => toJsonValue(entry));
  }
  if (typeof value === "object") {
    const output: Record<string, Json> = {};
    for (const [key, nestedValue] of Object.entries(value as Record<string, unknown>)) {
      if (nestedValue === undefined) continue;
      output[key] = toJsonValue(nestedValue);
    }
    return output;
  }
  return normalizeText(value);
}

function normalizeTemplateMapping(value: unknown): SourceToTargetMapping {
  const record = asRecord(value);
  if (!record) return {};

  const normalized: SourceToTargetMapping = {};

  for (const [sourceColumn, targetField] of Object.entries(record)) {
    const source = sourceColumn.trim();
    const target = typeof targetField === "string" ? targetField.trim() : "";
    if (!source || !target) continue;
    if (!MAPPING_TARGET_FIELD_SET.has(target as MappingTargetField)) continue;

    normalized[source] = target as MappingTargetField;
  }

  return normalized;
}

function remapMappingToDetectedSourceColumns(
  mapping: SourceToTargetMapping,
  sourceColumns: string[]
): SourceToTargetMapping | null {
  if (sourceColumns.length === 0) return {};
  if (Object.keys(mapping).length === 0) return {};

  const sourceColumnsByNormalizedKey = new Map<string, string[]>();
  for (const sourceColumn of sourceColumns) {
    const normalizedKey = normalizeSourceColumnKey(sourceColumn);
    const columnsForKey = sourceColumnsByNormalizedKey.get(normalizedKey);
    if (columnsForKey) {
      columnsForKey.push(sourceColumn);
    } else {
      sourceColumnsByNormalizedKey.set(normalizedKey, [sourceColumn]);
    }
  }

  const consumedSourceColumns = new Set<string>();
  const output: SourceToTargetMapping = {};

  for (const [sourceColumn, targetField] of Object.entries(mapping)) {
    if (!sourceColumns.includes(sourceColumn) || consumedSourceColumns.has(sourceColumn)) {
      continue;
    }
    output[sourceColumn] = targetField;
    consumedSourceColumns.add(sourceColumn);
  }

  for (const [sourceColumn, targetField] of Object.entries(mapping)) {
    if (sourceColumn in output) continue;

    const normalizedKey = normalizeSourceColumnKey(sourceColumn);
    const candidates = (sourceColumnsByNormalizedKey.get(normalizedKey) ?? []).filter(
      (candidate) => !consumedSourceColumns.has(candidate)
    );

    if (candidates.length !== 1) {
      return null;
    }

    const [actualSourceColumn] = candidates;
    output[actualSourceColumn] = targetField;
    consumedSourceColumns.add(actualSourceColumn);
  }

  return output;
}

function findTemplateExactMatch(
  sourceColumns: string[],
  templates: TemplateRow[]
): { template: TemplateRow; mapping: SourceToTargetMapping } | null {
  if (sourceColumns.length === 0 || templates.length === 0) return null;

  const expectedCounts = new Map<string, number>();
  for (const sourceColumn of sourceColumns) {
    const normalizedKey = normalizeSourceColumnKey(sourceColumn);
    expectedCounts.set(normalizedKey, (expectedCounts.get(normalizedKey) ?? 0) + 1);
  }

  for (const template of templates) {
    const templateMapping = normalizeTemplateMapping(template.mapping);
    const templateColumns = Object.keys(templateMapping);
    if (templateColumns.length !== sourceColumns.length) continue;

    const templateCounts = new Map<string, number>();
    for (const templateColumn of templateColumns) {
      const normalizedKey = normalizeSourceColumnKey(templateColumn);
      templateCounts.set(normalizedKey, (templateCounts.get(normalizedKey) ?? 0) + 1);
    }

    if (templateCounts.size !== expectedCounts.size) continue;

    let hasSameNormalizedColumns = true;
    for (const [expectedKey, expectedCount] of expectedCounts.entries()) {
      if ((templateCounts.get(expectedKey) ?? 0) !== expectedCount) {
        hasSameNormalizedColumns = false;
        break;
      }
    }
    if (!hasSameNormalizedColumns) continue;

    const remapped = remapMappingToDetectedSourceColumns(templateMapping, sourceColumns);
    if (!remapped || Object.keys(remapped).length !== sourceColumns.length) continue;

    return {
      template,
      mapping: remapped,
    };
  }

  return null;
}

function getCandidateOriginPriority(origin: MappingSuggestionOrigin): number {
  if (origin === "template") return 4;
  if (origin === "profile") return 3;
  if (origin === "memory") return 2;
  return 1;
}

function computeMemorySuggestionScore(memoryRow: Pick<MemoryRow, "usage_count" | "confidence">) {
  const usageCount = Math.max(0, Number(memoryRow.usage_count ?? 0));
  const confidence = clampScore(Number(memoryRow.confidence ?? 0));

  const usageSignal =
    MEMORY_USAGE_LOG_BASE > 0
      ? Math.min(1, Math.log(usageCount + 1) / MEMORY_USAGE_LOG_BASE)
      : 0;

  const score =
    MEMORY_CONFIDENCE_WEIGHT * confidence +
    MEMORY_USAGE_WEIGHT * usageSignal;

  return {
    score: roundScore(score),
    usage_count: usageCount,
    memory_confidence: roundScore(confidence),
  };
}

function chooseBestCandidatePerTarget(
  candidatesBySource: Map<string, MappingSuggestionCandidate>
) {
  const sortedCandidates = Array.from(candidatesBySource.values()).sort((left, right) => {
    if (left.score !== right.score) return right.score - left.score;

    const priorityDiff =
      getCandidateOriginPriority(right.origin) -
      getCandidateOriginPriority(left.origin);
    if (priorityDiff !== 0) return priorityDiff;

    if ((left.usage_count ?? 0) !== (right.usage_count ?? 0)) {
      return (right.usage_count ?? 0) - (left.usage_count ?? 0);
    }

    if ((left.memory_confidence ?? 0) !== (right.memory_confidence ?? 0)) {
      return (right.memory_confidence ?? 0) - (left.memory_confidence ?? 0);
    }

    return left.source_column.localeCompare(right.source_column);
  });

  const selectedBySource = new Map<string, MappingSuggestionCandidate>();
  const usedTargets = new Set<MappingTargetField>();

  for (const candidate of sortedCandidates) {
    if (usedTargets.has(candidate.target_field)) continue;
    usedTargets.add(candidate.target_field);
    selectedBySource.set(candidate.source_column, candidate);
  }

  return selectedBySource;
}

function buildAutoValidationSummary(
  suggestions: SourceToTargetMapping,
  confidenceBySource: Record<string, MappingSuggestionConfidence>
): MappingAutoValidation {
  const missingRequiredFields: MappingTargetField[] = [];
  const lowConfidenceRequiredFields: MappingTargetField[] = [];

  for (const requiredField of REQUIRED_MAPPING_TARGET_FIELDS) {
    const sourceEntry = Object.entries(suggestions).find(
      ([, targetField]) => targetField === requiredField
    );

    if (!sourceEntry) {
      missingRequiredFields.push(requiredField);
      continue;
    }

    const [sourceColumn] = sourceEntry;
    const metadata = confidenceBySource[sourceColumn];
    const score = metadata?.score ?? 0;
    if (score <= HIGH_CONFIDENCE_THRESHOLD) {
      lowConfidenceRequiredFields.push(requiredField);
    }
  }

  return {
    can_auto_validate:
      missingRequiredFields.length === 0 &&
      lowConfidenceRequiredFields.length === 0,
    threshold: HIGH_CONFIDENCE_THRESHOLD,
    required_fields: [...REQUIRED_MAPPING_TARGET_FIELDS],
    missing_required_fields: missingRequiredFields,
    low_confidence_required_fields: lowConfidenceRequiredFields,
  };
}

function appendSourceColumns(
  rows: Array<{ payload: unknown }>,
  columns: Set<string>
) {
  for (const row of rows) {
    const payload = asRecord(row.payload);
    if (!payload) continue;

    for (const key of Object.keys(payload)) {
      const trimmed = key.trim();
      if (trimmed && !isImportReservedKey(trimmed)) columns.add(trimmed);
    }
  }
}

function toSourceColumns(rows: Array<{ payload: unknown }>) {
  const columns = new Set<string>();
  appendSourceColumns(rows, columns);
  return Array.from(columns).sort((a, b) => a.localeCompare(b));
}

function extractSampleValues(
  rows: Array<{ payload: unknown }>,
  maxSamples = 3
): Record<string, string[]> {
  const sampleMap = new Map<string, Set<string>>();

  for (const row of rows) {
    const payload = asRecord(row.payload);
    if (!payload) continue;

    for (const [key, value] of Object.entries(payload)) {
      const trimmedKey = key.trim();
      if (!trimmedKey || isImportReservedKey(trimmedKey)) continue;

      const text = normalizeText(value);
      if (!text) continue;

      let samples = sampleMap.get(trimmedKey);
      if (!samples) {
        samples = new Set<string>();
        sampleMap.set(trimmedKey, samples);
      }

      if (samples.size < maxSamples) {
        samples.add(text.length > 40 ? text.slice(0, 37) + "..." : text);
      }
    }
  }

  const result: Record<string, string[]> = {};
  for (const [key, samples] of sampleMap.entries()) {
    result[key] = Array.from(samples);
  }

  return result;
}

function sameMapping(left: SourceToTargetMapping, right: SourceToTargetMapping) {
  const entries = Object.entries(left);
  return entries.length === Object.keys(right).length && entries.every(([source, target]) => right[source] === target);
}

function applyMappingToPayload(payload: JsonRecord, mapping: SourceToTargetMapping): JsonRecord {
  const mapped: JsonRecord = {};

  for (const [sourceColumn, targetField] of Object.entries(mapping)) {
    if (!(sourceColumn in payload)) {
      // A mapped imposed sale price column is on every row, empty where the file has no cell: the normalisation
      // reads its presence to give a row without a PU the status « Non chiffrée » (never a PU at 0).
      if (targetField === IMPOSED_PU_MAPPING_TARGET) mapped[targetField] = null;
      continue;
    }
    mapped[targetField] = payload[sourceColumn];
  }

  return mapped;
}

function computeValidation(mapping: SourceToTargetMapping): MappingValidation {
  const targetToSources = new Map<MappingTargetField, string[]>();

  for (const [source, target] of Object.entries(mapping)) {
    const existing = targetToSources.get(target) ?? [];
    existing.push(source);
    targetToSources.set(target, existing);
  }

  const mappedTargets = new Set(
    Object.values(mapping).filter((value): value is MappingTargetField => Boolean(value))
  );

  const missingRequiredFields = REQUIRED_MAPPING_TARGET_FIELDS.filter(
    (requiredField) => !mappedTargets.has(requiredField)
  );

  const duplicateTargetAssignments: Array<{ target: MappingTargetField; sources: string[] }> = [];

  for (const [target, sources] of targetToSources.entries()) {
    if (sources.length > 1) {
      duplicateTargetAssignments.push({
        target,
        sources: [...sources],
      });
    }
  }

  return {
    is_valid:
      missingRequiredFields.length === 0 &&
      duplicateTargetAssignments.length === 0 &&
      Object.keys(mapping).length > 0,
    missing_required_fields: missingRequiredFields,
    duplicate_target_assignments: duplicateTargetAssignments,
    mapped_sources_count: Object.keys(mapping).length,
    mapped_targets_count: mappedTargets.size,
  };
}

function computeMissingFields(mappedRow: JsonRecord): MappingTargetField[] {
  const missing: MappingTargetField[] = [];

  for (const field of REQUIRED_MAPPING_TARGET_FIELDS) {
    if (normalizeText(mappedRow[field]).length === 0) {
      missing.push(field);
    }
  }

  return missing;
}

function computeDuplicateGroupsFromPreview(rows: MappingPreviewRow[]) {
  const groupMap = new Map<
    string,
    {
      hex_code: string;
      designation: string;
      row_indices: number[];
    }
  >();

  for (const row of rows) {
    const hexCodeToken = normalizeComparisonToken(row.mapped_row.hex_code);
    const designationToken = normalizeComparisonToken(row.mapped_row.designation);

    if (!hexCodeToken || !designationToken) continue;

    const key = `${hexCodeToken}||${designationToken}`;
    const existing = groupMap.get(key);

    if (existing) {
      existing.row_indices.push(row.row_index);
      continue;
    }

    groupMap.set(key, {
      hex_code: normalizeText(row.mapped_row.hex_code),
      designation: normalizeText(row.mapped_row.designation),
      row_indices: [row.row_index],
    });
  }

  const duplicates: MappingDuplicateGroup[] = [];

  for (const [key, value] of groupMap.entries()) {
    if (value.row_indices.length <= 1) continue;

    duplicates.push({
      key,
      hex_code: value.hex_code,
      designation: value.designation,
      row_indices: value.row_indices,
      count: value.row_indices.length,
    });
  }

  duplicates.sort((a, b) => b.count - a.count);
  return duplicates;
}

function buildMappingImportStats(input: {
  totalRows: number | null;
  sourceColumnsCount: number;
  mappedSourceColumnsCount: number;
}): MappingImportStats {
  const totalRows =
    typeof input.totalRows === "number" && Number.isFinite(input.totalRows)
      ? Math.max(0, Math.trunc(input.totalRows))
      : 0;
  const sourceColumnsCount = Math.max(0, input.sourceColumnsCount);
  const mappedSourceColumnsCount = Math.min(
    sourceColumnsCount,
    Math.max(0, input.mappedSourceColumnsCount)
  );

  return {
    total_rows: totalRows,
    source_columns_count: sourceColumnsCount,
    mapped_source_columns_count: mappedSourceColumnsCount,
    unresolved_source_columns_count: Math.max(
      sourceColumnsCount - mappedSourceColumnsCount,
      0
    ),
  };
}

type TargetGuess = { target: MappingTargetField; score: number };

// Sub-lot 2.3 (F17, U-03, D11): whole words only, check and parameter columns before values,
// prices before the unit. A price or a duration never becomes the unit.
function guessTargetFieldWithScore(sourceColumn: string): TargetGuess | null {
  const normalized = stripAccents(sourceColumn.trim().toLowerCase()).replace(/[^a-z0-9]+/g, " ");
  const words = normalized.split(" ").filter(Boolean);
  const phrase = words.join(" ");
  const wordSet = new Set(words);
  const has = (...candidates: string[]) => candidates.some((word) => wordSet.has(word));
  const hasWordPrefix = (prefix: string) => words.some((word) => word.startsWith(prefix));

  if (!phrase) return null;

  // N° is normalised to "N" by the spreadsheet reader. Keep the client's numbering separate
  // from supplier and article references, even when both columns are present.
  if (/^(?:n|no|numero)(?: (?:de )?(?:poste|ligne|dpgf)(?: dpgf)?)?$/.test(phrase)) {
    return { target: "dpgf_number", score: 0.6 };
  }

  const isTotal = has("total", "totale", "totaux", "montant");
  const isSupply = has("fo", "fourniture", "fournitures");
  const isLabor = has("mo");
  const isQuantity = has("qt", "qte", "qty", "quantite", "quantites", "quantity");
  const isUnitPrice =
    has("pu") ||
    (has("p") && has("u")) ||
    (has("prix") && has("unitaire", "unit", "u")) ||
    phrase.includes("unit price");

  if (has("type", "famille") && has("fo")) {
    return { target: "supply_type", score: 0.58 };
  }

  // Workshop and site split columns are recognised and reported, never imported as values.
  if (has("atelier", "chantier")) {
    const side = has("atelier") ? "workshop" : "site";
    if (isQuantity) return { target: `unsupported_quantity_${side}` as const, score: 0.6 };
    if (isLabor && (isUnitPrice || has("prix"))) {
      return { target: `unsupported_labor_price_${side}` as const, score: 0.6 };
    }
    if (isLabor && isTotal) return { target: `unsupported_labor_total_${side}` as const, score: 0.6 };
  }

  // Durations: OPTIMA "Tps pose unitaire" is per unit; its marked-up and total twins are checks.
  if (has("tps", "temps") && has("pose", "unitaire", "unit", "u", "total", "totale")) {
    if (isTotal) return { target: "control_total_hours", score: 0.6 };
    if (hasWordPrefix("major")) return { target: "control_marked_up_hours_per_unit", score: 0.6 };
    if (has("unitaire", "unit", "u")) return { target: "labor_hours_per_unit", score: 0.62 };
    return null;
  }

  if (isMajorationHeaderWords(words)) {
    const unit = readMajorationUnitSuffix(sourceColumn, wordSet);
    if (unit === "_pct") return { target: "h_mo_majoration_percent", score: 0.6 };
    if (unit === "_coef") return { target: "h_mo_majoration_coefficient", score: 0.6 };
    if (unit === "_additive") return { target: "h_mo_majoration_additive", score: 0.6 };
    // No declared unit: the import refuses its values until the unit is chosen (P-11).
    return { target: "h_mo_majoration", score: 0.57 };
  }

  if (has("coeff", "coef", "coefficient")) {
    if (has("fo")) return { target: "param_coeff_fo", score: 0.6 };
    if (has("mo")) return { target: "param_coeff_mo", score: 0.6 };
  }

  if (has("taux") && has("horaire", "horaires")) {
    return { target: "param_hourly_rate", score: 0.6 };
  }

  if (
    (normalized.includes("code") &&
      (normalized.includes("hex") ||
        normalized.includes("article") ||
        normalized.includes("poste") ||
        normalized.includes("produit"))) ||
    phrase === "hex"
  ) {
    return { target: "hex_code", score: phrase === "hex" ? 0.58 : 0.56 };
  }

  if (
    normalized.includes("designation") ||
    normalized.includes("description") ||
    normalized.includes("libelle") ||
    normalized.includes("intitule")
  ) {
    return { target: "designation", score: 0.56 };
  }

  if (isQuantity) {
    return {
      target: "quantity",
      score: phrase === "qt" || phrase === "qte" ? 0.58 : 0.56,
    };
  }

  // An imposed sale unit price (« PU de vente imposé HT », « Prix de vente imposé ») is named as such: a generic
  // « PU vente HT » stays the check column below, never an imposed price by default.
  if (!isTotal && !isSupply && !isLabor && hasWordPrefix("impos") && (isUnitPrice || has("prix", "vente"))) {
    return { target: IMPOSED_PU_MAPPING_TARGET, score: 0.62 };
  }

  if (isSupply && isTotal) {
    return { target: "control_supply_total", score: 0.6 };
  }

  if (isSupply && has("pr", "prix")) {
    return { target: "unit_price_ht", score: 0.64 };
  }

  if (isSupply && isUnitPrice) {
    return { target: "control_supply_unit_price", score: 0.58 };
  }

  // D11 (2.3 review): an explicit purchase price ("prix d'achat", "prix de revient", "PR") is the
  // supply cost, never the generic unit price checked below; its total is a check column.
  if (!isLabor && has("achat", "revient") && has("prix", "cout", "pr")) {
    return isTotal
      ? { target: "control_supply_total", score: 0.58 }
      : { target: "unit_price_ht", score: 0.62 };
  }

  if (!isLabor && !isTotal && has("pr")) {
    return { target: "unit_price_ht", score: 0.6 };
  }

  if (isLabor && has("h", "heure", "heures")) {
    return { target: "labor_hours", score: 0.61 };
  }

  if (
    has("h", "heure", "heures") &&
    (has("unitaire") || (has("par") && has("unite", "u")) || phrase === "h u")
  ) {
    return { target: "labor_hours_per_unit", score: 0.58 };
  }

  // A generic DPGF unit price is a sale price to check, not the supply cost (D11).
  if (isUnitPrice) {
    return { target: "control_unit_price", score: has("pu") ? 0.58 : 0.55 };
  }

  if (has("prix") && isTotal) {
    return { target: "control_total_price", score: 0.55 };
  }

  if (phrase === "u" || has("ute", "unite", "unites", "unit", "units", "uom")) {
    return { target: "unit", score: phrase === "u" ? 0.55 : 0.52 };
  }

  if (isTotal) {
    return { target: "total_ht", score: 0.54 };
  }

  if (normalized.includes("categorie") || normalized.includes("famille")) {
    return { target: "category", score: 0.5 };
  }

  if (normalized.includes("ref") || normalized.includes("reference")) {
    return { target: "supplier_ref", score: 0.45 };
  }

  if (
    normalized.includes("heure") ||
    normalized.includes("main d oeuvre") ||
    normalized.includes("main oeuvre") ||
    normalized.includes("labor")
  ) {
    return { target: "labor_hours", score: 0.53 };
  }

  if (normalized.includes("note") || normalized.includes("comment")) {
    return { target: "notes", score: 0.45 };
  }

  return null;
}

function guessContextualDesignation(input: {
  sourceColumn: string;
  sourceColumns: string[];
  sampleRows: Array<{ payload: unknown }>;
  sampleValues: Record<string, string[]>;
}): TargetGuess | null {
  let firstColumn: string | null = null;

  for (const row of input.sampleRows) {
    const rawRow = asRecord(row.payload);
    const structure = readImportRowStructure(rawRow);
    const candidate = structure?.column_order.find(
      (column) => !isImportReservedKey(column)
    );
    if (candidate) {
      firstColumn = candidate;
      break;
    }
  }

  if (!firstColumn || firstColumn !== input.sourceColumn) return null;

  const contextualTargets = new Set(
    input.sourceColumns.flatMap((column) => {
      if (column === input.sourceColumn) return [];
      const suggestion = guessTargetFieldWithScore(column);
      return suggestion ? [suggestion.target] : [];
    })
  );
  const hasDpgfContext =
    contextualTargets.has("quantity") &&
    (contextualTargets.has("unit") ||
      contextualTargets.has("unit_price_ht") ||
      contextualTargets.has("labor_hours") ||
      contextualTargets.has("labor_hours_per_unit"));
  if (!hasDpgfContext) return null;

  const samples = input.sampleValues[input.sourceColumn] ?? [];
  const hasDescriptiveText = samples.some(
    (sample) => /[a-zA-ZÀ-ÿ]/.test(sample) && sample.trim().length >= 3
  );

  return hasDescriptiveText ? { target: "designation", score: 0.51 } : null;
}
function isDpgfComputedColumnToIgnore(
  sourceColumn: string,
  sourceColumns: string[]
) {
  const normalize = (value: string) =>
    stripAccents(value.trim().toLowerCase())
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const normalizedSource = normalize(sourceColumn);
  if (!["prt mo", "p u", "prix total"].includes(normalizedSource)) {
    return false;
  }

  const normalizedColumns = sourceColumns.map(normalize);
  const hasSupplyPrice = normalizedColumns.some((column) => {
    const words = new Set(column.split(" ").filter(Boolean));
    return words.has("fo") && (words.has("pr") || words.has("prix"));
  });
  const hasLaborHours = normalizedColumns.some((column) => {
    const words = new Set(column.split(" ").filter(Boolean));
    return words.has("mo") && words.has("h");
  });

  return hasSupplyPrice && hasLaborHours;
}

export function guessTargetFieldFromColumn(sourceColumn: string): MappingTargetField | null {
  return guessTargetFieldWithScore(sourceColumn)?.target ?? null;
}

function templateContradictsProfile(
  templateMapping: SourceToTargetMapping,
  profileMapping: SourceToTargetMapping
) {
  return Object.entries(profileMapping).some(([source, target]) => templateMapping[source] !== target);
}

const PER_UNIT_DURATION_TARGETS = new Set<MappingTargetField>([
  "labor_hours_per_unit",
  "control_marked_up_hours_per_unit",
]);

/**
 * Source columns whose header names a duration per unit ("Tps pose unitaire", majorée or not) but
 * that the mapping reads as the line's total hours (2.3 review, C-01): the import preview warns
 * about them, whether the choice came from the user or from a template.
 */
export function findPerUnitDurationsMappedToLineHours(
  mapping: Record<string, string | null | undefined>
): string[] {
  return Object.entries(mapping)
    .filter(([source, target]) => {
      if (target !== "labor_hours") return false;
      const guess = guessTargetFieldFromColumn(source);
      return guess !== null && PER_UNIT_DURATION_TARGETS.has(guess);
    })
    .map(([source]) => source);
}

async function getAuthenticatedContext(): Promise<AuthenticatedContext> {
  const { supabase, user, error: userError } = await readAuthenticatedUser();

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
    isTenantAdmin: membership.role === "admin",
  };
}

async function ensureImportAccess(
  supabase: Supabase,
  importId: string,
  context: Pick<AuthenticatedContext, "userId" | "tenantId" | "isTenantAdmin">
): Promise<{ row_count: number | null }> {
  let query = supabase
    .from("dpgf_imports")
    .select("id, row_count")
    .eq("id", importId)
    .eq("tenant_id", context.tenantId);

  if (!context.isTenantAdmin) {
    query = query.eq("user_id", context.userId);
  }

  const { data, error } = await query.single();

  if (error) {
    throw mapSupabaseError(error, "Import introuvable.");
  }

  if (!data) {
    throw notFound("Import introuvable.");
  }

  return {
    row_count: typeof data.row_count === "number" ? data.row_count : null,
  };
}

async function loadImportRows(
  supabase: Supabase,
  importId: string,
  tenantId: string,
  limit: number
): Promise<Array<{ row_index: number; payload: unknown }>> {
  const { data, error } = await readAllRows(() => supabase
    .from("dpgf_rows_raw")
    .select("row_index, payload, id", { count: "exact" })
    .eq("import_id", importId)
    .eq("tenant_id", tenantId)
    .order("row_index", { ascending: true })
    .limit(limit), { limit: limit });

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les lignes source.");
  }

  return data ?? [];
}

async function loadAllImportRows(
  supabase: Supabase,
  importId: string,
  tenantId: string
): Promise<Array<{ id: string; row_index: number; payload: unknown }>> {
  const pageSize = 1000;
  let offset = 0;
  const rows: Array<{ id: string; row_index: number; payload: unknown }> = [];

  while (true) {
    const { data, error } = await supabase
      .from("dpgf_rows_raw")
      .select("id, row_index, payload")
      .eq("import_id", importId)
      .eq("tenant_id", tenantId)
      .order("row_index", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) {
      throw mapSupabaseError(error, "Impossible de charger les lignes source.");
    }

    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
    offset += pageSize;
  }

  return rows;
}

async function loadAllImportSourceColumns(
  supabase: Supabase,
  importId: string,
  tenantId: string
): Promise<string[]> {
  const pageSize = 1000;
  let offset = 0;
  const columns = new Set<string>();

  while (true) {
    const { data, error } = await supabase
      .from("dpgf_rows_raw")
      .select("payload")
      .eq("import_id", importId)
      .eq("tenant_id", tenantId)
      .order("row_index", { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) {
      throw mapSupabaseError(error, "Impossible de charger les lignes source.");
    }

    const batch = (data ?? []) as Array<{ payload: unknown }>;
    appendSourceColumns(batch, columns);

    if (batch.length < pageSize) {
      break;
    }

    offset += pageSize;
  }

  return Array.from(columns).sort((left, right) => left.localeCompare(right));
}

const loadMappingTemplatesForSuggest = cache(
  async (
    supabase: Supabase,
    tenantId: string,
    userId: string,
    isTenantAdmin: boolean
  ): Promise<TemplateRow[]> => {
    let templatesQuery = supabase
      .from("mapping_templates")
      .select("*")
      .eq("tenant_id", tenantId)
      .order("updated_at", { ascending: false })
      .limit(20);

    if (!isTenantAdmin) {
      templatesQuery = templatesQuery.eq("user_id", userId);
    }

    const { data: templates, error: templatesError } = await templatesQuery;
    if (templatesError) {
      throw mapSupabaseError(
        templatesError,
        "Impossible de charger les templates de mapping."
      );
    }

    return (templates ?? []) as TemplateRow[];
  }
);

const loadMappingMemoryForSuggest = cache(
  async (
    supabase: Supabase,
    tenantId: string,
    userId: string,
    isTenantAdmin: boolean,
    sourceColumnsCacheKey: string
  ): Promise<MemoryRow[]> => {
    const sourceColumns = JSON.parse(sourceColumnsCacheKey) as string[];
    if (!Array.isArray(sourceColumns) || sourceColumns.length === 0) {
      return [];
    }

    let memoryQuery = supabase
      .from("mapping_memory")
      .select("*")
      // T-11: Single batch query
      .eq("tenant_id", tenantId)
      .in("source_column", sourceColumns)
      .order("usage_count", { ascending: false })
      .order("confidence", { ascending: false })
      .order("last_used_at", { ascending: false });

    if (!isTenantAdmin) {
      memoryQuery = memoryQuery.eq("user_id", userId);
    }

    const { data: memoryRows, error: memoryError } = await memoryQuery;
    if (memoryError) {
      throw mapSupabaseError(
        memoryError,
        "Impossible de charger les suggestions de mapping."
      );
    }

    return (memoryRows ?? []) as MemoryRow[];
  }
);

function buildPreviewRows(
  rows: Array<{ row_index: number; payload: unknown }>,
  mapping: SourceToTargetMapping
): MappingPreviewRow[] {
  const previewRows: MappingPreviewRow[] = [];

  for (const row of rows) {
    const rawRow = asRecord(row.payload) ?? {};
    const mappedRow = applyMappingToPayload(rawRow, mapping);

    previewRows.push({
      row_index: row.row_index,
      raw_row: rawRow,
      mapped_row: mappedRow,
      missing_required_fields: computeMissingFields(mappedRow),
    });
  }

  return previewRows;
}

// T-11: Batch UPSERT for mapping memory instead of N+1 queries
async function touchMappingMemory(
  supabase: Supabase,
  tenantId: string,
  userId: string,
  mapping: SourceToTargetMapping
) {
  const entries = Object.entries(mapping);
  if (entries.length === 0) return;

  const payload: Array<{
    tenant_id: string;
    user_id: string;
    source_column: string;
    target_field: string;
  }> = [];

  for (const [sourceColumn, targetField] of entries) {
    payload.push({
      tenant_id: tenantId,
      user_id: userId,
      source_column: sourceColumn,
      target_field: targetField,
    });
  }

  // T-11: Batch update
  const { error } = await supabase.rpc("upsert_mapping_memory_bulk", {
    p_entries: payload,
  });

  if (error) {
    // Non-blocking: log warning instead of throwing — the RPC may not be deployed yet
    console.warn(
      "[mappings] touchMappingMemory: upsert_mapping_memory_bulk failed, skipping.",
      error.message
    );
  }
}

async function upsertTemplate(
  supabase: Supabase,
  tenantId: string,
  userId: string,
  input: {
    name: string;
    supplier_name: string | null;
    mapping: SourceToTargetMapping;
    is_default: boolean;
  }
): Promise<TemplateRow> {
  if (input.is_default) {
    const { error: resetDefaultError } = await supabase
      .from("mapping_templates")
      .update({ is_default: false })
      .eq("tenant_id", tenantId)
      .eq("user_id", userId)
      .neq("name", input.name);

    if (resetDefaultError) {
      throw mapSupabaseError(resetDefaultError, "Impossible de définir le template par défaut.");
    }
  }

  const payload: TemplateInsert = {
    tenant_id: tenantId,
    user_id: userId,
    name: input.name,
    supplier_name: input.supplier_name,
    mapping: input.mapping,
    is_default: input.is_default,
    last_used_at: new Date().toISOString(),
  };

  const { data, error } = await supabase
    .from("mapping_templates")
    .upsert(payload, { onConflict: "tenant_id,user_id,name" })
    .select("*")
    .single();

  if (error) {
    throw mapSupabaseError(error, "Impossible d'enregistrer le template.");
  }

  if (!data) {
    throw internalError("Impossible d'enregistrer le template.");
  }

  return data as unknown as TemplateRow;
}

function ensureCreateIsValid(validation: MappingValidation) {
  if (!validation.is_valid) {
    throw badRequest("Mapping invalide: champs requis manquants ou cibles dupliquees.", validation);
  }
}

export async function listMappings(options: { importId?: string | null; limit: number }) {
  const { supabase, userId, tenantId, isTenantAdmin } = await getAuthenticatedContext();

  let scopedImportIds: string[] = [];

  if (options.importId) {
    await ensureImportAccess(supabase, options.importId, {
      userId,
      tenantId,
      isTenantAdmin,
    });
    scopedImportIds = [options.importId];
  } else {
    let importsQuery = supabase
      .from("dpgf_imports")
      .select("id")
      .eq("tenant_id", tenantId);

    if (!isTenantAdmin) {
      importsQuery = importsQuery.eq("user_id", userId);
    }

    const { data: userImports, error: userImportsError } = await importsQuery;

    if (userImportsError) {
      throw mapSupabaseError(userImportsError, "Impossible de charger les imports.");
    }

    scopedImportIds = (userImports ?? []).map((row) => row.id);
  }

  let mappings: MappingRow[] = [];

  if (scopedImportIds.length > 0) {
    let query = supabase
      .from("dpgf_mappings")
      .select("*")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: false })
      .limit(options.limit);

    if (options.importId) {
      query = query.eq("import_id", options.importId);
    } else {
      query = query.in("import_id", scopedImportIds);
    }

    const { data: mappingsData, error: mappingsError } = await query;

    if (mappingsError) {
      throw mapSupabaseError(mappingsError, "Impossible de charger les mappings.");
    }

    mappings = (mappingsData ?? []) as MappingRow[];
  }

  let templatesQuery = supabase
    .from("mapping_templates")
    .select("*")
    .eq("tenant_id", tenantId)
    .order("updated_at", { ascending: false })
    .limit(50);

  if (!isTenantAdmin) {
    templatesQuery = templatesQuery.eq("user_id", userId);
  }

  const { data: templates, error: templatesError } = await templatesQuery;

  if (templatesError) {
    throw mapSupabaseError(templatesError, "Impossible de charger les templates de mapping.");
  }

  return {
    mappings,
    templates: (templates ?? []) as TemplateRow[],
  };
}

export async function previewMapping(input: {
  import_id: string;
  mapping: SourceToTargetMapping;
  limit: number;
}) {
  const { supabase, userId, tenantId, isTenantAdmin } = await getAuthenticatedContext();
  const importSummary = await ensureImportAccess(supabase, input.import_id, {
    userId,
    tenantId,
    isTenantAdmin,
  });

  const [rows, sourceColumns] = await Promise.all([
    loadImportRows(supabase, input.import_id, tenantId, input.limit),
    loadAllImportSourceColumns(supabase, input.import_id, tenantId),
  ]);
  const scopedMapping = filterMappingToSourceColumns(input.mapping, sourceColumns);
  const previewRows = buildPreviewRows(rows, scopedMapping);
  const duplicateGroups = computeDuplicateGroupsFromPreview(previewRows);
  const importStats = buildMappingImportStats({
    totalRows: importSummary.row_count,
    sourceColumnsCount: sourceColumns.length,
    mappedSourceColumnsCount: Object.keys(scopedMapping).length,
  });

  return {
    source_columns: sourceColumns,
    import_stats: importStats,
    validation: computeValidation(scopedMapping),
    rows: previewRows,
    duplicates: {
      groups: duplicateGroups,
      total_groups: duplicateGroups.length,
      total_rows_impacted: duplicateGroups.reduce((acc, group) => acc + group.count, 0),
    },
  };
}

export async function previewImportStructure(input: {
  import_id: string;
  mapping: SourceToTargetMapping;
}) {
  const { supabase, userId, tenantId, isTenantAdmin } = await getAuthenticatedContext();
  await ensureImportAccess(supabase, input.import_id, {
    userId,
    tenantId,
    isTenantAdmin,
  });

  // The import's latest mapping and the digest of its rows, read together, after the access check above.
  const review = await readDpgfImportReviewState({ tenantId, importId: input.import_id });
  const rows = await loadAllImportRows(supabase, input.import_id, tenantId);
  const sourceColumns = toSourceColumns(rows);
  const storedColumns = mappingRecordSchema.safeParse(review.columnMapping);
  const storedMapping = review.mappingId && storedColumns.success
    ? filterMappingToSourceColumns(storedColumns.data, sourceColumns) : null;
  // The mapping the member chose, which the confirmation writes; without one, the import's latest mapping, which the
  // confirmation keeps.
  const requestedMapping = filterMappingToSourceColumns(input.mapping, sourceColumns);
  const scopedMapping = Object.keys(requestedMapping).length > 0 ? requestedMapping : storedMapping ?? {};
  const { data: importRecord, error: importError } = await supabase.from("dpgf_imports").select("sheet_first_row")
    .eq("id", input.import_id).eq("tenant_id", tenantId).maybeSingle();
  if (importError) throw mapSupabaseError(importError, "Impossible de charger l'import.");

  return {
    ...analyzeImportStructure(
      rows.map((row) => {
        const rawRow = asRecord(row.payload) ?? {};
        return {
          id: row.id,
          rowIndex: row.row_index,
          rawRow,
          mappedRow: applyMappingToPayload(rawRow, scopedMapping),
        };
      })
    ),
    // The worksheet row where the table starts, for the review to name a row as the item list does.
    sheet_first_row: importRecord?.sheet_first_row ?? null,
    // The digest of the import's stored rows and the latest mapping, read together: a confirmation that keeps that
    // mapping records only these rows, under it. The mapping is named only when this structure was built from its
    // columns (one that writes the member's mapping binds the rows it writes).
    rows_digest: review.rowsDigest,
    rows_mapping_id: storedMapping && sameMapping(scopedMapping, storedMapping) ? review.mappingId : null,
  };
}

export type MappedImportRowPreview = {
  id: string;
  payload: { row_index: number; raw_row: JsonRecord; mapped_row: JsonRecord };
};

/**
 * Every raw row of the import with the mapping applied in memory, nothing written: the same
 * dpgf_rows_raw → mapping projection that createMapping persists, read by the import preview
 * (P-16 hours per unit × Q, labour role, controls) before confirmUnifiedImportFlow.
 */
export async function loadMappedImportRowsForPreview(input: {
  import_id: string;
  mapping: SourceToTargetMapping;
}): Promise<MappedImportRowPreview[]> {
  const { supabase, userId, tenantId, isTenantAdmin } = await getAuthenticatedContext();
  await ensureImportAccess(supabase, input.import_id, {
    userId,
    tenantId,
    isTenantAdmin,
  });

  const rows = await loadAllImportRows(supabase, input.import_id, tenantId);
  const scopedMapping = filterMappingToSourceColumns(input.mapping, toSourceColumns(rows));

  return rows.map((row) => {
    const rawRow = asRecord(row.payload) ?? {};
    return {
      id: row.id,
      payload: {
        row_index: row.row_index,
        raw_row: rawRow,
        mapped_row: applyMappingToPayload(rawRow, scopedMapping),
      },
    };
  });
}

/** Targets that let the engine compute a line's price: the supply cost and the hours. */
const COST_OR_HOURS_TARGETS: ReadonlySet<MappingTargetField> = new Set(["unit_price_ht", "labor_hours", "labor_hours_per_unit"]);

export async function suggestMapping(input: { import_id: string }): Promise<MappingSuggestion> {
  const { supabase, userId, tenantId, isTenantAdmin } = await getAuthenticatedContext();
  const importSummary = await ensureImportAccess(supabase, input.import_id, {
    userId,
    tenantId,
    isTenantAdmin,
  });

  const [sampleRows, sourceColumns] = await Promise.all([
    loadImportRows(supabase, input.import_id, tenantId, 100),
    loadAllImportSourceColumns(supabase, input.import_id, tenantId),
  ]);
  const sampleValues = extractSampleValues(sampleRows);
  const sourceColumnsCacheKey = JSON.stringify(
    [...sourceColumns].sort((left, right) => left.localeCompare(right))
  );

  const [memoryRows, templates] = await Promise.all([
    loadMappingMemoryForSuggest(
      supabase,
      tenantId,
      userId,
      isTenantAdmin,
      sourceColumnsCacheKey
    ),
    loadMappingTemplatesForSuggest(supabase, tenantId, userId, isTenantAdmin),
  ]);

  const candidatesBySource = new Map<string, MappingSuggestionCandidate>();
  const profile = detectImportProfile(sourceColumns);
  const templateMatch = findTemplateExactMatch(sourceColumns, templates);
  // 2.3 review: a declared profile states the meaning of its columns. A saved template that
  // contradicts it on one of them (saved before 2.3: "Tps pose unitaire" as line hours, an
  // undeclared majoration) is stale for these columns and is not auto-applied; the profile's
  // suggestions are shown instead. A template that agrees with the profile still wins.
  const exactTemplateMatch =
    templateMatch && profile && templateContradictsProfile(templateMatch.mapping, profile.mapping)
      ? null
      : templateMatch;

  if (exactTemplateMatch) {
    for (const [sourceColumn, targetField] of Object.entries(exactTemplateMatch.mapping)) {
      candidatesBySource.set(sourceColumn, {
        source_column: sourceColumn,
        target_field: targetField,
        score: 1,
        origin: "template",
        usage_count: null,
        memory_confidence: null,
      });
    }
  } else if (sourceColumns.length > 0) {
    const memoryByNormalizedSource = new Map<string, MemoryRow[]>();

    for (const memoryRow of memoryRows) {
      const normalizedSource = normalizeSourceColumnKey(memoryRow.source_column);
      const rowsForSource = memoryByNormalizedSource.get(normalizedSource) ?? [];
      rowsForSource.push(memoryRow);
      memoryByNormalizedSource.set(normalizedSource, rowsForSource);
    }

    for (const sourceColumn of sourceColumns) {
      const normalizedSource = normalizeSourceColumnKey(sourceColumn);
      if (isDpgfComputedColumnToIgnore(sourceColumn, sourceColumns)) {
        continue;
      }

      const memoryCandidates = memoryByNormalizedSource.get(normalizedSource) ?? [];
      const headerGuess = guessTargetFieldWithScore(sourceColumn);

      let bestMemoryCandidate: MappingSuggestionCandidate | null = null;

      for (const memoryCandidate of memoryCandidates) {
        const targetField = memoryCandidate.target_field as MappingTargetField;
        if (!MAPPING_TARGET_FIELD_SET.has(targetField)) continue;
        // P-11: only the header (or a declared profile) states a majoration unit. A unit learnt
        // on another file, such as the OPTIMA additive one, never applies to a bare header.
        if (DECLARED_MAJORATION_TARGETS.has(targetField) && headerGuess?.target !== targetField) continue;

        const computedScore = computeMemorySuggestionScore(memoryCandidate);
        const candidate: MappingSuggestionCandidate = {
          source_column: sourceColumn,
          target_field: targetField,
          score: computedScore.score,
          origin: "memory",
          usage_count: computedScore.usage_count,
          memory_confidence: computedScore.memory_confidence,
        };

        if (
          !bestMemoryCandidate ||
          candidate.score > bestMemoryCandidate.score ||
          (candidate.score === bestMemoryCandidate.score &&
            (candidate.usage_count ?? 0) > (bestMemoryCandidate.usage_count ?? 0)) ||
          (candidate.score === bestMemoryCandidate.score &&
            (candidate.usage_count ?? 0) === (bestMemoryCandidate.usage_count ?? 0) &&
            (candidate.memory_confidence ?? 0) >
              (bestMemoryCandidate.memory_confidence ?? 0))
        ) {
          bestMemoryCandidate = candidate;
        }
      }

      if (bestMemoryCandidate) {
        candidatesBySource.set(sourceColumn, bestMemoryCandidate);
        continue;
      }

      // A numbered bill of quantities often has a plain "Référence" column.
      // Require several distinct hierarchical numbers alongside quantities
      // and a description. Never reinterpret an explicit supplier reference.
      const samples = sampleValues[sourceColumn] ?? [];
      const numbered = /^(?:ref|reference)$/i.test(stripAccents(sourceColumn.trim())) &&
        samples.length >= 2 && samples.every(sample => /^\d{1,4}(?:\.\d{1,4}){1,5}$/.test(sample)) &&
        sourceColumns.some(key => guessTargetFieldWithScore(key)?.target === "designation") &&
        sourceColumns.some(key => guessTargetFieldWithScore(key)?.target === "quantity");
      const heuristicSuggestion = numbered ? { target: "dpgf_number" as const, score: 0.62 } :
        guessTargetFieldWithScore(sourceColumn) ??
        guessContextualDesignation({
          sourceColumn,
          sourceColumns,
          sampleRows,
          sampleValues,
        });
      if (!heuristicSuggestion) continue;

      candidatesBySource.set(sourceColumn, {
        source_column: sourceColumn,
        target_field: heuristicSuggestion.target,
        score: roundScore(heuristicSuggestion.score),
        origin: "heuristic",
        usage_count: null,
        memory_confidence: null,
      });
    }

    for (const sourceColumn of profile?.ignoredColumns ?? []) {
      candidatesBySource.delete(sourceColumn);
    }
    for (const [sourceColumn, targetField] of Object.entries(profile?.mapping ?? {})) {
      candidatesBySource.set(sourceColumn, {
        source_column: sourceColumn,
        target_field: targetField,
        score: PROFILE_SUGGESTION_SCORE,
        origin: "profile",
        usage_count: null,
        memory_confidence: null,
      });
    }
  }

  // An imposed PU replaces the price the engine computes from the supply cost and the hours: beside such columns (a
  // MergeOne export carries its « PU imposé HT » column), it is only ever the estimator's choice, never proposed.
  // A saved template is that choice.
  if (!exactTemplateMatch) {
    const carriesCostOrHours = [...candidatesBySource.values()].some((candidate) =>
      COST_OR_HOURS_TARGETS.has(candidate.target_field));
    for (const [sourceColumn, candidate] of candidatesBySource) {
      if (carriesCostOrHours && candidate.target_field === IMPOSED_PU_MAPPING_TARGET) candidatesBySource.delete(sourceColumn);
    }
  }

  const selectedCandidates = chooseBestCandidatePerTarget(candidatesBySource);
  const suggestions: SourceToTargetMapping = {};
  const confidenceBySource: Record<string, MappingSuggestionConfidence> = {};

  for (const candidate of selectedCandidates.values()) {
    suggestions[candidate.source_column] = candidate.target_field;
    confidenceBySource[candidate.source_column] = {
      target_field: candidate.target_field,
      score: candidate.score,
      band: getConfidenceBand(candidate.score),
      origin: candidate.origin,
      usage_count: candidate.usage_count,
      memory_confidence: candidate.memory_confidence,
    };
  }

  const autoValidation = buildAutoValidationSummary(suggestions, confidenceBySource);
  const importStats = buildMappingImportStats({
    totalRows: importSummary.row_count,
    sourceColumnsCount: sourceColumns.length,
    mappedSourceColumnsCount: Object.keys(suggestions).length,
  });

  return {
    suggestions,
    source_columns: sourceColumns,
    templates,
    sample_values: sampleValues,
    confidence_by_source: confidenceBySource,
    template_exact_match: exactTemplateMatch
      ? {
          id: exactTemplateMatch.template.id,
          name: exactTemplateMatch.template.name,
          supplier_name: exactTemplateMatch.template.supplier_name,
          score: 1,
        }
      : null,
    auto_validation: autoValidation,
    import_stats: importStats,
  };
}

export async function validateMapping(input: { mapping: SourceToTargetMapping }) {
  return computeValidation(input.mapping);
}

export async function findDuplicates(input: {
  import_id: string;
  mapping: SourceToTargetMapping;
  limit: number;
}) {
  const { supabase, userId, tenantId, isTenantAdmin } = await getAuthenticatedContext();
  await ensureImportAccess(supabase, input.import_id, {
    userId,
    tenantId,
    isTenantAdmin,
  });

  const rows = await loadImportRows(supabase, input.import_id, tenantId, input.limit);
  const sourceColumns = toSourceColumns(rows);
  const scopedMapping = filterMappingToSourceColumns(input.mapping, sourceColumns);
  const previewRows = buildPreviewRows(rows, scopedMapping);
  const duplicateGroups = computeDuplicateGroupsFromPreview(previewRows);

  return {
    groups: duplicateGroups,
    total_groups: duplicateGroups.length,
    total_rows_impacted: duplicateGroups.reduce((acc, group) => acc + group.count, 0),
    scanned_rows: previewRows.length,
  };
}

export async function createMapping(input: {
  import_id: string;
  mapping: SourceToTargetMapping;
  template_id?: string | null;
  notes?: string | null;
  save_template: boolean;
  template_name?: string | null;
  supplier_name?: string | null;
}) {
  const { supabase, userId, tenantId, isTenantAdmin } = await getAuthenticatedContext();
  await ensureImportAccess(supabase, input.import_id, {
    userId,
    tenantId,
    isTenantAdmin,
  });

  const rawRows = await loadAllImportRows(supabase, input.import_id, tenantId);
  const sourceColumns = toSourceColumns(rawRows);
  const scopedMapping = filterMappingToSourceColumns(input.mapping, sourceColumns);
  const validation = computeValidation(scopedMapping);
  ensureCreateIsValid(validation);

  const duplicates = await findDuplicates({
    import_id: input.import_id,
    mapping: scopedMapping,
    limit: 10000,
  });

  let resolvedTemplateId = input.template_id ?? null;
  let savedTemplate: TemplateRow | null = null;

  if (input.save_template) {
    if (!input.template_name) {
      throw badRequest("template_name est requis quand save_template=true.");
    }

    savedTemplate = await upsertTemplate(supabase, tenantId, userId, {
      name: input.template_name,
      supplier_name: input.supplier_name ?? null,
      mapping: scopedMapping,
      is_default: false,
    });

    resolvedTemplateId = savedTemplate.id;
  }

  const payload: MappingInsert = {
    import_id: input.import_id,
    template_id: resolvedTemplateId,
    status: "validated",
    column_mapping: scopedMapping,
    required_fields_present: true,
    missing_required_fields: [],
    duplicate_count: duplicates.total_groups,
    notes: input.notes ?? null,
  };

  const { data, error } = await supabase
    .from("dpgf_mappings")
    .insert(payload)
    .select("*")
    .single();

  if (error) {
    throw mapSupabaseError(error, "Impossible de créer le mapping.");
  }

  if (!data) {
    throw internalError("Impossible de créer le mapping.");
  }

  // T-10: Build mapped rows, then delete+insert with safety
  const mappedRowsPayload: MappedRowInsert[] = rawRows.map((row) => {
    const rawRow = asRecord(row.payload) ?? {};
    const mappedRow = applyMappingToPayload(rawRow, scopedMapping);
    const rawRowJson = toJsonValue(rawRow) as Record<string, Json>;
    const mappedRowJson = toJsonValue(mappedRow) as Record<string, Json>;
    const reference = normalizeText(mappedRow.reference ?? mappedRow.hex_code);
    const hexCode = normalizeText(mappedRow.hex_code ?? mappedRow.reference);
    const designation = normalizeText(mappedRow.designation);
    const supplyType = normalizeText(mappedRow.supply_type);
    const hMoMajoration = normalizeText(mappedRow.h_mo_majoration);

    return {
      import_id: input.import_id,
      raw_row_id: row.id,
      status: "mapped",
      payload: {
        raw_row_id: row.id,
        row_index: row.row_index,
        raw_row: rawRowJson,
        mapped_row: mappedRowJson,
        ...mappedRowJson,
        reference: reference || null,
        hex_code: hexCode || null,
        designation: designation || null,
        supply_type: supplyType || null,
        h_mo_majoration: hMoMajoration || null,
      },
    };
  });

  // T-10: Collect existing row IDs before deleting, so we can restore if insert fails
  const { data: existingRows } = await supabase
    .from("dpgf_rows_mapped")
    .select("id")
    .eq("import_id", input.import_id)
    .eq("tenant_id", tenantId);

  const existingRowIds = (existingRows ?? []).map((row) => row.id as string);

  const { error: deleteMappedRowsError } = await supabase
    .from("dpgf_rows_mapped")
    .delete()
    .eq("import_id", input.import_id)
    .eq("tenant_id", tenantId);

  if (deleteMappedRowsError) {
    throw mapSupabaseError(deleteMappedRowsError, "Impossible de rafraîchir les lignes mappées.");
  }

  // The identifiers of the rows this mapping wrote: an import confirmation that writes its mapping records these rows
  // and no other (another tab's writer may still be inserting its own).
  const mappedRowIds: string[] = [];
  if (mappedRowsPayload.length > 0) {
    const pageSize = 500;
    try {
      for (let index = 0; index < mappedRowsPayload.length; index += pageSize) {
        const batch = mappedRowsPayload.slice(index, index + pageSize);
        const { data: insertedRows, error: insertMappedRowsError } = await supabase
          .from("dpgf_rows_mapped")
          .insert(batch)
          .select("id");

        if (insertMappedRowsError) {
          throw mapSupabaseError(
            insertMappedRowsError,
            "Impossible d'enregistrer les lignes mappées."
          );
        }
        if ((insertedRows ?? []).length !== batch.length) {
          throw internalError("Impossible d'enregistrer les lignes mappées.");
        }
        mappedRowIds.push(...(insertedRows ?? []).map((row) => row.id));
      }
    } catch (insertError) {
      // T-10: Insert failed after delete. Log the error with details for recovery.
      console.error(
        `[mappings] createMapping: insert failed after deleting ${existingRowIds.length} rows for import ${input.import_id}. Recovery may be needed.`,
        insertError
      );
      throw insertError;
    }
  }

  await touchMappingMemory(supabase, tenantId, userId, scopedMapping);

  return {
    mapping: data as MappingRow,
    validation,
    duplicates,
    template: savedTemplate,
    mapped_rows_count: mappedRowsPayload.length,
    mapped_row_ids: mappedRowIds,
  };
}

export async function saveTemplate(input: {
  name: string;
  supplier_name?: string | null;
  mapping: SourceToTargetMapping;
  is_default: boolean;
}) {
  const { supabase, userId, tenantId } = await getAuthenticatedContext();

  const validation = computeValidation(input.mapping);
  ensureCreateIsValid(validation);

  const template = await upsertTemplate(supabase, tenantId, userId, {
    name: input.name,
    supplier_name: input.supplier_name ?? null,
    mapping: input.mapping,
    is_default: input.is_default,
  });

  await touchMappingMemory(supabase, tenantId, userId, input.mapping);

  return {
    template,
    validation,
  };
}
