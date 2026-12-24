import "server-only";
import { sameInstruction } from "@/lib/affaires/scope-instruction";
import { readScopeBrief } from "./scope-brief-server";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";

import { getAffaireIntakeFileExtension } from "@/lib/affaires/intake";
import { findIntakePlansWithoutWorkingCopy, type SyncDocument } from "@/lib/affaires/intake-plan-sync";
import { isLocalChatGptEnabled } from "@/lib/ai/chatgpt-local-auth";
import { getChatGptHostId } from "@/lib/ai/chatgpt-local-store";
import { compareTakeoffSelection, readLocalChatGptSubscription } from "@/lib/ai/chatgpt-takeoff";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { briefTakeoffFramingSchema, scopeBriefTakeoffDraft, type BriefTakeoffFraming } from "@/lib/takeoff/brief-takeoff-framing";
import { assertTakeoffWorkerConfiguration } from "@/lib/takeoff/default-on-flags";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { getTakeoffLevelCProcessingConfigForTenant, takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { sealedMeasuringOrder } from "@/lib/takeoff/item-list-seal-server";
import { deriveDeterministicJobId } from "@/lib/takeoff/job-creation-input";
import { resolvePlanSetSourceFile } from "@/lib/takeoff/job-creation-repository";
import { readDossierDocuments, readDossierPlanSet, type DossierPlanSet } from "@/lib/takeoff/launch-dossier-server";
import { intakeDocumentsByPlanFile, planSetCopiesSetAside } from "@/lib/takeoff/launch-plan-coverage-server";
import {
  buildTakeoffLaunchManifest, decideTakeoffLaunch, isTakeoffLaunchReason, splitTakeoffLaunchManifest, TAKEOFF_GROUPED_UNIT_KEY,
  type TakeoffLaunchManifest, type TakeoffLaunchPiece, type TakeoffLaunchReason,
} from "@/lib/takeoff/launch-request";
import { launchError } from "@/lib/takeoff/launch-request-errors-server";
import { dispatchLaunchRequestJobs, launchJobPayload, planUnitJobs } from "@/lib/takeoff/launch-request-jobs-server";
import { isTakeoffPlanDispatchActive } from "@/lib/takeoff/local-dispatcher";
import { TAKEOFF_NANO_USD_PER_CENT } from "@/lib/takeoff/payment-choice";
import { assertTakeoffApiConnection, readTakeoffApiMandate, takeoffPaymentHostId, type TakeoffApiMandate } from "@/lib/takeoff/payment-mandate-server";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import { itemListReadingRefusalDetails, sealItemListReading } from "@/lib/takeoff/poste-reading-admission-server";
import type { Poste } from "@/lib/takeoff/poste-list";
import type { PosteReadingBoundsFacts } from "@/lib/takeoff/poste-reading-bounds-text";
import {
  createTakeoffPreparationSnapshot, evaluateTakeoffPreparation, scopeForSelectedPlans, TakeoffPreparationNotReadyError,
  takeoffExecutionSelectionSchema, type TakeoffExecutionSelection, type TakeoffPreparationSnapshot,
} from "@/lib/takeoff/preparation";
import { reopenDeducedPlanCandidates, resolveDeducedPlanVersions } from "@/lib/takeoff/preparation-from-dossier";
import { loadPreparation, PreparationPlanBudgetError, PreparationPlanSealError, sealPreparationSources } from "@/lib/takeoff/preparation-server";
import { recordedPlanPieces } from "@/lib/takeoff/relaunch-plan-copies-server";
import { getPlanSetMaxPdfPages } from "@/lib/takeoff/source-loader";
import type { Database, Json } from "@/types/database";
import { sealedBriefPlansSchema, type SealedBriefPlans } from "./brief-plan-choice";
import { databaseError } from "./launch-payer-server";

type Service = SupabaseClient<Database>;

// The Mac's loop: evaluate the requests whose mandate it holds, then admit them.

type Sealed = { snapshot: TakeoffPreparationSnapshot; manifest: TakeoffLaunchManifest; sourceFile: Awaited<ReturnType<typeof resolvePlanSetSourceFile>>;
  /** The pages of each plan the sealing counted on its bytes. */
  pageCounts: ReadonlyMap<string, number>;
  /** The sealed list's items (none for the free extraction): what the bounds of the reading count. */
  items: readonly Poste[] };
type Refusal = { state: "not_eligible" | "blocked"; reason: TakeoffLaunchReason; pieces: TakeoffLaunchPiece[];
  /** Lot 4: the bounds of a reading against the list of items, when they refused it. */
  readingBounds?: PosteReadingBoundsFacts };

/**
 * The automatic snapshot: the preparation deduced from the dossier for its plan set, with the options the members saved
 * (never written over their draft), its pieces sealed as a member's confirmation seals them (`sealPreparationSources`):
 * a reference the worker would not read is left out and named in the coverage; a plan whose bytes cannot be read stops
 * the start and is named. `documents` are the dossier's rows the evaluation already read, with their recorded sizes.
 */
async function sealAutomaticSnapshot(service: Service, input: {
  tenantId: string; projectId: string; planSet: DossierPlanSet; payerId: string; selection: TakeoffExecutionSelection; jobId: string;
  /** One analysis per plan is active: the units are split per plan (and only then may a list of items be sealed). */
  perPlan: boolean;
  apiMandate?: TakeoffApiMandate;
  selectedPlans: SealedBriefPlans | null;
  briefFraming: BriefTakeoffFraming | null;
  documents: ReadonlyArray<{ id: string; size_bytes: number; upload_id: string | null }>;
  /** Plans of the dossier the analysis cannot read (not PDF): named in the coverage, never read. */
  unsupportedPlans: TakeoffLaunchPiece[];
}): Promise<Sealed | Refusal> {
  const loaded = await loadPreparation({ supabase: service, tenantId: input.tenantId }, input.projectId, input.planSet.id);
  const { selectedPlans, briefFraming } = input;
  const draft = briefFraming ? structuredClone(briefFraming.preparation)
    : selectedPlans ? scopeBriefTakeoffDraft(loaded.draft, Object.keys(selectedPlans)) : structuredClone(loaded.draft);
  if (!sameInstruction(draft.scope.instruction, loaded.draft.scope.instruction)) {
    return { state: "blocked", reason: "PREPARATION_NEEDS_REVIEW", pieces: [] };
  }
  const requireExplicitConfirmations = briefFraming?.choice.useSavedPreparation === true;
  if (requireExplicitConfirmations) {
    if (draft.destination.kind !== "analysis_only" || draft.destination.estimate_version_id !== null) {
      return { state: "blocked", reason: "PREPARATION_NEEDS_REVIEW", pieces: [] };
    }
  } else {
    draft.destination = { kind: "analysis_only", estimate_version_id: null, reviewer: null, confirmed: true };
  }
  if (briefFraming && selectedPlans) {
    // The confirmation may drop a plan another reader already started.
    draft.sources = draft.sources.filter((source) => source.kind !== "plan" || Object.hasOwn(selectedPlans, source.document_id));
    draft.scope = scopeForSelectedPlans(draft.scope, draft.sources);
  }
  if (!selectedPlans) reopenDeducedPlanCandidates(draft.sources);
  if (selectedPlans && draft.sources.filter((source) => source.kind === "plan").length !== Object.keys(selectedPlans).length) {
    return { state: "blocked", reason: "PLAN_COPY_MISSING", pieces: [] };
  }
  const available = new Map(loaded.availableSources.map((source) => [source.document_id, source]));
  for (const source of draft.sources.filter((entry) => entry.active)) {
    // A file uploaded for a former launch is not part of the dossier.
    if (source.document_id.startsWith("upload:")) source.active = false;
    const current = available.get(source.document_id);
    // A piece that changed while the dossier was read: the next pass reads it again.
    if (current && (current.source_version !== source.source_version || current.kind !== source.kind)) {
      return { state: "blocked", reason: "SOURCE_UNREADABLE", pieces: [] };
    }
  }
  // A plan the analysis could not read (its copy missing or unreadable), or plans past its budget: named, and a dossier
  // change evaluates the request again.
  const planRefusal = (error: unknown): Refusal => {
    if (error instanceof PreparationPlanBudgetError) return { state: "blocked", reason: "PLAN_SET_TOO_LARGE", pieces: error.pieces };
    if (!(error instanceof PreparationPlanSealError)) throw error;
    return { state: "blocked", reason: error.reason === "too_large" ? "PLAN_SET_TOO_LARGE" : "PLAN_COPY_MISSING", pieces: [error.piece] };
  };
  let sealed: Awaited<ReturnType<typeof sealPreparationSources>>;
  try {
    sealed = await sealPreparationSources(draft, { supabase: service, affaire: { tenantId: input.tenantId, projectId: input.projectId },
      sources: loaded.availableSources,
      documents: new Map(input.documents.map((document) => [document.id, { size_bytes: document.size_bytes, upload_id: document.upload_id }])),
      onReferenceIssue: "omit" });
  } catch (error) {
    return planRefusal(error);
  }
  const resolved = resolveDeducedPlanVersions(draft);
  if (selectedPlans) {
    const changed = resolved.sources.filter((source) => source.kind === "plan" && (!source.active || source.content_hash !== selectedPlans[source.document_id].sha256));
    if (changed.length) return { state: "blocked", reason: "PREPARATION_NEEDS_REVIEW",
      pieces: changed.map((source) => ({ id: source.document_id, name: source.document_name })) };
  }
  const readiness = evaluateTakeoffPreparation(resolved, { requireExplicitConfirmations });
  if (!readiness.can_launch) {
    const named = new Map(resolved.sources.map((source) => [source.document_id, source.document_name]));
    return { state: "blocked", reason: "PREPARATION_NEEDS_REVIEW", pieces: [...new Set(readiness.blockers
      .map((blocker) => blocker.source_document_id).filter((id): id is string => Boolean(id)))]
      .map((id) => ({ id, name: named.get(id) ?? id })) };
  }
  try {
    // Read plan by plan, the page limit of a reading is each plan's; a grouped analysis reads all the pages in one job.
    sealed.assertReadPlans(resolved, { maxPages: await getPlanSetMaxPdfPages({ supabase: service, tenantId: input.tenantId, level: "C" }),
      perPlan: input.perPlan });
  } catch (error) {
    return planRefusal(error);
  }
  let snapshot: TakeoffPreparationSnapshot;
  try {
    snapshot = createTakeoffPreparationSnapshot({ preparation: resolved, confirmedBy: input.payerId, confirmedAt: new Date().toISOString(),
      revision: (briefFraming ? briefFraming.preparationRevision : loaded.revision) ?? 1, executionSelection: input.selection });
  } catch (error) {
    if (error instanceof TakeoffPreparationNotReadyError) return { state: "blocked", reason: "PREPARATION_NEEDS_REVIEW", pieces: [] };
    throw error;
  }
  const plans = snapshot.preparation.sources.filter((source) => source.kind === "plan" && source.active);
  if (plans.length === 0) return { state: "not_eligible", reason: "NO_EXPLOITABLE_PLAN", pieces: [] };
  const config = await getTakeoffLevelCProcessingConfigForTenant(input.tenantId, { supabase: service });
  let sourceFile: Sealed["sourceFile"];
  try {
    sourceFile = await resolvePlanSetSourceFile({ supabase: service, tenantId: input.tenantId, planSetId: input.planSet.id,
      jobId: input.jobId, maxPages: config.maxPdfPages, selectedFileIds: plans.map((source) => source.document_id),
      pagesPerPlan: input.perPlan });
  } catch (error) {
    if (error instanceof TakeoffError && error.code === TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE) {
      return { state: "blocked", reason: "PLAN_SET_TOO_LARGE", pieces: plans.map((source) => ({ id: source.document_id, name: source.document_name })) };
    }
    throw error;
  }
  const intake = intakeDocumentsByPlanFile(input.planSet.files, await recordedPlanPieces(service, input.tenantId, input.planSet.id,
    input.planSet.files.map((file) => file.id)));
  const omittedPlans: TakeoffLaunchManifest["coverage"]["plans_omitted"] = [
    ...input.planSet.files.filter((file) => selectedPlans && !Object.hasOwn(selectedPlans, file.id))
      .map((file) => ({ id: file.id, name: getPlanFileDisplayName(file), reason: "not_selected" as const })),
    ...planSetCopiesSetAside(snapshot.preparation.sources, input.planSet.id),
    ...input.unsupportedPlans.map((plan) => ({ ...plan, reason: "unsupported_format" as const })),
  ];
  // Lot 4: the list of items the request seals, behind the second order's activation (the free extraction before it).
  const order = await sealedMeasuringOrder(service, { tenantId: input.tenantId, projectId: input.projectId, payerId: input.payerId,
    perPlan: input.perPlan, plans: snapshot.preparation.sources,
    method: snapshot.preparation.measurement_method, scope: snapshot.preparation.scope });
  if ("blocked" in order) return { state: "blocked", reason: order.blocked, pieces: [] };
  const manifest = buildTakeoffLaunchManifest({ intent: "initial", sources: snapshot.preparation.sources, intakeDocumentByPlanFile: intake,
    omittedPlans, omittedReferences: sealed.omittedReferences, withheldReferences: sealed.withheldPassages,
    preparationRevision: snapshot.preparation_revision,
    // A key's mandate seals dollars only: the manifest's tokens stay the tenant's figure, an estimate nothing enforces on it.
    budget: { tokens: config.maxTotalTokens,
      cost_cents: input.apiMandate ? input.apiMandate.maxNanoUsd / TAKEOFF_NANO_USD_PER_CENT : config.maxCostCents }, order: order.order });
  const current = await readScopeBrief({ supabase: service, tenantId: input.tenantId }, input.projectId);
  if (!sameInstruction(draft.scope.instruction, current.instruction)) {
    return { state: "blocked", reason: "PREPARATION_NEEDS_REVIEW", pieces: [] };
  }
  return { snapshot, manifest, sourceFile, pageCounts: sealed.planPageCounts, items: order.items };
}

/** A request this Mac's claim returned, with what its evaluation needs: the mandate's selection and its payer's right. */
type ClaimedRequest = { request_id: string; tenant_id: string; project_id: string; origin: string; payer_id: string; mark: number;
  mandate_selection: unknown; payer_eligible: boolean };

async function recordEvaluation(service: Service, claim: ClaimedRequest, token: string, refusal: Refusal | null) {
  const { error } = await service.rpc("record_takeoff_launch_evaluation", {
    p_request_id: claim.request_id, p_token: token, p_mark: claim.mark,
    p_state: refusal?.state ?? "evaluating",
    ...(refusal ? { p_reason: refusal.reason, p_details: itemListReadingRefusalDetails(refusal) as unknown as Json } : {}),
  });
  if (error) databaseError(error, "Impossible d’enregistrer l’évaluation du métré.");
}

/** The outcome of one request's evaluation on this Mac. */
export type TakeoffLaunchEvaluation = { requestId: string; outcome: "admitted" | "replayed" | "stale" | "lost" | "not_eligible" | "blocked"; jobId: string | null; reason: TakeoffLaunchReason | null };

async function evaluateClaimedRequest(service: Service, claim: ClaimedRequest, token: string, hostId: string): Promise<TakeoffLaunchEvaluation> {
  const refuse = async (refusal: Refusal): Promise<TakeoffLaunchEvaluation> => {
    await recordEvaluation(service, claim, token, refusal);
    return { requestId: claim.request_id, outcome: refusal.state, jobId: null, reason: refusal.reason };
  };
  // The claim returned only requests of this Mac's mandates, of a tenant whose module is on (checked again at admission).
  const owner = { userId: claim.payer_id, tenantId: claim.tenant_id, projectId: claim.project_id };
  const selection = takeoffExecutionSelectionSchema.safeParse(claim.mandate_selection);
  const apiSelection = selection.success && selection.data.source === "personal_api_key" ? selection.data : null;
  if (apiSelection && !claim.payer_eligible) return refuse({ state: "blocked", reason: "PAYER_NOT_ELIGIBLE", pieces: [] });
  let apiMandate: TakeoffApiMandate | undefined;
  if (apiSelection) {
    try {
      apiMandate = await readTakeoffApiMandate(service, owner, apiSelection);
      await assertTakeoffApiConnection(owner, apiMandate);
    } catch (error) {
      if (!(error instanceof TakeoffError)) throw error;
      return refuse({ state: "blocked", reason: "API_KEY_CONNECTION_CHANGED", pieces: [] });
    }
  }
  const fixed = selection.success && selection.data.source === "chatgpt_plan" ? selection.data : undefined;
  const subscription = apiSelection ? { issue: null, selection: apiSelection }
    : await readLocalChatGptSubscription(owner, undefined, fixed);
  const comparison = apiSelection ? "unchanged" : compareTakeoffSelection(claim.mandate_selection, subscription.selection, fixed);
  const [brief, documents, planSet, reservation] = await Promise.all([
    service.from("affaire_briefs").select("status").eq("tenant_id", claim.tenant_id).eq("project_id", claim.project_id).maybeSingle(),
    readDossierDocuments(service, claim.tenant_id, claim.project_id),
    readDossierPlanSet(service, claim.tenant_id, claim.project_id),
    service.from("takeoff_launch_requests").select("selected_plans,brief_framing").eq("id", claim.request_id)
      .eq("tenant_id", claim.tenant_id).eq("project_id", claim.project_id).eq("evaluation_lease_token", token).maybeSingle(),
  ]);
  if (brief.error) databaseError(brief.error, "Impossible de lire le brief de l’affaire.");
  const mandate = subscription;
  if (reservation.error) databaseError(reservation.error, "Impossible de vérifier les plans demandés.");
  if (!reservation.data) return { requestId: claim.request_id, outcome: "lost", jobId: null, reason: null };
  const selectedPlans = reservation.data.selected_plans === null ? null : sealedBriefPlansSchema.parse(reservation.data.selected_plans);
  const briefFraming = reservation.data.brief_framing == null ? null : briefTakeoffFramingSchema.parse(reservation.data.brief_framing);
  const files = (planSet?.files ?? []).filter((file) => !selectedPlans || Object.hasOwn(selectedPlans, file.id));
  if (selectedPlans && (!files.length || files.length !== Object.keys(selectedPlans).length)) {
    return refuse({ state: "blocked", reason: "PLAN_COPY_MISSING", pieces: [] });
  }
  const withoutCopy = selectedPlans ? [] : findIntakePlansWithoutWorkingCopy(documents as unknown as SyncDocument[], files);
  const decision = decideTakeoffLaunch({
    documents: documents.map((document) => ({ fileName: document.file_name, uploadStatus: document.upload_status,
      classificationStatus: document.classification_status, detectedCategory: document.document_kind, documentKind: document.document_kind,
      confidence: document.confidence ?? 0, issues: [...document.issues, ...(document.rejection_reason ? [document.rejection_reason] : [])] })),
    briefStatus: brief.data?.status ?? null,
    plansWithCopy: files.filter((file) => file.metadata.source === "affaire-intake").length,
    plansWithoutCopy: withoutCopy.map((document) => ({ id: document.id, name: document.file_name })),
    otherPlans: files.filter((file) => file.metadata.source !== "affaire-intake").length,
    payerEligible: claim.payer_eligible,
    // A withdrawn connection (a disconnection, a lost access, a reconnection) first, whatever the dossier's state.
    mandateIssue: comparison === "withdrawn" ? "CHATGPT_ACCESS_REVOKED" : mandate.issue
      ?? (comparison === "changed" ? "CHATGPT_SELECTION_CHANGED" : null),
  });
  if (decision.state !== "ready") return refuse(decision);
  // The cheap checks before any download: another request of the affaire runs.
  const { data: running, error: runningError } = await service.from("takeoff_launch_requests").select("id")
    .eq("tenant_id", claim.tenant_id).eq("project_id", claim.project_id).eq("state", "admitted").limit(1);
  if (runningError) databaseError(runningError, "Impossible de lire les métrés de l’affaire.");
  if ((running ?? []).length > 0) return refuse({ state: "blocked", reason: "ANOTHER_ANALYSIS_RUNNING", pieces: [] });
  assertTakeoffWorkerConfiguration();
  const jobId = deriveDeterministicJobId(claim.tenant_id, `takeoff-request:${claim.request_id}:${TAKEOFF_GROUPED_UNIT_KEY}`);
  // One read of the activation decides both the units and the measuring order they may seal.
  const perPlan = await isTakeoffPlanDispatchActive(service);
  if (selectedPlans && !perPlan) return refuse({ state: "blocked", reason: "TAKEOFF_DISABLED", pieces: [] });
  const sealed = await sealAutomaticSnapshot(service, { tenantId: claim.tenant_id, projectId: claim.project_id, planSet: planSet!,
    payerId: claim.payer_id, selection: apiSelection ?? fixed ?? mandate.selection!, jobId, documents, perPlan, selectedPlans, briefFraming, apiMandate,
    unsupportedPlans: selectedPlans ? [] : documents.filter((document) => document.document_kind === "plans" && document.upload_status === "uploaded"
      && document.classification_status === "classified" && document.mime_type?.toLowerCase() !== "application/pdf"
      && getAffaireIntakeFileExtension(document.file_name) !== "pdf")
      .map((document) => ({ id: document.id, name: document.file_name })) });
  if ("reason" in sealed) return refuse(sealed);
  // Once the owner activated one analysis per plan, the same seal is admitted as one unit per plan, each with its job.
  const split = perPlan ? splitTakeoffLaunchManifest(sealed.manifest, sealed.snapshot.preparation.sources, sealed.pageCounts) : null;
  // Lot 4: a reading against the list of items within its bounds only (never sampled), its budget sized from its calls.
  const chunking = () => getTakeoffLevelCProcessingConfigForTenant(claim.tenant_id, { supabase: service });
  const ofUnits = split ? await sealItemListReading(split, chunking, sealed.items) : null;
  const grouped = split ? null : await sealItemListReading(sealed.manifest, chunking, sealed.items);
  const tooLarge = ofUnits?.refusal ?? grouped?.refusal;
  if (tooLarge) return refuse(tooLarge);
  const units = ofUnits ? await planUnitJobs(service, { tenantId: claim.tenant_id, planSetId: planSet!.id,
    jobKey: `takeoff-request:${claim.request_id}`, manifest: ofUnits.manifest, hostId }) : null;
  const { data, error: admitError } = await service.rpc("admit_takeoff_launch_request", {
    p_request_id: claim.request_id, p_token: token, p_mark: claim.mark,
    p_manifest: (units?.manifest ?? grouped?.manifest ?? sealed.manifest) as unknown as Json, p_snapshot: sealed.snapshot as unknown as Json,
    p_job: units ? units.jobs as unknown as Json : launchJobPayload(jobId, planSet!.id, sealed.sourceFile, hostId),
    p_module_default: takeoffModuleDefault(),
  });
  if (admitError?.message === "TAKEOFF_BRIEF_PLAN_CHANGED") return refuse({ state: "blocked", reason: "PREPARATION_NEEDS_REVIEW", pieces: [] });
  if (admitError) launchError(admitError, "Impossible d’admettre le métré automatique.");
  const admitted = data?.[0];
  const outcome = (admitted?.outcome ?? "lost") as TakeoffLaunchEvaluation["outcome"];
  const reason = isTakeoffLaunchReason(admitted?.reason_code) ? admitted!.reason_code as TakeoffLaunchReason : null;
  if (outcome === "admitted" && admitted?.job_id) {
    await dispatchLaunchRequestJobs({ jobIds: units ? units.jobs.map((job) => job.id) : [admitted.job_id] });
  }
  return { requestId: claim.request_id, outcome, jobId: admitted?.job_id ?? null, reason };
}

/** One pass of this Mac's loop: the requests whose mandate it prepared and that wait for an evaluation. */
export async function evaluateTakeoffLaunchRequests(): Promise<TakeoffLaunchEvaluation[]> {
  if (!isLocalChatGptEnabled()) return [];
  const service = createServiceRoleClient();
  const hostId = await getChatGptHostId();
  const results: TakeoffLaunchEvaluation[] = [];
  for (const queueHost of [hostId, takeoffPaymentHostId(hostId)]) {
    const token = randomUUID();
    const { data, error } = await service.rpc("claim_takeoff_launch_evaluations", { p_host_id: queueHost, p_token: token, p_limit: 5,
      p_module_default: takeoffModuleDefault() });
    if (error) databaseError(error, "Impossible de lire les métrés à démarrer.");
    for (const claim of (data ?? []) as ClaimedRequest[]) {
      try {
        results.push(await evaluateClaimedRequest(service, claim, token, queueHost));
      } catch (cause) {
        // The lease is given back and the next pass evaluates it again; the third failure in a row blocks it, visibly.
        console.error("takeoff.launch_request.evaluation_failed", { requestId: claim.request_id,
          code: cause instanceof TakeoffError ? cause.code : (cause as { code?: string })?.code ?? null });
        const { error: failureError } = await service.rpc("record_takeoff_launch_evaluation_failure", { p_request_id: claim.request_id, p_token: token });
        if (failureError) console.error("takeoff.launch_request.failure_unrecorded", { requestId: claim.request_id });
      }
    }
  }
  return results;
}

/**
 * A pass of this Mac's loop right after a gesture that may let a request start (a confirmation, a take-over), as a
 * launch hands its job to `after`: the gesture's own consequence, run once the response is sent. The periodic loop
 * (launch-request-consumer.ts) takes the requests no gesture woke. Two passes at once are kept apart by their leases.
 */
export function wakeTakeoffLaunchConsumer() {
  if (!isLocalChatGptEnabled()) return;
  const pass = () => evaluateTakeoffLaunchRequests().then(() => undefined, () => {
    console.error("takeoff.launch_request.pass_failed");
  });
  try {
    after(pass);
  } catch {
    // Outside a request (a script, a test): run it now.
    void pass();
  }
}
