import "server-only";

import type { TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import type { ChatGptPreferences } from "@/lib/ai/chatgpt-model-preferences";
import { takeoffPaymentChoiceRequired, takeoffPaymentSettingsChanged, usesTakeoffApiKey } from "@/lib/takeoff/payment-mandate-server";
import { assertImplicitTakeoffPlan, resolveTakeoffPayment, sealTakeoffPayment } from "@/lib/takeoff/payment-server";
import { databaseError, gestureResult, payerNoticeDigest, readPayerSubscription, sealOfferedGesturePayment, selectionParameters,
  takeoffRequestMoved, type GestureRow } from "./launch-payer-server";
import { attestBriefPlanChoice } from "./brief-plan-choice-server";
import { BRIEF_PLAN_CHANGED, type BriefPlanSelection } from "./brief-plan-choice";
import type { SupabaseClient } from "@supabase/supabase-js";

import { describeDossierChangeSinceAnalysis } from "@/lib/takeoff/dossier-change";
import { readLocalChatGptSubscription } from "@/lib/ai/chatgpt-takeoff";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { describeTakeoffLaunchAction, viewerLaunchAction, type TakeoffLaunchAction } from "@/lib/takeoff/operator-state";
import { readTakeoffCancelers, takeoffCancelerOf } from "@/lib/takeoff/launch-cancel-server";
import {
  describeTakeoffLaunchCancel, describeTakeoffLaunchReason, isTakeoffLaunchReason, isTakeoffLaunchRequestSetAside,
  type AnyTakeoffLaunchManifest, type TakeoffLaunchPiece, type TakeoffLaunchReason,
  type TakeoffLaunchRequestState,
} from "@/lib/takeoff/launch-request";
import { readPosteReadingBoundsFacts, type PosteReadingBoundsFacts } from "@/lib/takeoff/poste-reading-bounds-text";
import type { BriefTakeoffChoice, BriefTakeoffFraming } from "@/lib/takeoff/brief-takeoff-framing";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import {
  readBriefTakeoffFraming, readDossierDocuments, readDossierPlanSet, readPlanSetFiles,
} from "@/lib/takeoff/launch-dossier-server";
import { launchError } from "@/lib/takeoff/launch-request-errors-server";
import { wakeTakeoffLaunchConsumer } from "@/lib/takeoff/launch-request-evaluation-server";
import {
  maskTakeoffDossierChange, maskTakeoffPieces,
} from "@/lib/takeoff/request-activity";
import { readTakeoffVisibleSources } from "@/lib/takeoff/source-visibility-server";
import type { Database, Json } from "@/types/database";

export { databaseError, readAutomaticTakeoffPayerNotice, readBriefConfirmationPayerNotice, type TakeoffLaunchGestureResult } from "./launch-payer-server";
export { launchError } from "@/lib/takeoff/launch-request-errors-server";
export { countUnstoredPlanPages, planPagesPastLimit } from "@/lib/takeoff/launch-plan-pages-server";
export { logicalPlanKey, planSetCopiesSetAside, readPlansAnalysedBefore } from "@/lib/takeoff/launch-plan-coverage-server";
export {
  evaluateTakeoffLaunchRequests, wakeTakeoffLaunchConsumer, type TakeoffLaunchEvaluation,
} from "@/lib/takeoff/launch-request-evaluation-server";
export { dispatchLaunchRequestJobs, planUnitJobs } from "@/lib/takeoff/launch-request-jobs-server";
export { launchTakeoffRelaunch, relaunchManifest, type TakeoffRelaunchResult } from "@/lib/takeoff/relaunch-command-server";

type Service = SupabaseClient<Database>;
type Context = AuthenticatedTenantContext;

/** Whether both cut-offs are set, on the database's clock: before, nothing of this module writes. */
export async function isTakeoffLaunchActive(service: Service = createServiceRoleClient()) {
  const { data, error } = await service.rpc("takeoff_launch_is_active");
  if (error) databaseError(error, "Impossible de lire l’activation du démarrage automatique du métré.");
  return data === true;
}

/**
 * The pauses before a confirmation is sent again. The brief's check never waits for a lock: any write on the affaire in
 * progress (the event that ends an analysis, the plans synchronised when the dossier opens, a colleague's edit) refuses
 * it for the few milliseconds that write lasts.
 */
const CONFIRMATION_REPLAY_PAUSES_MS = [100, 300];

/**
 * The confirmation of an affaire's brief through the server, in one commit: the member's right to confirm it, the
 * brief's compare-and-set on the revision the member saw, its event, the reservation of the affaire's automatic request
 * and the member's mandate. The mandate is payable only when the confirmation carries the payer notice it was shown
 * with (`notice`, from `readAutomaticTakeoffPayerNotice`); otherwise the brief is confirmed and the request waits for a
 * gesture. A replay, or the identical submission of a confirmation whose answer was lost, returns the request as it is.
 */
export async function confirmAffaireBriefWithTakeoff(input: {
  context: Context; projectId: string; expectedUpdatedAt: string; plans: BriefPlanSelection; notice: string | null; host: string | null; protocol?: string | null;
  paymentChoice?: TakeoffPaymentChoice;
  framing?: { choice: BriefTakeoffChoice; preparationRevision: number | null };
}) {
  const { context } = input;
  const service = createServiceRoleClient();
  const payer = { ...context, projectId: input.projectId };
  const payment = input.plans.length && input.paymentChoice ? resolveTakeoffPayment(payer, input.paymentChoice, service) : null;
  const [subscription, session] = await Promise.all([
    input.plans.length ? payment?.then(({ selection }) => ({ issue: null, selection }))
      ?? readPayerSubscription(service, context, input.projectId, input.host, input.protocol) : null,
    // The member's verified session claims: the database evaluates the released brief policy under them (none refuses).
    context.supabase.auth.getClaims().then(({ data, error }) => (error ? null : data?.claims ?? null), () => null),
  ]);
  const choice = await attestBriefPlanChoice(context, input.projectId, input.plans);
  if ("message" in choice) return { outcome: "choice_refused" as const, takeoff: null, ...choice };
  if (input.paymentChoice && subscription) {
    const { data: expected, error } = await payerNoticeDigest(service, payer, subscription.selection);
    if (error) databaseError(error, "Impossible de vérifier le mandat de paiement du métré.");
    if (!input.notice || expected !== input.notice) return { outcome: "choice_refused" as const, takeoff: null,
      code: "TAKEOFF_PAYER_NOTICE_CHANGED", message: "Le payeur, les réglages ou le budget du métré ont changé. Rechargez la mention de paiement." };
  }
  let framing: BriefTakeoffFraming | typeof input.framing;
  let replayOnly = false;
  let framingError = "La préparation a changé. Vérifiez à nouveau les objectifs du métré.";
  if (input.framing) {
    // Older clients can recover the exact receipt without using their former framing to start a new analysis.
    const checked = input.framing.choice.useSavedPreparation
      ? await readBriefTakeoffFraming(context, input.projectId, input.plans, input.framing.choice)
      : { ready: false as const, messages: ["Validez les quatre étapes de préparation avant de lancer le métré."] };
    const calibration = checked.ready ? checked.framing.preparation.conventions.calibration : null;
    const calibrationChanged = calibration?.reference_line && calibration.document_id
      && choice.plans[calibration.document_id]?.sha256 !== calibration.reference_line.source_sha256;
    if (checked.ready && !calibrationChanged && checked.framing.preparationRevision === input.framing.preparationRevision) {
      framing = checked.framing;
    } else {
      // The exact receipt can still be replayed after the saved draft changes.
      framing = input.framing;
      replayOnly = true;
      if (!checked.ready) framingError = checked.messages[0] ?? framingError;
      else if (calibrationChanged) framingError = "Le PDF a changé. Repointez la référence sur la copie actuelle.";
    }
  }
  // Opening the brief reads an initial notice before the picker can quote the key.
  // Only confirming a payable, implicit plan must still match Mon profil.
  if (!replayOnly && input.notice && !payment && subscription?.selection) await assertImplicitTakeoffPlan(context);
  if (!replayOnly) await sealTakeoffPayment(payer, await payment, service);
  const parameters = {
    p_tenant_id: context.tenantId, p_project_id: input.projectId, p_actor: context.userId,
    // No notice: the brief is confirmed and engages nobody.
    p_expected_updated_at: input.expectedUpdatedAt, p_plans: choice.plans, p_notice: (!replayOnly && subscription ? input.notice : null) as string,
    p_module_default: takeoffModuleDefault(), ...(replayOnly ? { p_blocked_reason: "MANDATE_REQUIRED" }
      : subscription ? selectionParameters(subscription) : {}),
    p_actor_claims: session as unknown as Json,
  };
  const send = async () => framing
    ? await service.rpc("confirm_affaire_brief_framing", { ...parameters, p_framing: framing, p_replay_only: replayOnly })
    : await service.rpc("confirm_affaire_brief_plan_choice", parameters);
  // Rolled back whole by the database: nothing was recorded, and the revision the member saw is compared again.
  const crossed = (code?: string) => code === "40001" || code === "40P01";
  let answer = await send();
  for (const pause of CONFIRMATION_REPLAY_PAUSES_MS) {
    if (!crossed(answer.error?.code)) break;
    await new Promise((resolve) => setTimeout(resolve, pause));
    answer = await send();
  }
  const { data, error } = answer;
  if (crossed(error?.code)) return { outcome: "busy" as const, takeoff: null };
  if (error?.message === "TAKEOFF_BRIEF_FRAMING_CHANGED") {
    return { outcome: "choice_refused" as const, takeoff: null, code: error.message,
      message: framingError };
  }
  if (error?.message === "TAKEOFF_BRIEF_PLAN_CHANGED" || error?.message === "TAKEOFF_LAUNCH_INACTIVE") {
    return { outcome: "choice_refused" as const, takeoff: null, code: error.message, message: error.message === "TAKEOFF_BRIEF_PLAN_CHANGED"
      ? BRIEF_PLAN_CHANGED : "Le lancement par plan est indisponible. Vous pouvez confirmer sans analyser." };
  }
  if (error?.message === "INTAKE_ANALYSIS_REQUIRED" || error?.message === "INTAKE_ANALYSIS_RUNNING") {
    const outdatedBrief = "Lancez l’analyse pour actualiser le brief avant de confirmer.";
    if (error.message === "INTAKE_ANALYSIS_REQUIRED" && error.hint === outdatedBrief && input.plans.length) {
      // The confirmation transaction was rolled back. If a checked copy caused
      // the refusal, give the member the specific recovery action for that copy.
      const current = await service.rpc("takeoff_brief_plan_options", { p_tenant_id: context.tenantId,
        p_project_id: input.projectId, p_plans: choice.plans });
      if (!current.error && current.data.length !== input.plans.length) {
        return { outcome: "choice_refused" as const, takeoff: null, code: "TAKEOFF_BRIEF_PLAN_CHANGED", message: BRIEF_PLAN_CHANGED };
      }
    }
    return { outcome: "analysis_pending" as const, takeoff: null, message: error.message === "INTAKE_ANALYSIS_REQUIRED"
      // The database's hint, said for the gesture just made (a launch of the takeoff is not « l’analyse » it asks for) and
      // without a gesture a reader of the affaire cannot make: classified by « Classer les pièces » or by hand, or removed.
      ? (error.hint === "Lancez l’analyse ou retirez les pièces en attente avant de confirmer."
        ? "Des pièces du dossier sont encore à classer. Elles doivent être classées ou retirées, dans les documents, avant la confirmation."
        : outdatedBrief)
      : "Attendez la fin de l’analyse du dossier avant de confirmer." };
  }
  if (error?.code === "P0002") return { outcome: "not_found" as const, takeoff: null };
  if (error) launchError(error, "Impossible de confirmer le brief affaire.");
  const row = ((data ?? []) as Array<GestureRow & { outcome: string }>)[0];
  if (!row || row.outcome === "conflict") return { outcome: "conflict" as const, takeoff: null };
  if (row.state === "evaluating") wakeTakeoffLaunchConsumer();
  return { outcome: row.outcome as "confirmed" | "replayed",
    takeoff: await gestureResult(service, row, context.userId, subscription?.issue !== "LOCAL_RUNTIME_REQUIRED") };
}

/**
 * « Reprendre avec mon forfait » / « Prendre en charge avec mon forfait »: an operator who may launch on the affaire takes
 * its waiting request on their own subscription, on this Mac, by an explicit gesture; they then receive its end. The
 * gesture names the revision of the mandate and the action the affaire's options showed (readAffaireTakeoffLaunchState):
 * when either moved, it is refused. A blocked mandate is never lifted by a later connection alone.
 */
export async function assumeTakeoffLaunchRequest(input: {
  context: Context; projectId: string; requestId: string; seenRevision: number; action: "take_on" | "resume"; host: string | null; protocol?: string | null;
  paymentChoice?: TakeoffPaymentChoice;
  expectedPlan?: ChatGptPreferences & { authorizationId: string };
}) {
  const { context, projectId } = input;
  await assertPreparationProjectAccess(context, projectId, true);
  const service = createServiceRoleClient();
  if (!input.paymentChoice) {
    await assertImplicitTakeoffPlan(context);
    const { data: mandate, error } = await service.from("takeoff_launch_requests").select("mandate_selection")
      .eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("id", input.requestId).maybeSingle();
    if (error) databaseError(error, "Impossible de vérifier le mandat du métré.");
    if (usesTakeoffApiKey({ execution_selection: mandate?.mandate_selection })) {
      throw takeoffPaymentChoiceRequired("Choisissez qui paiera le métré avant de reprendre la demande.");
    }
  }
  const payment = input.paymentChoice ? await resolveTakeoffPayment({ ...context, projectId }, input.paymentChoice, service) : null;
  const subscription = payment ? { issue: null, selection: payment.selection }
    : await readLocalChatGptSubscription({ userId: context.userId, tenantId: context.tenantId }, input.host, undefined, input.protocol);
  if (subscription.issue) {
    throw new TakeoffError({ status: 422, code: TakeoffErrorCode.AI_PROVIDER, retryable: false,
      message: describeTakeoffLaunchReason(subscription.issue) });
  }
  const expected = input.expectedPlan;
  if (expected && (payment || subscription.selection.authorizationId !== expected.authorizationId ||
    subscription.selection.model !== expected.model || subscription.selection.reasoningEffort !== expected.reasoningEffort)) {
    throw takeoffPaymentSettingsChanged("Le compte ou les réglages du forfait ont changé. Rechargez les réglages avant de reprendre.");
  }
  const offered = await sealOfferedGesturePayment(service, { ...context, projectId }, payment, input);
  if (offered === "not_found") launchError({ message: "TAKEOFF_LAUNCH_REQUEST_NOT_FOUND" }, "");
  const { data, error } = await service.rpc("take_on_takeoff_launch_request", {
    p_tenant_id: context.tenantId, p_project_id: projectId, p_actor: context.userId, p_request_id: input.requestId,
    p_seen_revision: input.seenRevision, p_action: input.action, p_host: subscription.selection.hostId,
    p_selection: subscription.selection as unknown as Json, p_module_default: takeoffModuleDefault(),
  });
  if (error) launchError(error, "Impossible d’enregistrer qui paie le métré de cette affaire.");
  const row = ((data ?? []) as Array<GestureRow & { outcome: string }>)[0];
  if (!row || row.outcome === "moved") throw takeoffRequestMoved();
  if (row.state === "evaluating") wakeTakeoffLaunchConsumer();
  return (await gestureResult(service, row, context.userId, true))!;
}

/**
 * « Arrêter le reste du métré »: an operator who may launch on the affaire stops the plans of its running request not
 * read yet; the plans read stay, and the request ends on that (its requester is told when some plan was read).
 */
export async function stopTakeoffLaunchRequest(input: { context: Context; projectId: string; requestId: string }) {
  const { context } = input;
  await assertPreparationProjectAccess(context, input.projectId, true);
  const { data, error } = await createServiceRoleClient().rpc("stop_takeoff_launch_request", {
    p_tenant_id: context.tenantId, p_project_id: input.projectId, p_actor: context.userId, p_request_id: input.requestId,
  } as never);
  if (error) launchError(error, "Impossible d’arrêter le métré.");
  const row = (data as Array<{ outcome: string; request_state: string; canceled_units: number }> | null)?.[0];
  if (!row) throw new TakeoffError({ status: 500, code: TakeoffErrorCode.INTERNAL_ERROR, retryable: false, message: "Impossible d’arrêter le métré." });
  return { outcome: row.outcome as "stopped" | "not_running", state: row.request_state as TakeoffLaunchRequestState,
    canceledUnits: row.canceled_units };
}

// What the affaire shows: the state of its latest request, its reason and the gesture it allows, to its readers.

export type AffaireTakeoffLaunchView = {
  /** The owner set both cut-offs. */
  active: boolean;
  /**
   * A dossier confirmed with no request: confirmed before the activation (every confirmation since reserves its request in
   * its own transaction), so it is not armed: its last job, or the options of the takeoff.
   */
  confirmedWithoutRequest: boolean;
  request: null | {
    id: string; origin: "automatic" | "manual"; state: TakeoffLaunchRequestState;
    /** The revision of its mandate: a gesture names it, and is refused when it moved. */
    mandateRevision: number;
    reason: TakeoffLaunchReason | null; message: string | null; pieces: TakeoffLaunchPiece[];
    /** Lot 4: the bounds of a reading against the list of items, when they refused the request. */
    readingBounds: PosteReadingBoundsFacts | null;
    hasPayer: boolean; payerIsViewer: boolean;
    /** A launch canceled before it started: who canceled it, as this reader names them (« vous », a name); else null. */
    canceledBy: string | null;
    createdAt: string; admittedAt: string | null; closedAt: string | null;
    outcome: "success" | "failure" | "canceled" | "partial" | null;
    /** The job of its first unit: its grouped unit (lot 2), or its first plan (lot 3, readTakeoffLaunchRequestUnits lists them all). */
    jobId: string | null;
    /** Each unit in one state: read, failed, cancelled, or closed before its start (lot 3). */
    units: { expected: number | null; succeeded: number; failed: number; canceled: number; notStarted: number };
    action: TakeoffLaunchAction;
    actionLabel: string | null;
  };
  /** « Dossier modifié depuis l’analyse »: plans added, replaced or removed since the latest admitted request sealed its own. */
  dossierChangedSinceAnalysis: null | { added: TakeoffLaunchPiece[]; replaced: TakeoffLaunchPiece[]; removed: TakeoffLaunchPiece[] };
};

type RequestRow = {
  id: string; origin: string; state: string; reason_code: string | null; reason_details: unknown; payer_id: string | null;
  mandate_revision: number;
  created_at: string; updated_at: string; admitted_at: string | null; closed_at: string | null; outcome: string | null;
  units_expected: number | null; units_succeeded: number; units_failed: number; units_canceled: number; units_not_started: number;
};

/**
 * Reading never spends: it reads the requests the member may read and the plans of the dossier, nothing else. The
 * request shown is the affaire's latest execution, never hidden by an automatic start set aside for it.
 */
export async function readAffaireTakeoffLaunchState(context: Context, projectId: string, known?: {
  /** The launch activation, read by the caller a moment before. */
  active: boolean;
  /** The database's gesture for the request the takeoff marker showed, read by the marker just before (same request). */
  shown: { requestId: string; action: unknown } | null;
}): Promise<AffaireTakeoffLaunchView> {
  await assertPreparationProjectAccess(context, projectId);
  const service = createServiceRoleClient();
  const [active, requests, brief, viewers] = await Promise.all([
    known ? known.active : isTakeoffLaunchActive(service),
    context.supabase.from("takeoff_launch_requests")
      .select("id, origin, state, reason_code, reason_details, payer_id, mandate_revision, created_at, updated_at, admitted_at, closed_at, outcome, units_expected, units_succeeded, units_failed, units_canceled, units_not_started")
      .eq("tenant_id", context.tenantId).eq("project_id", projectId)
      .or("reason_code.is.null,reason_code.neq.ANALYSIS_NOT_REQUESTED")
      // A plan opened by hand (« Mesurer ce plan à la main ») is no launch: the zone and « Lancer le métré » never take it.
      .neq("intent", "hand_measure")
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(5),
    context.supabase.from("affaire_briefs").select("status").eq("tenant_id", context.tenantId).eq("project_id", projectId).maybeSingle(),
    import("@/lib/takeoff/resume-viewer-server").then(({ readTakeoffResumeViewers }) => readTakeoffResumeViewers({
      supabase: context.supabase, tenantId: context.tenantId, member: context, projectIds: [projectId] })),
  ]);
  if (requests.error) databaseError(requests.error, "Impossible de lire le métré de l’affaire.");
  if (brief.error) databaseError(brief.error, "Impossible de lire le brief de l’affaire.");
  const rows = (requests.data ?? []) as RequestRow[];
  // An automatic start set aside by a relaunch is never shown; a launch a member canceled is (the affaire's latest gesture).
  const latest = rows.find((row) => !isTakeoffLaunchRequestSetAside(row.state, row.reason_code)) ?? rows[0] ?? null;
  if (!latest) {
    return { active, confirmedWithoutRequest: brief.data?.status === "confirme", request: null, dossierChangedSinceAnalysis: null };
  }

  const reason = isTakeoffLaunchReason(latest.reason_code) ? latest.reason_code : null;
  const details = (latest.reason_details ?? {}) as { pieces?: unknown; reading_bounds?: unknown };
  const readingBounds = readPosteReadingBoundsFacts(details.reading_bounds);
  const named = Array.isArray(details.pieces) ? details.pieces.flatMap((piece) => {
    const entry = piece as { id?: unknown; name?: unknown };
    return typeof entry?.id === "string" && typeof entry.name === "string" ? [{ id: entry.id, name: entry.name }] : [];
  }) : [];
  // A piece is named only to a member who may read it.
  const pieces = named.length ? maskTakeoffPieces(named, await readTakeoffVisibleSources({ supabase: context.supabase,
    tenantId: context.tenantId, projectId, ids: named.map((piece) => piece.id) })) : named;
  const handed = known?.shown?.requestId === latest.id ? known.shown : null;
  const [allowed, jobs, dossierChangedSinceAnalysis, cancelers] = await Promise.all([
    handed ? { data: handed.action, error: null }
      : service.rpc("takeoff_launch_request_action", { p_request_id: latest.id, p_actor: context.userId }),
    // Its first unit by its place in the recorded order (a unit's key is a plan copy's identifier, not the members' order).
    latest.admitted_at ? service.rpc("read_takeoff_launch_request_units", { p_tenant_id: context.tenantId, p_project_id: projectId,
      p_request_id: latest.id })
      : Promise.resolve({ data: null, error: null }),
    latest.admitted_at ? readDossierChangeSinceAnalysis(context, projectId, latest.id) : Promise.resolve(null),
    takeoffCancelerOf(latest) ? readTakeoffCancelers(context, [latest]) : Promise.resolve(null),
  ]);
  const canceler = takeoffCancelerOf(latest);
  const canceledBy = canceler ? cancelers?.get(canceler) ?? null : null;
  if (allowed.error) databaseError(allowed.error, "Impossible de lire le métré de l’affaire.");
  if (jobs.error) databaseError(jobs.error, "Impossible de lire l’analyse du métré.");
  const action = viewerLaunchAction(allowed.data, Boolean(viewers(projectId).executionHostId), latest.state, latest.reason_code);

  return {
    active, confirmedWithoutRequest: false,
    request: {
      id: latest.id, origin: latest.origin === "manual" ? "manual" : "automatic", state: latest.state as TakeoffLaunchRequestState,
      mandateRevision: latest.mandate_revision,
      reason, pieces, readingBounds,
      message: canceler ? describeTakeoffLaunchCancel(canceledBy) : reason ? describeTakeoffLaunchReason(reason, pieces, readingBounds)
        : latest.state === "superseded" ? describeTakeoffLaunchReason("SUPERSEDED") : null,
      hasPayer: latest.payer_id !== null, payerIsViewer: latest.payer_id === context.userId, canceledBy,
      createdAt: latest.created_at, admittedAt: latest.admitted_at, closedAt: latest.closed_at,
      outcome: latest.outcome as NonNullable<AffaireTakeoffLaunchView["request"]>["outcome"],
      jobId: ((jobs.data as { units?: Array<{ job_id?: string }> } | null)?.units?.[0]?.job_id) ?? null,
      units: { expected: latest.units_expected, succeeded: latest.units_succeeded, failed: latest.units_failed, canceled: latest.units_canceled,
        notStarted: latest.units_not_started },
      action, actionLabel: describeTakeoffLaunchAction(action),
    },
    dossierChangedSinceAnalysis,
  };
}

/** The plan set a request sealed: that of the plans its sealed preparation reads (kept when its analysis is deleted). */
export function sealedPlanSetId(snapshot: unknown) {
  const sources = (snapshot as { preparation?: { sources?: unknown } } | null)?.preparation?.sources;
  const plan = (Array.isArray(sources) ? sources : []).find((source) => {
    const entry = source as { kind?: unknown; active?: unknown; plan_set_id?: unknown };
    return entry?.kind === "plan" && entry.active === true && typeof entry.plan_set_id === "string";
  }) as { plan_set_id: string } | undefined;
  return plan?.plan_set_id ?? null;
}

/**
 * The plan set a request sealed, with its copies; `dossier` when it is the dossier's import set, whose plans without a
 * working copy count. A request without a sealed preparation reads the dossier's.
 */
async function readRequestPlanSet(service: Service, tenantId: string, projectId: string, planSetId: string | null) {
  const dossier = await readDossierPlanSet(service, tenantId, projectId);
  if (!planSetId || planSetId === dossier?.id) return dossier ? { ...dossier, dossier: true } : null;
  return { id: planSetId, files: await readPlanSetFiles(service, tenantId, planSetId), dossier: false };
}

/**
 * The plans of the dossier against the plans the request sealed (read by the server after the access check): its plan
 * set's copies, and every plan classified in the dossier since that has no working copy (it is listed, never invisible).
 * Each is named only to the member who may read its source, by the plan files' and dossier pieces' own policies
 * evaluated for that member (`member`: their session); anyone else reads « Plan N ». The plan set compared is the one
 * the request sealed: a relaunch on another set than the dossier's is compared with that set alone.
 */
export async function readDossierChangeSinceAnalysis(member: Pick<Context, "supabase" | "tenantId">, projectId: string,
  requestId: string) {
  const service = createServiceRoleClient();
  const { tenantId } = member;
  const [{ data: request, error }, documents] = await Promise.all([
    service.from("takeoff_launch_requests").select("manifest, preparation_snapshot").eq("id", requestId).eq("tenant_id", tenantId).maybeSingle(),
    readDossierDocuments(service, tenantId, projectId),
  ]);
  if (error) databaseError(error, "Impossible de lire le métré de l’affaire.");
  const planSet = await readRequestPlanSet(service, tenantId, projectId, sealedPlanSetId(request?.preparation_snapshot));
  const change = describeDossierChangeSinceAnalysis(request?.manifest as AnyTakeoffLaunchManifest | null, planSet?.files ?? [],
    planSet?.dossier === false ? [] : documents);
  if (!change) return null;
  const visible = await readTakeoffVisibleSources({ supabase: member.supabase, tenantId, projectId,
    ids: [...change.added, ...change.replaced, ...change.removed].map((piece) => piece.id) });
  return maskTakeoffDossierChange(change, visible);
}
