import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { currentDocumentDecision, documentSummary, nonSuppliedLabels } from "./register-documents";
import { requestMemo } from "@/lib/supabase/request-memo";
import { z } from "zod";

import { mapSupabaseError } from "@/lib/http/api-response";
import { type Supabase, applyVersionScopeFilter } from "@/lib/affaires/register-store-server";

import {
  registerKindLabel, type BriefRegisterPoint,
  buildAffaireRegisterBusinessLocation,
  deriveAffaireRegisterBusinessImpact,
  extractAffaireRegisterClientClarificationRequest,
  extractAffaireRegisterBusinessImpact,
  extractAffaireRegisterFollowUp,
  affaireRegisterEntryKindSchema,
  affaireRegisterRevalidationImpactedStageSchema,
  extractAffaireRegisterSeverityDecision,
  affaireRegisterEntrySeveritySchema,
  affaireRegisterEntryStatusSchema,
  affaireRegisterScopeTypeSchema,
  extractAffaireRegisterContinuationDecision,
  extractAffaireRegisterRevalidationRequest,
  isAffaireRegisterEntryRevalidationRequired,
  isAffaireRegisterEntryResolved,
  resolveAffaireRegisterBusinessLocation,
  type AffaireRegisterClientClarificationRequest,
  type AffaireRegisterContinuationDecision,
  type AffaireRegisterEntryKind,
  type AffaireRegisterEntrySeverity,
  type AffaireRegisterEntryStatus,
  type AffaireRegisterFollowUp,
  type AffaireRegisterRevalidationRequest,
  type AffaireRegisterScopeType,
  type AffaireRegisterSeverityDecision,
} from "./register";
import { isRecord } from "@/lib/value-guards";

type AffaireRegisterGateEntry = {
  id: string;
  kind: AffaireRegisterEntryKind;
  code?: string | null;
  severity: AffaireRegisterEntrySeverity;
  status: AffaireRegisterEntryStatus;
  text: string;
  scopeType?: AffaireRegisterScopeType;
  scopeId?: string | null;
  scopeRef?: string | null;
  scopeLabel: string;
  versionId?: string | null;
  sourceDocumentId?: string | null;
  sourceFileName?: string | null;
  businessImpact?: ReturnType<typeof deriveAffaireRegisterBusinessImpact>;
  location?: ReturnType<typeof buildAffaireRegisterBusinessLocation>;
  severityDecision?: AffaireRegisterSeverityDecision | null;
  followUp?: AffaireRegisterFollowUp | null;
  clientClarificationRequest?: AffaireRegisterClientClarificationRequest | null;
  continuationDecision?: AffaireRegisterContinuationDecision | null;
  revalidationRequest?: AffaireRegisterRevalidationRequest | null;
};

export type AffaireRegisterGateSummary = {
  briefPoints?: BriefRegisterPoint[];
  nonSupplied?: { id: string; label: string }[];
  openQuestionsCount: number;
  criticalOpenEntries: AffaireRegisterGateEntry[];
  nonCriticalOpenEntries: AffaireRegisterGateEntry[];
  clarifyWithClientEntries: AffaireRegisterGateEntry[];
  criticalClarifyWithClientEntries?: AffaireRegisterGateEntry[];
  openAssumptionEntries: AffaireRegisterGateEntry[];
  openMissingPieceEntries: AffaireRegisterGateEntry[];
  continuedWithHypothesisEntries?: AffaireRegisterGateEntry[];
  continuedCriticalMissingPieceEntries?: AffaireRegisterGateEntry[];
  revalidationRequiredEntries?: AffaireRegisterGateEntry[];
  criticalRevalidationRequiredEntries?: AffaireRegisterGateEntry[];
  revalidationImpactedStages?: Array<
    z.infer<typeof affaireRegisterRevalidationImpactedStageSchema>
  >;
};

const GATE_ENTRY_SELECT = [
  "id",
  "kind",
  "code",
  "text",
  "severity",
  "status",
  "scope_type",
  "scope_id",
  "scope_ref",
  "scope_label",
  "version_id",
  "source_document_id",
  "source_file_name",
  "is_active",
  "metadata",
].join(", ");

async function loadAffaireRegisterGateSummary(
  supabase: Supabase,
  projectId: string,
  versionId: string | null
): Promise<AffaireRegisterGateSummary> {
  let query = supabase
    .from("affaire_register_entries" as never)
    .select(GATE_ENTRY_SELECT as never, { count: "exact" })
    .eq("project_id", projectId as never)
    .or("is_active.eq.true,metadata->briefLink->>scopeDocumentId.not.is.null");

  query = applyVersionScopeFilter(query as never, versionId) as never;

  const { data, error } = await readAllRows(() => query.order("updated_at", { ascending: false }));

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger la synthèse du registre affaire.");
  }

  const rows = (data ?? []) as Array<Record<string, unknown>>;
  const summary = buildAffaireRegisterGateSummary(rows.filter(row => row.is_active !== false));
  // The dossier needs the decision even outside the current page or filters.
  // Never count a covered scope label toward a business gate.
  const briefPoints: BriefRegisterPoint[] = [];
  const reviews = new Map<string,string>();
  for (const row of rows) {
    if (row.scope_type !== "project" || row.version_id || typeof row.id !== "string" || typeof row.text !== "string") continue;
    const metadata = isRecord(row.metadata) ? row.metadata : {};
    const link = isRecord(metadata.briefLink) ? metadata.briefLink : null;
    const code = typeof row.code === "string" ? row.code : null;
    const covered = row.is_active === false;
    if (covered && !link?.scopeDocumentId) continue;
    if (row.kind === "missing_piece" && !code?.startsWith("missing_")) continue;
    const status = affaireRegisterEntryStatusSchema.parse(row.status);
    if (code === "brief_vigilance" && typeof metadata.priorEntryId === "string" &&
        (status === "open" || status === "clarify_with_client") && !reviews.has(metadata.priorEntryId)) {
      reviews.set(metadata.priorEntryId, row.id);
    }
    const decision = row.kind === "missing_piece" ? currentDocumentDecision(metadata, status) : null;
    const documentDecision = Boolean(decision);
    const answered = decision?.choices.some(choice => choice.reason === "answered");
    const resolution = decision && answered ? documentSummary(decision) : decision?.comment;
    const label = covered ? "Déjà confirmé dans le périmètre"
      : decision && !answered ? documentSummary(decision)
      : isAffaireRegisterEntryRevalidationRequired({ status, revalidationRequest: extractAffaireRegisterRevalidationRequest(metadata) })
      ? "À revalider" : status === "validated" ? "Traité" : status === "rejected" ? "Écarté"
      : status === "clarify_with_client" ? "En attente client" : "À traiter";
    briefPoints.push({ id: row.id, code, text: row.text, status, label, covered, documentDecision,
      ...(!covered && isAffaireRegisterEntryResolved(status) && typeof metadata.briefReason === "string" && { forBrief: true }),
      ...(resolution && { resolution }),
      ...(status === "rejected" && !covered && typeof metadata.briefReason === "string" && { resolution: metadata.briefReason }),
      ...(status === "validated" && !covered && typeof metadata.resolution === "string" && { resolution: metadata.resolution }) });
  }
  for (const point of briefPoints) {
    const review = reviews.get(point.id);
    if (review && point.documentDecision) {
      point.reviewId = review;
      point.label += " · Pièce reçue à vérifier";
    }
  }
  return briefPoints.length ? { ...summary, briefPoints } : summary;
}

// Per request, on the member's client and the scope ids. Safe for the whole render: no write of a page render touches
// affaire_register_entries (the approval projection writes estimate_versions, the V0 refresh its own drafts).
const readRequestAffaireRegisterGateSummary = requestMemo(loadAffaireRegisterGateSummary);

/**
 * The register's gate summary of an affaire: with a version, the entries of that version and those tied to none;
 * without one, every active entry. Read once per server request for the same client and scope (the affaire page asks
 * for it five times); a background read under its own client is never shared.
 */
export function fetchAffaireRegisterGateSummary(input: {
  supabase: Supabase;
  projectId: string;
  versionId?: string | null;
}): Promise<AffaireRegisterGateSummary> {
  return readRequestAffaireRegisterGateSummary(input.supabase, input.projectId, input.versionId ?? null);
}

/**
 * The gate summaries of a whole portfolio in one read per chunk of affaires, instead of one request per affaire.
 * Each affaire keeps the scope of fetchAffaireRegisterGateSummary: with a version, the entries of that version and
 * those tied to none; without one, every active entry. An affaire without entries gets an empty summary.
 */
export async function fetchAffaireRegisterGateSummaries(input: {
  supabase: Supabase;
  scopes: ReadonlyArray<{ projectId: string; versionId: string | null }>;
}): Promise<Map<string, AffaireRegisterGateSummary>> {
  const { data, error } = await readAllRowsInChunks(
    input.scopes.map((scope) => scope.projectId),
    (projectIds) => input.supabase
      .from("affaire_register_entries")
      .select(`${GATE_ENTRY_SELECT}, project_id, updated_at` as never, { count: "exact" })
      .in("project_id", projectIds as never)
      .eq("is_active", true as never) as never,
    { order: [{ column: "updated_at", ascending: false }] }
  );

  if (error) {
    throw mapSupabaseError(error as never, "Impossible de charger la synthèse du registre affaire.");
  }

  const rowsByProjectId = new Map<string, Array<Record<string, unknown>>>();
  for (const row of (data ?? []) as Array<Record<string, unknown>>) {
    const projectId = typeof row.project_id === "string" ? row.project_id : "";
    rowsByProjectId.set(projectId, [...(rowsByProjectId.get(projectId) ?? []), row]);
  }

  return new Map(input.scopes.map((scope) => [
    scope.projectId,
    buildAffaireRegisterGateSummary((rowsByProjectId.get(scope.projectId) ?? []).filter((row) =>
      !scope.versionId || row.version_id === null || row.version_id === scope.versionId)),
  ]));
}

function buildAffaireRegisterGateSummary(
  rows: Array<Record<string, unknown>>
): AffaireRegisterGateSummary {
  const nonSupplied: { id: string; label: string }[] = [];
  for (const row of rows) {
    if (row.kind !== "missing_piece" || typeof row.id !== "string" || typeof row.text !== "string" || !isRecord(row.metadata)) continue;
    const decision = currentDocumentDecision(row.metadata, row.status);
    if (!decision) continue;
    const labels = nonSuppliedLabels(typeof row.code === "string" ? row.code : null, row.text, decision);
    if (labels.length) nonSupplied.push({ id: row.id, label: labels.join(" et ") });
  }
  const normalized = rows
    .map((row) => ({
      id: typeof row.id === "string" ? row.id : "",
      kind: affaireRegisterEntryKindSchema.parse(row.kind),
      code: typeof row.code === "string" ? row.code.trim() || null : null,
      text: typeof row.text === "string" ? row.text.trim() : "",
      severity: affaireRegisterEntrySeveritySchema.parse(row.severity),
      status: affaireRegisterEntryStatusSchema.parse(row.status),
      scopeType: affaireRegisterScopeTypeSchema.parse(row.scope_type),
      scopeId: typeof row.scope_id === "string" ? row.scope_id : null,
      scopeRef: typeof row.scope_ref === "string" ? row.scope_ref.trim() || null : null,
      scopeLabel:
        typeof row.scope_label === "string" && row.scope_label.trim().length > 0
          ? row.scope_label.trim()
          : "Affaire",
      versionId: typeof row.version_id === "string" ? row.version_id : null,
      sourceDocumentId:
        typeof row.source_document_id === "string" ? row.source_document_id : null,
      sourceFileName:
        typeof row.source_file_name === "string"
          ? row.source_file_name.trim() || null
          : null,
      clientClarificationRequest: isRecord(row.metadata)
        ? extractAffaireRegisterClientClarificationRequest(row.metadata)
        : null,
      continuationDecision: isRecord(row.metadata)
        ? extractAffaireRegisterContinuationDecision(row.metadata)
        : null,
      revalidationRequest: isRecord(row.metadata)
        ? extractAffaireRegisterRevalidationRequest(row.metadata)
        : null,
      get businessImpact() {
        return isRecord(row.metadata)
          ? extractAffaireRegisterBusinessImpact(row.metadata) ??
              deriveAffaireRegisterBusinessImpact({
                kind: this.kind,
                code: this.code ?? null,
                severity: this.severity,
                status: this.status,
                clientClarificationRequest: this.clientClarificationRequest,
                continuationDecision: this.continuationDecision,
                revalidationRequest: this.revalidationRequest,
              })
          : deriveAffaireRegisterBusinessImpact({
              kind: this.kind,
              code: this.code ?? null,
              severity: this.severity,
              status: this.status,
              clientClarificationRequest: this.clientClarificationRequest,
              continuationDecision: this.continuationDecision,
              revalidationRequest: this.revalidationRequest,
            });
      },
      get severityDecision() {
        return isRecord(row.metadata)
          ? extractAffaireRegisterSeverityDecision(row.metadata)
          : null;
      },
      get followUp() {
        return isRecord(row.metadata)
          ? extractAffaireRegisterFollowUp(row.metadata)
          : null;
      },
      get location() {
        return resolveAffaireRegisterBusinessLocation({
          metadata: row.metadata,
          scopeType: this.scopeType ?? "project",
          scopeId: this.scopeId ?? null,
          scopeRef: this.scopeRef ?? null,
          scopeLabel: this.scopeLabel,
          versionId: this.versionId ?? null,
          sourceDocumentId: this.sourceDocumentId ?? null,
          sourceFileName: this.sourceFileName ?? null,
        });
      },
    }))
    .filter((row) => row.id.length > 0 && row.text.length > 0);
  const standardWorkflowEntries = normalized.filter(
    (entry) => !isAffaireRegisterEntryRevalidationRequired(entry)
  );

  const criticalOpenEntries = standardWorkflowEntries.filter(
    (entry) => entry.status === "open" && entry.severity === "critical"
  );
  const nonCriticalOpenEntries = standardWorkflowEntries.filter(
    (entry) => entry.status === "open" && entry.severity !== "critical"
  );
  const clarifyWithClientEntries = standardWorkflowEntries.filter(
    (entry) => entry.status === "clarify_with_client"
  );
  const criticalClarifyWithClientEntries = clarifyWithClientEntries.filter(
    (entry) => entry.severity === "critical"
  );
  const openAssumptionEntries = standardWorkflowEntries.filter(
    (entry) => entry.status === "open" && entry.kind === "assumption"
  );
  const openMissingPieceEntries = standardWorkflowEntries.filter(
    (entry) => entry.status === "open" && entry.kind === "missing_piece"
  );
  const continuedWithHypothesisEntries = openMissingPieceEntries.filter(
    (entry) => entry.continuationDecision?.status === "accepted_with_hypothesis"
  );
  const continuedCriticalMissingPieceEntries = continuedWithHypothesisEntries.filter(
    (entry) => entry.severity === "critical"
  );
  const revalidationRequiredEntries = normalized.filter((entry) =>
    isAffaireRegisterEntryRevalidationRequired(entry)
  );
  const criticalRevalidationRequiredEntries = revalidationRequiredEntries.filter(
    (entry) => entry.severity === "critical"
  );
  const revalidationImpactedStages = Array.from(
    new Set(
      revalidationRequiredEntries.flatMap(
        (entry) => entry.revalidationRequest?.impactedStages ?? []
      )
    )
  );

  return {
    ...(nonSupplied.length ? { nonSupplied } : {}),
    openQuestionsCount:
      criticalOpenEntries.length +
      nonCriticalOpenEntries.length +
      clarifyWithClientEntries.length,
    criticalOpenEntries,
    nonCriticalOpenEntries,
    clarifyWithClientEntries,
    criticalClarifyWithClientEntries,
    openAssumptionEntries,
    openMissingPieceEntries,
    continuedWithHypothesisEntries,
    continuedCriticalMissingPieceEntries,
    revalidationRequiredEntries,
    criticalRevalidationRequiredEntries,
    revalidationImpactedStages,
  } satisfies AffaireRegisterGateSummary;
}

export function buildAffaireRegisterSubmissionSignalMessage(input: {
  entries: AffaireRegisterGateEntry[];
  label: string;
  intro: string;
}) {
  const preview = input.entries
    .slice(0, 3)
    .map((entry) => `${registerKindLabel(entry)} : ${entry.text}`)
    .join(" · ");
  const labelPrefix = input.label.trim();

  return `${labelPrefix}: ${input.intro}${preview ? ` ${preview}` : ""}`.trim();
}
