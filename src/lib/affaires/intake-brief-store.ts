import { hasEditedSummary, studyObjectOverride } from "./brief-context";
import { briefLotLabels, remapLotSources } from "./brief-lots";
import { restoreBriefEdits } from "./intake-brief-edits";
import { readScopeInstruction } from "./scope-instruction";
import { AFFAIRE_BRIEF_PROMPT_VERSION, type IntakeAiReceipt } from "@/lib/affaires/intake-ai-settings";
import type { createServiceRoleClient } from "@/lib/supabase/service-role";
import { readAllRows, type CompleteRowsQuery } from "@/lib/supabase/read-all";
import { AffaireIntakeLeaseUnavailableError } from "@/lib/workflows/affaire-intake-lifecycle";
import { IntakePayerAccessLost } from "@/lib/affaires/intake-payer-server";
import { conflict, internalError } from "@/lib/http/api-response";
import {
  affaireIntakeBriefBlockKeySchema,
  affaireIntakeBriefDraftSchema,
  affaireIntakeBriefStatusSchema,
  normalizeAffaireIntakeTextList,
  type AffaireIntakeBriefBlockKey,
  type AffaireIntakeBriefDraft,
  type AffaireIntakeBriefStatus,
  type BriefNotesReceipt,
} from "@/lib/affaires/intake";
import type { AffaireAccessProject } from "@/lib/affaires/access-server";
import { isRecord, toStringOrNull } from "@/lib/value-guards";
import {
  type AffaireIntakeSupabaseClient,
  toNumberOrZero,
  resolveSupabaseQuery,
  insertAffaireIntakeEvent,
} from "@/lib/affaires/intake-rows";

type AffaireBriefRow = {
  id: string;
  tenant_id: string;
  project_id: string;
  upload_id: string | null;
  created_by: string | null;
  updated_by: string | null;
  confirmed_by: string | null;
  status: AffaireIntakeBriefStatus;
  summary: string;
  project_object: string;
  scope: string[];
  lots: string[];
  received_pieces: string[];
  assumptions: string[];
  vigilance_points: string[];
  missing_elements: string[];
  generation_metadata: Record<string, unknown>;
  last_generated_at: string | null;
  confirmed_at: string | null;
  created_at: string;
  updated_at: string;
};

type AffaireBriefSourceRow = {
  id: string;
  tenant_id: string;
  project_id: string;
  brief_id: string;
  source_document_id: string;
  created_by: string | null;
  block_key: AffaireIntakeBriefBlockKey;
  entry_index: number;
  source_file_name: string;
  rationale: string | null;
  created_at: string;
};

export const BRIEF_SELECT = [
  "id",
  "tenant_id",
  "project_id",
  "upload_id",
  "created_by",
  "updated_by",
  "confirmed_by",
  "status",
  "summary",
  "project_object",
  "scope",
  "lots",
  "received_pieces",
  "assumptions",
  "vigilance_points",
  "missing_elements",
  "generation_metadata",
  "last_generated_at",
  "confirmed_at",
  "created_at",
  "updated_at",
].join(", ");
const BRIEF_SOURCE_SELECT = [
  "id",
  "tenant_id",
  "project_id",
  "brief_id",
  "source_document_id",
  "created_by",
  "block_key",
  "entry_index",
  "source_file_name",
  "rationale",
  "created_at",
].join(", ");

function readJsonTextArray(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : Array.isArray((value as { values?: unknown[] } | null)?.values)
      ? ((value as { values?: unknown[] }).values ?? [])
      : [];
  return values.filter((item): item is string => typeof item === "string");
}

function normalizeJsonTextArray(
  value: unknown,
  maxItems: number,
  maxLength: number
) {
  return normalizeAffaireIntakeTextList(
    readJsonTextArray(value),
    {
      maxItems,
      maxLength,
    }
  );
}

export function normalizeAffaireBriefRow(row: unknown): AffaireBriefRow | null {
  if (!isRecord(row)) {
    return null;
  }

  const status = affaireIntakeBriefStatusSchema.safeParse(row.status);
  if (
    !status.success ||
    typeof row.id !== "string" ||
    typeof row.summary !== "string" ||
    typeof row.project_object !== "string"
  ) {
    return null;
  }

  return {
    id: row.id,
    tenant_id: typeof row.tenant_id === "string" ? row.tenant_id : "",
    project_id: typeof row.project_id === "string" ? row.project_id : "",
    upload_id: toStringOrNull(row.upload_id),
    created_by: toStringOrNull(row.created_by),
    updated_by: toStringOrNull(row.updated_by),
    confirmed_by: toStringOrNull(row.confirmed_by),
    status: status.data,
    summary: row.summary.trim(),
    project_object: row.project_object.trim(),
    scope: normalizeJsonTextArray(row.scope, 12, 280),
    // Keep historical indexes until the source links can be reindexed together.
    lots: readJsonTextArray(row.lots).slice(0, 20),
    // Keep distinct documents with identical names in their original positions.
    received_pieces: readJsonTextArray(row.received_pieces).map((text) => text.trim().slice(0, 255).trim()).filter(Boolean),
    assumptions: normalizeJsonTextArray(row.assumptions, 12, 280),
    vigilance_points: normalizeJsonTextArray(row.vigilance_points, 12, 280),
    missing_elements: normalizeJsonTextArray(row.missing_elements, 12, 280),
    generation_metadata: isRecord(row.generation_metadata)
      ? row.generation_metadata
      : {},
    last_generated_at: toStringOrNull(row.last_generated_at),
    confirmed_at: toStringOrNull(row.confirmed_at),
    created_at: toStringOrNull(row.created_at) ?? new Date(0).toISOString(),
    updated_at: toStringOrNull(row.updated_at) ?? new Date(0).toISOString(),
  };
}

function normalizeAffaireBriefSourceRow(row: unknown): AffaireBriefSourceRow | null {
  if (!isRecord(row)) {
    return null;
  }

  const blockKey = affaireIntakeBriefBlockKeySchema.safeParse(row.block_key);
  if (
    !blockKey.success ||
    typeof row.id !== "string" ||
    typeof row.brief_id !== "string" ||
    typeof row.source_document_id !== "string" ||
    typeof row.source_file_name !== "string"
  ) {
    return null;
  }

  return {
    id: row.id,
    tenant_id: typeof row.tenant_id === "string" ? row.tenant_id : "",
    project_id: typeof row.project_id === "string" ? row.project_id : "",
    brief_id: row.brief_id,
    source_document_id: row.source_document_id,
    created_by: toStringOrNull(row.created_by),
    block_key: blockKey.data,
    entry_index: Math.max(0, Math.trunc(toNumberOrZero(row.entry_index))),
    source_file_name: row.source_file_name.trim(),
    rationale: toStringOrNull(row.rationale),
    created_at: toStringOrNull(row.created_at) ?? new Date(0).toISOString(),
  };
}

export function normalizeAffaireBriefDraftFromRows(input: {
  brief: AffaireBriefRow;
  sources: AffaireBriefSourceRow[];
}): AffaireIntakeBriefDraft {
  const lots = briefLotLabels(input.brief.lots);
  const sources = input.sources.map((source) => ({
    blockKey: source.block_key,
    entryIndex: source.entry_index,
    sourceDocumentId: source.source_document_id,
    sourceFileName: source.source_file_name,
    rationale: source.rationale,
  }));
  return affaireIntakeBriefDraftSchema.parse({
    status: input.brief.status,
    summary: input.brief.summary,
    ...(hasEditedSummary(input.brief.generation_metadata) && { summaryEdited: true }),
    ...(input.brief.generation_metadata.lots_edited === true && { lotsEdited: true }),
    projectObject: studyObjectOverride(input.brief.generation_metadata) ?? input.brief.project_object,
    scope: input.brief.scope,
    scopeInstruction: readScopeInstruction(input.brief.generation_metadata),
    decisionReview: input.brief.generation_metadata.decision_review ?? undefined,
    pricingScopeProposal: input.brief.generation_metadata.pricing_scope_proposal ?? undefined,
    lots,
    receivedPieces: input.brief.received_pieces,
    assumptions: input.brief.assumptions,
    vigilancePoints: input.brief.vigilance_points,
    missingElements: input.brief.missing_elements,
    resolvedPlanGapIndexes: Array.isArray(input.brief.generation_metadata.resolved_plan_gap_indexes)
      ? input.brief.generation_metadata.resolved_plan_gap_indexes.filter((value): value is number =>
          typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 12).slice(0, 12)
      : [],
    updatedAt: input.brief.updated_at,
    sources: [
      ...sources.filter(source => source.blockKey !== "lots"),
      ...remapLotSources(input.brief.lots, lots, sources),
    ],
    uploadId: input.brief.upload_id,
    lastGeneratedAt: input.brief.last_generated_at,
    confirmedAt: input.brief.confirmed_at,
  });
}

export function getComparableBriefPayload(brief: AffaireIntakeBriefDraft) {
  return JSON.stringify({
    summary: brief.summary,
    projectObject: brief.projectObject,
    scope: brief.scope,
    scopeInstruction: brief.scopeInstruction,
    lots: brief.lots,
    receivedPieces: brief.receivedPieces,
    assumptions: brief.assumptions,
    vigilancePoints: brief.vigilancePoints,
    missingElements: brief.missingElements,
    resolvedPlanGapIndexes: brief.resolvedPlanGapIndexes ?? [],
    sources: [...brief.sources].sort((left, right) =>
      `${left.blockKey}:${left.entryIndex}:${left.sourceDocumentId}`.localeCompare(
        `${right.blockKey}:${right.entryIndex}:${right.sourceDocumentId}`,
        "fr"
      )
    ),
  });
}

export async function fetchAffaireBriefForProject(input: {
  supabase: AffaireIntakeSupabaseClient;
  projectId: string;
}) {
  const briefTable = input.supabase.from("affaire_briefs") as {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        order: (
          column: string,
          options: { ascending: boolean }
        ) => {
          maybeSingle: () => PromiseLike<unknown>;
        };
      };
    };
  };
  const { data, error } = await resolveSupabaseQuery<{
    data: unknown;
    error: unknown;
  }>(
    briefTable
      .select(BRIEF_SELECT)
      .eq("project_id", input.projectId)
      .order("updated_at", { ascending: false })
      .maybeSingle()
  );

  if (error) {
    throw internalError("Impossible de charger le brief affaire.", error);
  }

  const brief = normalizeAffaireBriefRow(data);
  if (!brief) {
    return null;
  }

  const sourceTable = input.supabase.from("affaire_brief_source_links") as {
    select: (columns: string, options: { count: "exact" }) => {
      eq: (column: string, value: string) => CompleteRowsQuery<unknown, unknown>;
    };
  };
  const { data: sourceData, error: sourceError } = await readAllRows(() =>
    sourceTable.select(BRIEF_SOURCE_SELECT, { count: "exact" }).eq("brief_id", brief.id)
  );

  if (sourceError) {
    throw internalError("Impossible de charger les sources du brief affaire.", sourceError);
  }

  const sources = (sourceData ?? [])
    .map(normalizeAffaireBriefSourceRow)
    .filter((row): row is AffaireBriefSourceRow => row !== null)
    .sort((left, right) =>
      `${left.block_key}:${left.entry_index}:${left.source_document_id}`.localeCompare(
        `${right.block_key}:${right.entry_index}:${right.source_document_id}`,
        "fr"
      )
    );

  return {
    brief,
    sources,
    draft: normalizeAffaireBriefDraftFromRows({
      brief,
      sources,
    }),
  };
}

export class IntakeBriefValidationRequired extends Error {}

// The inventory includes every current document. A regenerated lot at the same
// index may have a different meaning and must not supply a manual lot's evidence.
function keepEditedLots(previous: AffaireIntakeBriefDraft, generated: AffaireIntakeBriefDraft) {
  const sources = generated.sources.filter(source => source.blockKey !== "lots");
  const inventory = new Map(sources.filter(source => source.blockKey === "received_pieces")
    .map(source => [source.sourceDocumentId, source.sourceFileName]));
  const freshLinks = remapLotSources(generated.lots, previous.lots, generated.sources);
  for (const source of remapLotSources(previous.lots, previous.lots, [...previous.sources, ...freshLinks])) {
    const sourceFileName = inventory.get(source.sourceDocumentId);
    if (sourceFileName) sources.push({ ...source, sourceFileName });
  }
  return { lots: previous.lots, sources };
}

export async function persistAffaireBriefDraft(input: {
  supabase: AffaireIntakeSupabaseClient;
  service: ReturnType<typeof createServiceRoleClient>;
  project: AffaireAccessProject;
  uploadId: string;
  draft: AffaireIntakeBriefDraft | null;
  briefNotes?: BriefNotesReceipt;
  expectedRevision: string;
  expectedBriefUpdatedAt: string | null;
  leaseToken: string | null;
  existing: Awaited<ReturnType<typeof fetchAffaireBriefForProject>>;
  actorUserId?: string | null;
  aiReceipt?: IntakeAiReceipt;
}) {
  const { existing } = input;
  const scopeInstruction = existing?.draft.scopeInstruction;
  const studyObject = studyObjectOverride(existing?.brief.generation_metadata);
  const lotsEdited = existing?.brief.generation_metadata.lots_edited === true;
  const generated = input.draft && {
    ...input.draft, scopeInstruction,
    ...(lotsEdited && existing && keepEditedLots(existing.draft, input.draft)),
  };
  const { draft, edits } = generated && existing
    ? restoreBriefEdits(existing.draft, generated, existing.brief.generation_metadata)
    : { draft: generated, edits: {} };
  if (draft && studyObject) {
    draft.projectObject = studyObject;
    draft.sources = draft.sources.filter(source => source.blockKey !== "project_object");
  }
  const payload = draft ? {
    status: draft.decisionReview ? "a_confirmer" : existing?.brief.status ?? "a_confirmer",
    // The publication RPC compares raw columns for revalidation. Keep the
    // original proposal stable while the manual decision is authoritative.
    project_object: studyObject && existing ? existing.brief.project_object : draft.projectObject,
    summary: draft.summary, scope: draft.scope, lots: draft.lots,
    received_pieces: draft.receivedPieces, assumptions: draft.assumptions,
    vigilance_points: draft.vigilancePoints, missing_elements: draft.missingElements,
    generation_metadata: { prompt_version: AFFAIRE_BRIEF_PROMPT_VERSION, generated_from_upload_id: input.uploadId,
      ...(draft.decisionReview && { decision_review: draft.decisionReview }),
      ...(input.briefNotes && { pricing_notes_receipt: input.briefNotes }),
      ...(input.briefNotes?.analyzed && draft.pricingScopeProposal && {
        pricing_scope_proposal: draft.pricingScopeProposal,
      }),
      ...(scopeInstruction && { scope_instruction: scopeInstruction }),
      ...(studyObject && { study_object: studyObject }),
      ...(lotsEdited && { lots_edited: true }),
      member_edits: edits, input_revision: input.expectedRevision, regenerated_by: input.actorUserId ?? null,
      ...(input.aiReceipt ? { ai: input.aiReceipt } : {}) },
    last_generated_at: draft.lastGeneratedAt,
  } : null;
  const { error } = await input.service.rpc("publish_affaire_intake_brief", {
    p_upload_id: input.uploadId, p_lease_token: input.leaseToken, p_actor_id: input.actorUserId ?? null,
    p_expected_revision: input.expectedRevision, p_expected_brief_updated_at: input.expectedBriefUpdatedAt,
    p_draft: payload, p_sources: draft?.sources ?? [],
  });
  if (error) {
    if (error.message === "INTAKE_LEASE_LOST") throw new AffaireIntakeLeaseUnavailableError(input.uploadId);
    if (error.message === "INTAKE_PUBLICATION_FORBIDDEN") throw new IntakePayerAccessLost();
    if (error.message === "INTAKE_BRIEF_VALIDATION_REQUIRED") throw new IntakeBriefValidationRequired();
    if (error.message === "INTAKE_BRIEF_INPUT_CHANGED") throw conflict("Le dossier, les notes, les décisions ou le brief ont changé pendant la préparation. Actualisez le dossier.");
    throw internalError("Impossible de publier le brief et ses sources.", error);
  }
  if (draft && (!existing || existing.brief.upload_id !== input.uploadId || getComparableBriefPayload(existing.draft) !== getComparableBriefPayload(draft))) {
    await insertAffaireIntakeEvent({ supabase: input.supabase, uploadId: input.uploadId, actorUserId: input.actorUserId,
      eventType: "brief.generated", beforePayload: existing ? { status: existing.brief.status, summary: existing.brief.summary } : null,
      afterPayload: { summary: draft.summary, scope_count: draft.scope.length, assumption_count: draft.assumptions.length } });
  }
  return draft;
}
