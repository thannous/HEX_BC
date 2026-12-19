import { resolveBriefContext } from "@/lib/affaires/brief-context";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { requestMemo } from "@/lib/supabase/request-memo";
import { randomUUID } from "node:crypto";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import { EstimateEngineUnavailableError, usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";

import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

import { computeEstimateLineValues } from "@/lib/estimate-calculations";
import {
  badRequest,
  conflict,
  internalError,
  mapSupabaseError,
  notFound,
} from "@/lib/http/api-response";
import { getAuthenticatedTenantContext as getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { DEFAULT_TAX_RATE_BP } from "@/lib/estimates/constants";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import {
  assertDraftLockOwnedByCurrentUser,
  assertDraftStatus,
  getVersionAccessOrThrow,
  type VersionAccessQuery,
} from "@/lib/estimates/server-context";
import {
  assignVersionZeroLotKeys,
  matchVersionZeroLotsByLabel,
  normalizeVersionZeroLotKey,
  readVersionZeroLineOrigin,
  type VersionZeroLineOrigin,
} from "@/lib/estimates/version-zero-utils";
import { buildEstimateStructurePreview } from "@/lib/estimates/structure-drafts";
import { isEstimateGenerationExecutionLost, mapEstimateGenerationWriteError, withEstimateGenerationExecution } from "@/lib/estimates/generation-execution";
import { resolveEstimateDraftAi, type EstimateDraftAiGeneration } from "@/lib/estimates/draft-ai-generation";
import type { Database, Json } from "@/types/database";

import type {
  EstimateDraftAiRequest,
  VersionZeroDraftStatus,
  VersionZeroLineReviewStatus,
  VersionZeroLotStatus,
} from "./schemas";
import { assertCanWriteEstimateWorkflows } from "./write-access";
import { getConfidenceLabel, pickStringArray, toJson } from "@/lib/estimates/draft-ai-shared";
import type { VersionZeroDraftSummary } from "@/lib/estimates/editor-read-contracts";
import type {
  VersionZeroReview,
  VersionZeroReviewLine,
  VersionZeroReviewLot,
} from "@/lib/estimates/version-zero-draft-contracts";
import { toNonEmptyString } from "@/lib/value-guards";

type Supabase = SupabaseClient<Database>;
type JsonRecord = Record<string, unknown>;
type TenantRole = Database["public"]["Enums"]["tenant_role"];
type EstimateVersionRow = Database["public"]["Tables"]["estimate_versions"]["Row"];
type EstimateVersionZeroDraftRow =
  Database["public"]["Tables"]["estimate_version_zero_drafts"]["Row"];
type EstimateVersionZeroLotRow =
  Database["public"]["Tables"]["estimate_version_zero_lots"]["Row"];
type EstimateVersionZeroLotInsert =
  Database["public"]["Tables"]["estimate_version_zero_lots"]["Insert"];
type EstimateVersionZeroLineRow =
  Database["public"]["Tables"]["estimate_version_zero_lines"]["Row"];
type EstimateVersionZeroLineInsert =
  Database["public"]["Tables"]["estimate_version_zero_lines"]["Insert"];
type EstimateVersionZeroApplicationInsert =
  Database["public"]["Tables"]["estimate_version_zero_applications"]["Insert"];
type MaterializeVersionZeroDraftRpcResult =
  Database["public"]["Functions"]["materialize_estimate_version_zero_draft"]["Returns"][number];

type AuthenticatedContext = {
  supabase: Supabase;
  userId: string;
  tenantId: string;
  tenantRole: TenantRole;
};

type EmbeddedProjectAccess = {
  id: string;
  tenant_id: string;
  user_id: string;
  name: string;
  reference: string | null;
  client_name: string | null;
  notes: string | null;
  is_archived: boolean;
};

type VersionAccessRow = Pick<
  EstimateVersionRow,
  | "id"
  | "project_id"
  | "status"
  | "margin_multiplier"
  | "tax_rate_bp"
  | "updated_at"
  | "calc_engine_version"
> & {
  estimate_projects: EmbeddedProjectAccess | EmbeddedProjectAccess[] | null;
};


type AffaireBriefRow = {
  id: string;
  tenant_id: string;
  project_id: string;
  status: string;
  summary: string;
  project_object: string;
  scope: unknown;
  lots: unknown;
  assumptions: unknown;
  vigilance_points: unknown;
  missing_elements: unknown;
  updated_at: string;
};

type AffaireBriefSourceLinkRow = {
  source_document_id: string;
  block_key: string;
  entry_index: number;
  source_file_name: string;
  rationale: string | null;
};

type EstimateItemRow = Database["public"]["Tables"]["estimate_items"]["Row"] & {
  source_provider?: string | null;
  source_job_id?: string | null;
  source_file_name?: string | null;
  source_page?: number | null;
  source_metadata?: Json | null;
  source_extracted_at?: string | null;
};

export type VersionZeroReviewEvidence = {
  type: "fact" | "hypothesis" | "inference" | "risk";
  text: string;
};

export type {
  VersionZeroDraftSummary,
  VersionZeroReview,
  VersionZeroReviewLine,
  VersionZeroReviewLot,
};

type InternalVersionZeroLine = {
  generationOrigin: VersionZeroLineOrigin;
  proposedTitle: string;
  proposedDescription: string | null;
  proposedQuantity: number | null;
  proposedUnit: string | null;
  confidence: number;
  provenance: string[];
  facts: string[];
  hypotheses: string[];
  inferences: string[];
  missingSignals: string[];
  riskSignals: string[];
};

type InternalVersionZeroLot = {
  key: string;
  label: string;
  order: number;
  status: VersionZeroLotStatus;
  confidence: number | null;
  provenance: string[];
  facts: string[];
  hypotheses: string[];
  inferences: string[];
  missingSignals: string[];
  riskSignals: string[];
  lines: InternalVersionZeroLine[];
};

type InternalVersionZeroGeneration = {
  lots: InternalVersionZeroLot[];
  summaryText: string | null;
  generationMetadata: JsonRecord;
};

type VersionZeroGeminiLine = {
  title: string;
  description: string | null;
  quantity: number | null;
  unit: string | null;
  confidence: number;
  provenance: string[];
  facts: string[];
  hypotheses: string[];
  inferences: string[];
  missing_signals: string[];
  risk_signals: string[];
};

type VersionZeroGeminiLot = {
  lot_label: string;
  status: VersionZeroLotStatus;
  confidence: number;
  provenance: string[];
  facts: string[];
  hypotheses: string[];
  inferences: string[];
  missing_signals: string[];
  risk_signals: string[];
  lines: VersionZeroGeminiLine[];
};

const VERSION_ZERO_ACTIVE_STATUSES: VersionZeroDraftStatus[] = [
  "ia_a_revoir",
  "ready_for_version",
];
const VERSION_ZERO_TERMINAL_STATUSES: VersionZeroDraftStatus[] = [
  "materialized",
  "discarded",
  "superseded",
];
const VERSION_ZERO_PROMPT_VERSION = "est384-v1";

const VersionZeroGeminiSchema = z.object({
  summary: z.union([z.string().trim().min(1).max(400), z.null()]).default(null),
  lots: z
    .array(
      z.object({
        lot_label: z.string().trim().min(1).max(160),
        status: z.enum(["generated", "partial", "missing"]).default("partial"),
        confidence: z.number().min(0).max(1).default(0.55),
        provenance: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
        facts: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
        hypotheses: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
        inferences: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
        missing_signals: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
        risk_signals: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
        lines: z
          .array(
            z.object({
              title: z.string().trim().min(1).max(240),
              description: z.union([z.string().trim().min(1).max(500), z.null()]).default(null),
              quantity: z.union([z.number().min(0), z.null()]).default(null),
              unit: z.union([z.string().trim().min(1).max(40), z.null()]).default(null),
              confidence: z.number().min(0).max(1).default(0.55),
              provenance: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
              facts: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
              hypotheses: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
              inferences: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
              missing_signals: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
              risk_signals: z.array(z.string().trim().min(1).max(240)).max(8).default([]),
            })
          )
          .max(12)
          .default([]),
      })
    )
    .max(50)
    .default([]),
});

function uniqueStrings(values: Array<string | null | undefined>) {
  const seen = new Set<string>();
  const result: string[] = [];

  values.forEach((value) => {
    const normalized = toNonEmptyString(value);
    if (!normalized) return;
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(normalized);
  });

  return result;
}

function clampConfidence(value: number | null | undefined) {
  if (!Number.isFinite(value ?? Number.NaN)) return 0.45;
  return Math.max(0, Math.min(1, Number(value)));
}

function toJsonRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as JsonRecord;
}

function readStringArrayFromJson(value: Json) {
  return pickStringArray(value, 64);
}

function extractLotMetadata(row: EstimateVersionZeroLotRow) {
  return toJsonRecord(row.metadata);
}

function extractLineMetadata(row: EstimateVersionZeroLineRow) {
  return toJsonRecord(row.metadata);
}

const VERSION_ZERO_VERSION_ACCESS: VersionAccessQuery = {
  mode: "owner_or_admin_on_active_project",
  versionColumns: "id, project_id, status, margin_multiplier, tax_rate_bp, updated_at, calc_engine_version",
  projectColumns: "name, reference, client_name, notes",
};

async function assertVersionIsEmpty(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
}) {
  const { count, error } = await input.supabase
    .from("estimate_items")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", input.tenantId)
    .eq("version_id", input.versionId);

  if (error) {
    throw mapSupabaseError(error, "Impossible de vérifier le contenu de la version.");
  }

  if ((count ?? 0) > 0) {
    throw conflict(
      "La V0 ne peut être générée ou appliquée que sur une version brouillon vide.",
      { versionId: input.versionId, itemCount: count ?? 0 },
      "EST384_VERSION_NOT_EMPTY"
    );
  }

  return true;
}

async function loadConfirmedBrief(input: {
  supabase: Supabase;
  projectId: string;
  briefId?: string | null;
}) {
  let query = input.supabase
    .from("affaire_briefs" as never)
    .select(
      "id, tenant_id, project_id, status, summary, project_object, generation_metadata, scope, lots, received_pieces, assumptions, vigilance_points, missing_elements, updated_at" as never
    )
    .eq("project_id", input.projectId)
    .eq("status", "confirme");

  if (input.briefId) {
    query = query.eq("id", input.briefId);
  }

  const response = await query
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (response.error) {
    throw mapSupabaseError(response.error, "Impossible de charger le brief confirme.");
  }

  return response.data ? resolveBriefContext(response.data as AffaireBriefRow) : null;
}

async function loadBriefSourceLinks(input: {
  supabase: Supabase;
  briefId: string;
}) {
  const response = await input.supabase
    .from("affaire_brief_source_links" as never)
    .select(
      "source_document_id, block_key, entry_index, source_file_name, rationale" as never
    )
    .eq("brief_id", input.briefId)
    .order("block_key", { ascending: true })
    .order("entry_index", { ascending: true });

  if (response.error) {
    throw mapSupabaseError(
      response.error,
      "Impossible de charger la provenance du brief confirme."
    );
  }

  return (response.data ?? []) as AffaireBriefSourceLinkRow[];
}

function filterRelevantEntries(entries: string[], lotLabel: string, fallbackLimit = 2) {
  const normalizedLot = normalizeVersionZeroLotKey(lotLabel);
  const relevant = entries.filter((entry) =>
    normalizeVersionZeroLotKey(entry).includes(normalizedLot) ||
    normalizedLot.includes(normalizeVersionZeroLotKey(entry))
  );
  return relevant.length > 0 ? relevant : entries.slice(0, fallbackLimit);
}

function buildFallbackLots(input: {
  brief: AffaireBriefRow;
  sourceLinks: AffaireBriefSourceLinkRow[];
  lotLabels: string[];
}) {
  const scope = pickStringArray(input.brief.scope, 16);
  const assumptions = pickStringArray(input.brief.assumptions, 8);
  const vigilancePoints = pickStringArray(input.brief.vigilance_points, 8);
  const missingElements = pickStringArray(input.brief.missing_elements, 8);
  const sourceFiles = uniqueStrings(input.sourceLinks.map((link) => link.source_file_name));

  return input.lotLabels.map((lotLabel, index) => {
    const relevantScope = filterRelevantEntries(scope, lotLabel, 2);
    const relevantMissing = filterRelevantEntries(missingElements, lotLabel, 2);
    const relevantVigilance = filterRelevantEntries(vigilancePoints, lotLabel, 2);
    const lotAssumptions = assumptions.slice(0, 2);
    const provenance = uniqueStrings([
      ...sourceFiles.slice(0, 3).map((name) => `Brief confirme: ${name}`),
      input.brief.summary,
    ]);
    const facts = uniqueStrings([
      input.brief.project_object,
      ...relevantScope,
    ]).slice(0, 4);
    const hypotheses = uniqueStrings([
      ...lotAssumptions,
      relevantScope.length === 0 ? `Le perimetre détaillé du lot ${lotLabel} reste à confirmer.` : null,
    ]).slice(0, 4);
    const inferences = uniqueStrings([
      relevantScope.length > 0
        ? `Le lot ${lotLabel} doit être structure à partir des éléments explicites du brief.`
        : `Le lot ${lotLabel} necessite une decomposition manuelle complémentaire.`,
    ]);
    const riskSignals = uniqueStrings([
      ...relevantVigilance,
      "Aucun prix automatique n'est propose par EST-384 sans validation humaine.",
    ]).slice(0, 4);
    const missingSignals = uniqueStrings([
      ...relevantMissing,
      relevantScope.length === 0 ? `Manque de détails operatoires pour le lot ${lotLabel}.` : null,
    ]).slice(0, 4);

    const lines: InternalVersionZeroLine[] =
      relevantScope.length > 0
        ? relevantScope.slice(0, 3).map((entry, lineIndex) => ({
            generationOrigin: "brief",
            proposedTitle:
              lineIndex === 0
                ? `${lotLabel} - prestation principale`
                : `${lotLabel} - poste ${lineIndex + 1}`,
            proposedDescription: entry,
            proposedQuantity: null,
            proposedUnit: null,
            confidence: relevantMissing.length === 0 ? 0.63 : 0.52,
            provenance,
            facts: uniqueStrings([entry, input.brief.project_object]).slice(0, 3),
            hypotheses: [...hypotheses],
            inferences: [...inferences],
            missingSignals: [...missingSignals],
            riskSignals: [...riskSignals],
          }))
        : [
            {
              generationOrigin: "brief",
              proposedTitle: `${lotLabel} - chiffrage à consolider`,
              proposedDescription:
                "Lot identifie dans le brief confirme, mais decomposition détaillée à revoir.",
              proposedQuantity: null,
              proposedUnit: null,
              confidence: 0.38,
              provenance,
              facts,
              hypotheses,
              inferences,
              missingSignals,
              riskSignals,
            },
          ];

    const confidence =
      lines.length > 0
        ? lines.reduce((total, line) => total + line.confidence, 0) / lines.length
        : null;
    const hasMissingCoverage = relevantMissing.length > 0 || relevantScope.length === 0;

    return {
      key: normalizeVersionZeroLotKey(lotLabel),
      label: lotLabel,
      order: index,
      status: lines.length === 0 ? "missing" : hasMissingCoverage ? "partial" : "generated",
      confidence,
      provenance,
      facts,
      hypotheses,
      inferences,
      missingSignals,
      riskSignals,
      lines,
    } satisfies InternalVersionZeroLot;
  });
}

async function generateModelLots(input: {
  ai: NonNullable<EstimateDraftAiGeneration>;
  requireExecution: () => Promise<void>;
  projectName: string;
  brief: AffaireBriefRow;
  sourceLinks: AffaireBriefSourceLinkRow[];
  lotLabels: string[];
}) {
  if (input.lotLabels.length === 0) {
    return null;
  }

  const sourceFiles = uniqueStrings(input.sourceLinks.map((link) => link.source_file_name));
  const prompt = [
    "Tu prepares une V0 de devis batiment relue par un humain.",
    "Contraintes obligatoires:",
    "- distinguer faits, hypothèses et inferences",
    "- ne proposer aucun prix",
    "- quantité et unité peuvent être null si inconnues",
    "- si le brief est incomplet, utiliser status partial ou missing",
    "- produire des lignes courtes, auditables et explicables",
    "",
    `Projet: ${input.projectName}`,
    `Resume brief: ${input.brief.summary}`,
    `Objet: ${input.brief.project_object}`,
    `Lots cibles: ${input.lotLabels.join(", ")}`,
    `Scope: ${pickStringArray(input.brief.scope, 12).join(" | ") || "aucun"}`,
    `Hypothèses: ${pickStringArray(input.brief.assumptions, 8).join(" | ") || "aucune"}`,
    `Vigilance: ${pickStringArray(input.brief.vigilance_points, 8).join(" | ") || "aucune"}`,
    `Manquants: ${pickStringArray(input.brief.missing_elements, 8).join(" | ") || "aucun"}`,
    `Fichiers source: ${sourceFiles.join(", ") || "non renseignés"}`,
  ].join("\n");

  return input.ai.generate("lots", {
    prompt,
    schema: VersionZeroGeminiSchema,
    timeoutMs: 25_000,
    context: {
      promptVersion: VERSION_ZERO_PROMPT_VERSION,
    },
  }, input.requireExecution);
}

function mergeGeneratedLots(input: {
  fallbackLots: InternalVersionZeroLot[];
  aiLots: VersionZeroGeminiLot[] | null;
}) {
  if (!input.aiLots || input.aiLots.length === 0) {
    return input.fallbackLots;
  }

  return matchVersionZeroLotsByLabel(input.fallbackLots, input.aiLots).map(
    ({ fallbackLot, generatedLot: aiLot }) => {
      if (!aiLot) {
        return fallbackLot;
      }

      const lines =
        aiLot.lines.length > 0
          ? aiLot.lines.map((line): InternalVersionZeroLine => ({
              generationOrigin: "model",
              proposedTitle: line.title,
              proposedDescription: line.description,
              proposedQuantity: line.quantity,
              proposedUnit: line.unit,
              confidence: clampConfidence(line.confidence),
              provenance: uniqueStrings([...line.provenance, ...fallbackLot.provenance]).slice(
                0,
                8
              ),
              facts: uniqueStrings([...line.facts, ...fallbackLot.facts]).slice(0, 8),
              hypotheses: uniqueStrings([
                ...line.hypotheses,
                ...fallbackLot.hypotheses,
              ]).slice(0, 8),
              inferences: uniqueStrings([
                ...line.inferences,
                ...fallbackLot.inferences,
              ]).slice(0, 8),
              missingSignals: uniqueStrings([
                ...line.missing_signals,
                ...fallbackLot.missingSignals,
              ]).slice(0, 8),
              riskSignals: uniqueStrings([
                ...line.risk_signals,
                ...fallbackLot.riskSignals,
              ]).slice(0, 8),
            }))
          : fallbackLot.lines;

      return {
        ...fallbackLot,
        status:
          aiLot.status ??
          (lines.length === 0
            ? "missing"
            : fallbackLot.missingSignals.length > 0
              ? "partial"
              : "generated"),
        confidence: clampConfidence(aiLot.confidence),
        provenance: uniqueStrings([...aiLot.provenance, ...fallbackLot.provenance]).slice(0, 8),
        facts: uniqueStrings([...aiLot.facts, ...fallbackLot.facts]).slice(0, 8),
        hypotheses: uniqueStrings([
          ...aiLot.hypotheses,
          ...fallbackLot.hypotheses,
        ]).slice(0, 8),
        inferences: uniqueStrings([
          ...aiLot.inferences,
          ...fallbackLot.inferences,
        ]).slice(0, 8),
        missingSignals: uniqueStrings([
          ...aiLot.missing_signals,
          ...fallbackLot.missingSignals,
        ]).slice(0, 8),
        riskSignals: uniqueStrings([
          ...aiLot.risk_signals,
          ...fallbackLot.riskSignals,
        ]).slice(0, 8),
        lines,
      } satisfies InternalVersionZeroLot;
    }
  );
}

function computeDraftCounts(input: { lots: VersionZeroReviewLot[] }) {
  const counts = {
    lots: input.lots.length,
    lines: 0,
    pending: 0,
    accepted: 0,
    edited: 0,
    rejected: 0,
    missingLots: 0,
    partialLots: 0,
    lowConfidenceLines: 0,
  };

  input.lots.forEach((lot) => {
    if (lot.status === "missing") counts.missingLots += 1;
    if (lot.status === "partial") counts.partialLots += 1;

    lot.lines.forEach((line) => {
      counts.lines += 1;
      if (line.reviewStatus === "pending") counts.pending += 1;
      if (line.reviewStatus === "accepted") counts.accepted += 1;
      if (line.reviewStatus === "edited") counts.edited += 1;
      if (line.reviewStatus === "rejected") counts.rejected += 1;
      if (line.confidence < 0.55) counts.lowConfidenceLines += 1;
    });
  });

  return counts;
}

function buildSummaryPayload(input: { lots: InternalVersionZeroLot[]; summaryText: string | null }) {
  const counts = {
    lot_count: input.lots.length,
    line_count: input.lots.reduce((total, lot) => total + lot.lines.length, 0),
    missing_lot_count: input.lots.filter((lot) => lot.status === "missing").length,
    partial_lot_count: input.lots.filter((lot) => lot.status === "partial").length,
    low_confidence_line_count: input.lots.reduce(
      (total, lot) => total + lot.lines.filter((line) => line.confidence < 0.55).length,
      0
    ),
    summary_text: input.summaryText,
  };

  return counts satisfies JsonRecord;
}

async function persistGeneratedDraft(input: {
  supabase: Supabase;
  versionId: string;
  token: string;
  briefId: string | null;
  selectedLots: string[];
  generation: InternalVersionZeroGeneration;
}) {
  const lotRows = input.generation.lots.map((lot) => ({
    id: randomUUID(),
    lot_key: lot.key,
    lot_order: lot.order,
    lot_label: lot.label,
    status: lot.status,
    confidence: lot.confidence,
    provenance: {
      items: lot.provenance,
    },
    risk_signals: lot.riskSignals,
    metadata: {
      facts: lot.facts,
      hypotheses: lot.hypotheses,
      inferences: lot.inferences,
      missing_signals: lot.missingSignals,
    },
  })) satisfies Omit<EstimateVersionZeroLotInsert, "tenant_id" | "project_id" | "version_id" | "draft_id">[];

  const lineRows = input.generation.lots.flatMap((lot, lotIndex) =>
    lot.lines.map((line, index) => ({
      lot_id: lotRows[lotIndex].id,
      line_order: index,
      review_status: "pending" as const,
      proposed_title: line.proposedTitle,
      proposed_description: line.proposedDescription,
      proposed_quantity: line.proposedQuantity,
      proposed_unit: line.proposedUnit,
      confidence: line.confidence,
      provenance: {
        items: line.provenance,
      },
      facts: line.facts,
      hypotheses: line.hypotheses,
      inferences: line.inferences,
      missing_signals: line.missingSignals,
      metadata: {
        risk_signals: line.riskSignals,
        generation_origin: line.generationOrigin,
      },
    }))
  ) satisfies Omit<EstimateVersionZeroLineInsert, "tenant_id" | "project_id" | "version_id" | "draft_id">[];

  const { data, error } = await input.supabase.rpc("persist_estimate_v0_generation", {
    p_version_id: input.versionId,
    p_token: input.token,
    p_draft: toJson({
      brief_id: input.briefId,
      summary: buildSummaryPayload({ lots: input.generation.lots, summaryText: input.generation.summaryText }),
      generation_metadata: toJson(input.generation.generationMetadata),
      selected_lots: input.selectedLots,
    }),
    p_lots: toJson(lotRows),
    p_lines: toJson(lineRows),
  });
  if (error) throw mapEstimateGenerationWriteError(error, "Impossible d’enregistrer le brouillon V0.");
  if (!data) throw internalError("Impossible d’enregistrer le brouillon V0.");
  return data;
}

function toSummaryText(value: Json) {
  const record = toJsonRecord(value);
  return toNonEmptyString(
    typeof record.summary_text === "string" ? record.summary_text : null
  );
}

function parseSelectedLots(value: Json) {
  return readStringArrayFromJson(value);
}

async function loadRelevantDrafts(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
}) {
  const { data, error } = await readAllRows(() => input.supabase
    .from("estimate_version_zero_drafts")
    .select("*", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .eq("version_id", input.versionId)
    .order("created_at", { ascending: false }));

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les snapshots V0.");
  }

  return (data ?? []) as EstimateVersionZeroDraftRow[];
}

async function loadDraftOrThrow(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
  draftId?: string | null;
}) {
  const drafts = await loadRelevantDrafts(input);
  const draft =
    (input.draftId
      ? drafts.find((entry) => entry.id === input.draftId)
      : drafts.find((entry) => VERSION_ZERO_ACTIVE_STATUSES.includes(entry.status)) ??
        drafts[0]) ?? null;

  if (!draft) {
    throw notFound("Snapshot V0 introuvable.", undefined, "EST384_DRAFT_NOT_FOUND");
  }

  return draft;
}

function normalizeReviewLine(row: EstimateVersionZeroLineRow): VersionZeroReviewLine {
  const metadata = extractLineMetadata(row);
  const effective =
    row.review_status === "edited"
      ? {
          title: toNonEmptyString(row.edited_title) ?? row.proposed_title,
          description:
            row.edited_description !== null ? row.edited_description : row.proposed_description,
          quantity:
            row.edited_quantity !== null ? Number(row.edited_quantity) : row.proposed_quantity,
          unit: row.edited_unit !== null ? row.edited_unit : row.proposed_unit,
        }
      : {
          title: row.proposed_title,
          description: row.proposed_description,
          quantity: row.proposed_quantity,
          unit: row.proposed_unit,
        };

  return {
    id: row.id,
    lotId: row.lot_id,
    order: row.line_order,
    reviewStatus: row.review_status,
    generationOrigin: readVersionZeroLineOrigin(metadata.generation_origin),
    confidence: clampConfidence(row.confidence),
    confidenceLabel: getConfidenceLabel(clampConfidence(row.confidence)),
    proposed: {
      title: row.proposed_title,
      description: row.proposed_description,
      quantity: row.proposed_quantity,
      unit: row.proposed_unit,
    },
    edited: {
      title: row.edited_title,
      description: row.edited_description,
      quantity: row.edited_quantity,
      unit: row.edited_unit,
    },
    effective,
    provenance: readStringArrayFromJson(toJsonRecord(row.provenance).items as Json),
    facts: readStringArrayFromJson(row.facts),
    hypotheses: readStringArrayFromJson(row.hypotheses),
    inferences: readStringArrayFromJson(row.inferences),
    missingSignals: readStringArrayFromJson(row.missing_signals),
    riskSignals: readStringArrayFromJson(metadata.risk_signals as Json),
    materializedEstimateItemId: row.materialized_estimate_item_id,
  };
}

function normalizeReviewLot(input: {
  row: EstimateVersionZeroLotRow;
  lines: EstimateVersionZeroLineRow[];
}) {
  const metadata = extractLotMetadata(input.row);
  return {
    id: input.row.id,
    key: input.row.lot_key,
    label: input.row.lot_label,
    order: input.row.lot_order,
    status: input.row.status,
    confidence:
      input.row.confidence === null ? null : clampConfidence(input.row.confidence),
    provenance: readStringArrayFromJson(toJsonRecord(input.row.provenance).items as Json),
    facts: readStringArrayFromJson(metadata.facts as Json),
    hypotheses: readStringArrayFromJson(metadata.hypotheses as Json),
    inferences: readStringArrayFromJson(metadata.inferences as Json),
    missingSignals: readStringArrayFromJson(metadata.missing_signals as Json),
    riskSignals: readStringArrayFromJson(input.row.risk_signals),
    lines: input.lines
      .sort((left, right) => left.line_order - right.line_order)
      .map(normalizeReviewLine),
  } satisfies VersionZeroReviewLot;
}

async function loadReviewLots(input: {
  supabase: Supabase;
  tenantId: string;
  draftId: string;
}) {
  const [lotsResponse, linesResponse] = await Promise.all([
    input.supabase
      .from("estimate_version_zero_lots")
      .select("*")
      .eq("tenant_id", input.tenantId)
      .eq("draft_id", input.draftId)
      .order("lot_order", { ascending: true }),
    input.supabase
      .from("estimate_version_zero_lines")
      .select("*")
      .eq("tenant_id", input.tenantId)
      .eq("draft_id", input.draftId)
      .order("line_order", { ascending: true }),
  ]);

  if (lotsResponse.error) {
    throw mapSupabaseError(lotsResponse.error, "Impossible de charger les lots V0.");
  }
  if (linesResponse.error) {
    throw mapSupabaseError(linesResponse.error, "Impossible de charger les lignes V0.");
  }

  const lineRows = (linesResponse.data ?? []) as EstimateVersionZeroLineRow[];
  const linesByLotId = new Map<string, EstimateVersionZeroLineRow[]>();
  lineRows.forEach((line) => {
    const current = linesByLotId.get(line.lot_id) ?? [];
    current.push(line);
    linesByLotId.set(line.lot_id, current);
  });

  return ((lotsResponse.data ?? []) as EstimateVersionZeroLotRow[]).map((row) =>
    normalizeReviewLot({
      row,
      lines: linesByLotId.get(row.id) ?? [],
    })
  );
}

async function refreshDraftStatus(input: {
  supabase: Supabase;
  tenantId: string;
  draft: EstimateVersionZeroDraftRow;
  lots: VersionZeroReviewLot[];
}) {
  if (
    VERSION_ZERO_TERMINAL_STATUSES.includes(input.draft.status) ||
    input.lots.length === 0
  ) {
    return input.draft.status;
  }

  const counts = computeDraftCounts({ lots: input.lots });
  const nextStatus: VersionZeroDraftStatus =
    counts.pending === 0 ? "ready_for_version" : "ia_a_revoir";

  if (nextStatus === input.draft.status) {
    return input.draft.status;
  }

  const { error } = await input.supabase
    .from("estimate_version_zero_drafts")
    .update({
      status: nextStatus,
      summary: {
        ...toJsonRecord(input.draft.summary),
        pending_count: counts.pending,
        accepted_count: counts.accepted,
        edited_count: counts.edited,
        rejected_count: counts.rejected,
      },
    })
    .eq("tenant_id", input.tenantId)
    .eq("id", input.draft.id);

  if (error) {
    throw mapSupabaseError(error, "Impossible de synchroniser le statut V0.");
  }

  return nextStatus;
}

async function buildDraftSummary(input: {
  context: AuthenticatedContext;
  version: VersionAccessRow;
  project: EmbeddedProjectAccess;
}) {
  const [confirmedBrief, drafts, isVersionEmpty] = await Promise.all([
    loadConfirmedBrief({
      supabase: input.context.supabase,
      projectId: input.project.id,
    }),
    loadRelevantDrafts({
      supabase: input.context.supabase,
      tenantId: input.context.tenantId,
      versionId: input.version.id,
    }),
    (async () => {
      // Only the summary asks about presence. The write guard still needs the exact count.
      const { data, error } = await input.context.supabase
        .from("estimate_items")
        .select("id")
        .eq("tenant_id", input.context.tenantId)
        .eq("version_id", input.version.id)
        .limit(1);

      if (error) {
        throw mapSupabaseError(error, "Impossible de vérifier le contenu de la version.");
      }

      if (!Array.isArray(data)) {
        throw internalError("Impossible de vérifier le contenu de la version.");
      }
      return data.length === 0;
    })(),
  ]);

  const activeDraft =
    drafts.find((draft) => VERSION_ZERO_ACTIVE_STATUSES.includes(draft.status)) ?? null;

  let activeDraftSummary: VersionZeroDraftSummary["activeDraft"] = null;
  if (activeDraft) {
    const lots = await loadReviewLots({
      supabase: input.context.supabase,
      tenantId: input.context.tenantId,
      draftId: activeDraft.id,
    });
    const counts = computeDraftCounts({ lots });
    const nextStatus = await refreshDraftStatus({
      supabase: input.context.supabase,
      tenantId: input.context.tenantId,
      draft: activeDraft,
      lots,
    });

    activeDraftSummary = {
      id: activeDraft.id,
      status: nextStatus,
      createdAt: activeDraft.created_at,
      materializedAt: activeDraft.materialized_at,
      selectedLots: parseSelectedLots(activeDraft.selected_lots),
      counts,
      summaryText: toSummaryText(activeDraft.summary),
      state: "active",
    };
  }

  return {
    versionId: input.version.id,
    projectId: input.project.id,
    hasConfirmedBrief: Boolean(confirmedBrief),
    confirmedBriefId: confirmedBrief?.id ?? null,
    isVersionEmpty,
    canGenerate:
      confirmedBrief !== null && isVersionEmpty && input.version.status === "draft",
    availableLots: uniqueStrings(pickStringArray(confirmedBrief?.lots ?? [], 20)),
    activeDraft: activeDraftSummary,
  } satisfies VersionZeroDraftSummary;
}

async function loadVersionZeroDraftSummary(versionId: string) {
  const context = await getAuthenticatedContext();
  const { version, project } = await getVersionAccessOrThrow<VersionAccessRow, EmbeddedProjectAccess>(
    context.supabase,
    versionId,
    context,
    VERSION_ZERO_VERSION_ACCESS
  );

  return buildDraftSummary({
    context,
    version,
    project,
  });
}

// Per request and member, on the version id. The approval projection between its two readers writes only approval
// columns (never status, which canGenerate reads) and the draft-status refresh runs inside this call, whose answer
// already carries the refreshed status.
const readRequestVersionZeroDraftSummary = requestMemo(loadVersionZeroDraftSummary);

/** The version's V0 summary, read once per server request (approval and send gating both ask for it). */
export function fetchVersionZeroDraftSummary(input: { versionId: string }) {
  return readRequestVersionZeroDraftSummary(input.versionId);
}

export async function generateVersionZeroDraft(input: {
  versionId: string;
  briefId?: string | null;
  selectedLots?: string[];
  ai: EstimateDraftAiRequest;
}) {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, tenantId, userId } = context;
  const { version, project } = await getVersionAccessOrThrow<VersionAccessRow, EmbeddedProjectAccess>(
    supabase,
    input.versionId,
    context,
    VERSION_ZERO_VERSION_ACCESS
  );
  // Lot 2, sous-lot 2.8 (P-14) : refusée dans une v3 pendant le lot 2, avec le message nommé.
  if (usesPerUnitLabor(resolveEstimateEngineVersion(version))) throw new EstimateEngineUnavailableError();

  assertDraftStatus(version.status);
  const draftLock = { supabase, tenantId, versionId: input.versionId, userId };
  const pageLock = await assertDraftLockOwnedByCurrentUser(draftLock);
  await assertVersionIsEmpty({
    supabase,
    tenantId,
    versionId: input.versionId,
  });

  const brief = await loadConfirmedBrief({
    supabase,
    projectId: project.id,
    briefId: input.briefId ?? null,
  });

  if (!brief) {
    throw conflict(
      "Un brief confirme est requis pour générer la V0.",
      { projectId: project.id },
      "EST384_CONFIRMED_BRIEF_REQUIRED"
    );
  }

  const ai = await resolveEstimateDraftAi({ tenantId, userId }, input.ai);

  return withEstimateGenerationExecution({
    supabase,
    versionId: input.versionId,
    operation: "version_zero_draft",
    pageSessionId: pageLock.session_id,
    useAi: ai !== null,
    run: async (execution) => {
      const sourceLinks = await loadBriefSourceLinks({ supabase, briefId: brief.id });
      const currentPageLock = await assertDraftLockOwnedByCurrentUser(draftLock);
      // V0 uses structure suggestions as input, without replacing a standalone pending preview.
      const structurePreview = await withEstimateGenerationExecution({
        supabase,
        versionId: input.versionId,
        operation: "structure_draft",
        pageSessionId: currentPageLock.session_id,
        useAi: ai !== null,
        run: (structureExecution) => buildEstimateStructurePreview({
          supabase, tenantId, project, version, ai,
          requireExecution: async () => {
            await structureExecution.requireActive();
            await execution.requireActive();
          },
        }),
      }).catch((error: unknown) => {
        if (ai?.source === "personal_api_key" || isEstimateGenerationExecutionLost(error)) throw error;
        return null;
      });

      const structureLots = structurePreview?.nodes
        .filter((node) => node.parent_id === null)
        .map((node) => node.label) ?? [];
      const briefLots = pickStringArray(brief.lots, 20);
      const availableLots = uniqueStrings([...briefLots, ...structureLots]);
      const selectedLots = input.selectedLots?.length ? uniqueStrings(input.selectedLots) : availableLots;

      if (selectedLots.length === 0) {
        throw badRequest(
          "Aucun lot exploitable n'a été trouvé dans le brief confirmé.",
          undefined,
          "EST384_NO_LOTS"
        );
      }

      const fallbackLots = buildFallbackLots({ brief, sourceLinks, lotLabels: selectedLots });
      let aiResult = null;
      let failure: unknown = null;
      if (ai) {
        try {
          aiResult = await generateModelLots({
            ai, requireExecution: execution.requireActive,
            projectName: project.name, brief, sourceLinks, lotLabels: selectedLots,
          });
        } catch (error) {
          if (ai.source === "personal_api_key" || isEstimateGenerationExecutionLost(error)) throw error;
          failure = error;
        }
      }

      const lots = assignVersionZeroLotKeys(
        mergeGeneratedLots({ fallbackLots, aiLots: aiResult?.data?.lots ?? null })
      );
      const lines = lots.flatMap((lot) => lot.lines);
      const spentNanoUsd = ai?.spentNanoUsd ?? null;
      const generation: InternalVersionZeroGeneration = {
        lots,
        summaryText: lines.some((line) => line.generationOrigin === "model")
          ? aiResult?.data?.summary ?? null
          : `V0 générée sur ${lots.length} lot(s), à revoir avant toute application.`,
        generationMetadata: {
          model: aiResult?.model ?? null,
          prompt_version: aiResult?.promptVersion ?? VERSION_ZERO_PROMPT_VERSION,
          used_fallback: lines.some((line) => line.generationOrigin === "brief"),
          structure_used_fallback: structurePreview?.metadata.used_fallback ?? null,
          billing_source: ai?.source ?? null,
          reasoning_effort: ai?.preferences.reasoningEffort ?? null,
          token_count: aiResult?.tokenCount ?? null,
          cost_cents: spentNanoUsd === null ? aiResult?.costCents ?? null : Math.round(spentNanoUsd / 10_000_000),
          cost_nano_usd: spentNanoUsd,
          duration_ms: aiResult?.durationMs ?? null,
          source_file_names: uniqueStrings(sourceLinks.map((entry) => entry.source_file_name)),
          selected_lots: selectedLots,
          structure_preview_root_count: structureLots.length,
          failure_message: failure instanceof Error ? failure.message : null,
        },
      };

      const draftId = await persistGeneratedDraft({
        supabase,
        versionId: input.versionId,
        token: execution.token,
        briefId: brief.id,
        selectedLots,
        generation,
      });

      return fetchVersionZeroReview({ versionId: input.versionId, draftId, refreshStatus: false });
    },
  });
}

export async function fetchVersionZeroReview(input: {
  versionId: string;
  draftId?: string | null;
  refreshStatus?: boolean;
}) {
  const context = await getAuthenticatedContext();
  const { version, project } = await getVersionAccessOrThrow<VersionAccessRow, EmbeddedProjectAccess>(
    context.supabase,
    input.versionId,
    context,
    VERSION_ZERO_VERSION_ACCESS
  );

  const draft = await loadDraftOrThrow({
    supabase: context.supabase,
    tenantId: context.tenantId,
    versionId: input.versionId,
    draftId: input.draftId ?? null,
  });
  const lots = await loadReviewLots({
    supabase: context.supabase,
    tenantId: context.tenantId,
    draftId: draft.id,
  });
  const nextStatus = input.refreshStatus === false
    ? draft.status
    : await refreshDraftStatus({ supabase: context.supabase, tenantId: context.tenantId, draft, lots });
  const counts = computeDraftCounts({ lots });

  return {
    draft: {
      id: draft.id,
      versionId: version.id,
      projectId: project.id,
      briefId: draft.brief_id,
      status: nextStatus,
      createdAt: draft.created_at,
      updatedAt: draft.updated_at,
      materializedAt: draft.materialized_at,
      selectedLots: parseSelectedLots(draft.selected_lots),
      summaryText: toSummaryText(draft.summary),
      generationMetadata: toJsonRecord(draft.generation_metadata),
      counts,
    },
    lots,
  } satisfies VersionZeroReview;
}

export async function reviewVersionZeroLine(input: {
  versionId: string;
  draftId: string;
  lineDraftId: string;
  reviewStatus: Exclude<VersionZeroLineReviewStatus, "pending">;
  editedValues?: {
    title?: string | null;
    description?: string | null;
    quantity?: number | null;
    unit?: string | null;
  };
}) {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, tenantId, userId } = context;
  const { version } = await getVersionAccessOrThrow<VersionAccessRow, EmbeddedProjectAccess>(
    supabase,
    input.versionId,
    context,
    VERSION_ZERO_VERSION_ACCESS
  );

  assertDraftStatus(version.status);
  await assertDraftLockOwnedByCurrentUser({
    supabase,
    tenantId,
    versionId: input.versionId,
    userId,
  });

  const draft = await loadDraftOrThrow({
    supabase,
    tenantId,
    versionId: input.versionId,
    draftId: input.draftId,
  });

  if (VERSION_ZERO_TERMINAL_STATUSES.includes(draft.status)) {
    throw conflict(
      "Ce snapshot V0 ne peut plus être revu.",
      { draftId: draft.id, status: draft.status },
      "EST384_DRAFT_NOT_REVIEWABLE"
    );
  }

  const { data: lineData, error: lineError } = await supabase
    .from("estimate_version_zero_lines")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("draft_id", draft.id)
    .eq("id", input.lineDraftId)
    .maybeSingle();

  if (lineError) {
    throw mapSupabaseError(lineError, "Impossible de charger la ligne V0.");
  }
  if (!lineData) {
    throw notFound("Ligne V0 introuvable.", undefined, "EST384_LINE_NOT_FOUND");
  }

  const payload: Database["public"]["Tables"]["estimate_version_zero_lines"]["Update"] = {
    review_status: input.reviewStatus,
    edited_title:
      input.reviewStatus === "edited"
        ? toNonEmptyString(input.editedValues?.title) ?? lineData.proposed_title
        : null,
    edited_description:
      input.reviewStatus === "edited"
        ? input.editedValues?.description === undefined
          ? lineData.proposed_description
          : toNonEmptyString(input.editedValues.description)
        : null,
    edited_quantity:
      input.reviewStatus === "edited"
        ? input.editedValues?.quantity === undefined
          ? lineData.proposed_quantity
          : input.editedValues.quantity ?? null
        : null,
    edited_unit:
      input.reviewStatus === "edited"
        ? input.editedValues?.unit === undefined
          ? lineData.proposed_unit
          : toNonEmptyString(input.editedValues.unit)
        : null,
  };

  const { error: updateError } = await supabase
    .from("estimate_version_zero_lines")
    .update(payload)
    .eq("tenant_id", tenantId)
    .eq("id", input.lineDraftId);

  if (updateError) {
    throw mapSupabaseError(updateError, "Impossible de mettre à jour la ligne V0.");
  }

  return fetchVersionZeroReview({
    versionId: input.versionId,
    draftId: draft.id,
  });
}

function throwVersionZeroMaterializationRpcErrorIfNeeded(error: {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}) {
  const normalized = [
    error.code ?? "",
    error.message ?? "",
    error.details ?? "",
    error.hint ?? "",
  ]
    .join(" ")
    .toLowerCase();

  if (normalized.includes("est384_draft_not_found")) {
    throw notFound("Snapshot V0 introuvable.", undefined, "EST384_DRAFT_NOT_FOUND");
  }

  if (normalized.includes("est384_draft_not_reviewable")) {
    throw conflict(
      "Ce snapshot V0 ne peut plus être materialise.",
      undefined,
      "EST384_DRAFT_NOT_REVIEWABLE"
    );
  }

  if (normalized.includes("est384_pending_lines")) {
    throw conflict(
      "Toutes les lignes V0 doivent être revues avant materialisation.",
      undefined,
      "EST384_PENDING_LINES"
    );
  }

  if (normalized.includes("est384_version_not_empty")) {
    throw conflict(
      "La V0 ne peut être générée ou appliquée que sur une version brouillon vide.",
      undefined,
      "EST384_VERSION_NOT_EMPTY"
    );
  }
}

function isVersionZeroMaterializationRpcMissing(error: {
  code?: string | null;
  message?: string | null;
  details?: string | null;
}) {
  const normalized = [error.message ?? "", error.details ?? ""].join(" ").toLowerCase();
  return (
    error.code === "PGRST202" ||
    normalized.includes("materialize_estimate_version_zero_draft")
  );
}

export async function materializeVersionZeroDraft(input: {
  versionId: string;
  draftId: string;
}) {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, tenantId, userId } = context;
  const { version } = await getVersionAccessOrThrow<VersionAccessRow, EmbeddedProjectAccess>(
    supabase,
    input.versionId,
    context,
    VERSION_ZERO_VERSION_ACCESS
  );
  // Lot 2, sous-lot 2.8 (P-14) : refusée dans une v3 pendant le lot 2, avec le message nommé.
  if (usesPerUnitLabor(resolveEstimateEngineVersion(version))) throw new EstimateEngineUnavailableError();

  assertDraftStatus(version.status);
  await assertDraftLockOwnedByCurrentUser({
    supabase,
    tenantId,
    versionId: input.versionId,
    userId,
  });

  const draft = await loadDraftOrThrow({
    supabase,
    tenantId,
    versionId: input.versionId,
    draftId: input.draftId,
  });

  if (VERSION_ZERO_TERMINAL_STATUSES.includes(draft.status)) {
    throw conflict(
      "Ce snapshot V0 ne peut plus être materialise.",
      { draftId: draft.id, status: draft.status },
      "EST384_DRAFT_NOT_REVIEWABLE"
    );
  }

  await assertVersionIsEmpty({
    supabase,
    tenantId,
    versionId: input.versionId,
  });
  const review = await fetchVersionZeroReview({
    versionId: input.versionId,
    draftId: draft.id,
  });

  if (review.draft.counts.pending > 0) {
    throw conflict(
      "Toutes les lignes V0 doivent être revues avant materialisation.",
      { draftId: draft.id, pendingCount: review.draft.counts.pending },
      "EST384_PENDING_LINES"
    );
  }

  const applicableLots = review.lots
    .map((lot) => ({
      lot,
      lines: lot.lines.filter(
        (line) => line.reviewStatus === "accepted" || line.reviewStatus === "edited"
      ),
    }))
    .filter((entry) => entry.lines.length > 0);

  const materializedAt = new Date().toISOString();
  const sectionItems: Array<{
    id: string;
    position: number;
    title: string;
    source_provider: "version_zero_draft";
  }> = [];
  const lineItems: Array<{
    id: string;
    parent_id: string;
    position: number;
    title: string;
    description: string | null;
    quantity: number | null;
    unit_price_ht_cents: number;
    tax_rate_bp: number | null;
    k_fo: number;
    h_mo: number;
    h_mo_majoration: number;
    k_mo: number;
    pu_ht_cents: number;
    line_total_ht_cents: number;
    line_tax_cents: number;
    line_total_ttc_cents: number;
    source_provider: "version_zero_draft";
    source_metadata: Json;
  }> = [];
  const lineLinks: Array<{
    line_id: string;
    materialized_estimate_item_id: string;
  }> = [];
  let applicationOrder = 0;
  const applicationRows: EstimateVersionZeroApplicationInsert[] = [];

  for (let lotIndex = 0; lotIndex < applicableLots.length; lotIndex += 1) {
    const { lot, lines } = applicableLots[lotIndex];
    const sectionId = randomUUID();
    sectionItems.push({
      id: sectionId,
      position: lotIndex + 1,
      title: lot.label,
      source_provider: "version_zero_draft",
    });

    for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
      const line = lines[lineIndex];
      const estimateItemId = randomUUID();
      const lineValues = computeEstimateLineValues(
        {
          quantity: line.effective.quantity,
          unit_price_ht_cents: 0,
          tax_rate_bp: version.tax_rate_bp,
          k_fo: 1,
          h_mo: 0,
          h_mo_majoration: 1,
          k_mo: 1,
          pu_ht_cents: 0,
        },
        {
          marginMultiplier: version.margin_multiplier,
          taxRateBp: version.tax_rate_bp ?? DEFAULT_TAX_RATE_BP,
          // Lignes brouillon v0 : uniquement FO (h_mo = 0), jamais de split MO.
          isLaborSplitEnabled: false,
        }
      );
      const sourceMetadata: JsonRecord = {
        applications: [
          {
            draft_id: draft.id,
            lot_id: lot.id,
            line_id: line.id,
            lot_label: lot.label,
            review_status: line.reviewStatus,
            generation_origin: line.generationOrigin,
            confidence: line.confidence,
            generated_at: draft.created_at,
            materialized_at: materializedAt,
            proposed: line.proposed,
            edited: line.edited,
            effective: line.effective,
            provenance: line.provenance,
            facts: line.facts,
            hypotheses: line.hypotheses,
            inferences: line.inferences,
            missing_signals: line.missingSignals,
            risk_signals: line.riskSignals,
          },
        ],
      };

      lineItems.push({
        id: estimateItemId,
        parent_id: sectionId,
        position: lineIndex + 1,
        title: line.effective.title,
        description: line.effective.description,
        quantity: line.effective.quantity,
        unit_price_ht_cents: 0,
        tax_rate_bp: version.tax_rate_bp,
        k_fo: 1,
        h_mo: 0,
        h_mo_majoration: 1,
        k_mo: 1,
        pu_ht_cents: lineValues.puHtCents,
        line_total_ht_cents: lineValues.saleLineCents,
        line_tax_cents: lineValues.taxLineCents,
        line_total_ttc_cents: lineValues.ttcLineCents,
        source_provider: "version_zero_draft",
        source_metadata: sourceMetadata as Json,
      });

      applicationRows.push({
        tenant_id: tenantId,
        project_id: draft.project_id,
        version_id: input.versionId,
        draft_id: draft.id,
        lot_id: lot.id,
        line_id: line.id,
        estimate_item_id: estimateItemId,
        parent_section_item_id: sectionId,
        applied_by: userId,
        application_order: applicationOrder,
        applied_payload: {
          lot_label: lot.label,
          review_status: line.reviewStatus,
          confidence: line.confidence,
          effective: line.effective,
        },
      });
      applicationOrder += 1;
      lineLinks.push({
        line_id: line.id,
        materialized_estimate_item_id: estimateItemId,
      });
    }
  }

  const { data: rpcData, error: rpcError } = await supabase.rpc(
    "materialize_estimate_version_zero_draft",
    {
      p_draft_id: draft.id,
      p_version_id: input.versionId,
      p_materialized_by: userId,
      p_section_items: sectionItems,
      p_line_items: lineItems,
      p_application_rows: applicationRows,
      p_line_links: lineLinks,
      p_materialized_at: materializedAt,
    }
  );

  if (rpcError) {
    throwVersionZeroMaterializationRpcErrorIfNeeded(rpcError);
    if (isVersionZeroMaterializationRpcMissing(rpcError)) {
      throw internalError(
        "La materialisation atomique de la V0 n'est pas disponible.",
        rpcError,
        "EST384_MATERIALIZE_RPC_MISSING"
      );
    }
    throw mapSupabaseError(rpcError, "Impossible de matérialiser la V0.");
  }

  const rpcResult = Array.isArray(rpcData)
    ? ((rpcData[0] as MaterializeVersionZeroDraftRpcResult | undefined) ?? null)
    : null;

  if (!rpcResult) {
    throw badRequest("Impossible de matérialiser la V0.");
  }

  return fetchVersionZeroReview({
    versionId: input.versionId,
    draftId: draft.id,
  });
}

export async function enrichEstimateItemsWithVersionZeroProvenance(input: {
  supabase: Supabase;
  tenantId: string;
  items: EstimateItemRow[];
}) {
  const targetItems = input.items.filter(
    (item) => item.source_provider === "version_zero_draft"
  );

  if (targetItems.length === 0) {
    return input.items;
  }

  const itemIds = targetItems.map((item) => item.id);
  const { data: applicationsData, error } = await selectInChunks(itemIds, (chunk) =>
    input.supabase
      .from("estimate_version_zero_applications")
      .select("*")
      .eq("tenant_id", input.tenantId)
      .in("estimate_item_id", chunk)
  );

  if (error) {
    throw mapSupabaseError(
      error,
      "Impossible de charger la provenance de la V0 materialisee."
    );
  }

  const applications = (applicationsData ?? []) as Database["public"]["Tables"]["estimate_version_zero_applications"]["Row"][];
  if (applications.length === 0) {
    return input.items;
  }

  const [draftsResponse, lotsResponse, linesResponse] = await Promise.all([
    readAllRowsInChunks(Array.from(new Set(applications.map((application) => application.draft_id))), (pageIds) => input.supabase
      .from("estimate_version_zero_drafts")
      .select("*", { count: "exact" })
      .in(
        "id",
        pageIds
      )),
    selectInChunks(
      Array.from(
        new Set(
          applications
            .map((application) => application.lot_id)
            .filter((value): value is string => typeof value === "string")
        )
      ),
      (chunk) => input.supabase.from("estimate_version_zero_lots").select("*").in("id", chunk)
    ),
    selectInChunks(
      Array.from(new Set(applications.map((application) => application.line_id))),
      (chunk) => input.supabase.from("estimate_version_zero_lines").select("*").in("id", chunk)
    ),
  ]);

  if (draftsResponse.error) {
    throw mapSupabaseError(draftsResponse.error, "Impossible de charger les snapshots V0.");
  }
  if (lotsResponse.error) {
    throw mapSupabaseError(lotsResponse.error, "Impossible de charger les lots V0.");
  }
  if (linesResponse.error) {
    throw mapSupabaseError(linesResponse.error, "Impossible de charger les lignes V0.");
  }

  const draftsById = new Map(
    ((draftsResponse.data ?? []) as EstimateVersionZeroDraftRow[]).map((draft) => [
      draft.id,
      draft,
    ])
  );
  const lotsById = new Map(
    ((lotsResponse.data ?? []) as EstimateVersionZeroLotRow[]).map((lot) => [lot.id, lot])
  );
  const linesById = new Map(
    ((linesResponse.data ?? []) as EstimateVersionZeroLineRow[]).map((line) => [line.id, line])
  );

  const applicationByItemId = new Map<string, JsonRecord[]>();
  applications
    .slice()
    .sort((left, right) => left.application_order - right.application_order)
    .forEach((application) => {
      const line = linesById.get(application.line_id);
      const lot = application.lot_id ? lotsById.get(application.lot_id) : null;
      const draft = draftsById.get(application.draft_id);
      if (!line || !draft) return;

      const normalizedLine = normalizeReviewLine(line);
      const metadata = applicationByItemId.get(application.estimate_item_id) ?? [];
      metadata.push({
        draft_id: draft.id,
        lot_id: lot?.id ?? null,
        lot_label: lot?.lot_label ?? null,
        application_order: application.application_order,
        review_status: normalizedLine.reviewStatus,
        generation_origin: normalizedLine.generationOrigin,
        confidence: normalizedLine.confidence,
        generated_at: draft.created_at,
        materialized_at: draft.materialized_at,
        proposed: normalizedLine.proposed,
        edited: normalizedLine.edited,
        effective: normalizedLine.effective,
        provenance: normalizedLine.provenance,
        facts: normalizedLine.facts,
        hypotheses: normalizedLine.hypotheses,
        inferences: normalizedLine.inferences,
        missing_signals: normalizedLine.missingSignals,
        risk_signals: normalizedLine.riskSignals,
      });
      applicationByItemId.set(application.estimate_item_id, metadata);
    });

  return input.items.map((item) => {
    const applicationsForItem = applicationByItemId.get(item.id);
    if (!applicationsForItem) {
      return item;
    }

    return {
      ...item,
      source_metadata: {
        ...toJsonRecord(item.source_metadata),
        applications: applicationsForItem,
      } as Json,
    };
  });
}
