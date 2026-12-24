import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { conflict } from "@/lib/http/api-response";
import { assertLocalChatGptHost } from "@/lib/ai/chatgpt-local-auth";
import { getConfirmedTakeoffExecutionOwner } from "@/lib/ai/chatgpt-takeoff";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { nullable } from "@/lib/supabase/nullable";
import { readAllRows } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { getTakeoffLevelCProcessingConfigForTenant, takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { sealedMeasuringOrder } from "@/lib/takeoff/item-list-seal-server";
import { deriveDeterministicJobId } from "@/lib/takeoff/job-creation-input";
import { resolvePlanSetSourceFile } from "@/lib/takeoff/job-creation-repository";
import {
  intakeDocumentsByPlanFile, logicalPlanKey, planSetCopiesSetAside, readPlansAnalysedBefore,
} from "@/lib/takeoff/launch-plan-coverage-server";
import { countUnstoredPlanPages, planPagesPastLimit } from "@/lib/takeoff/launch-plan-pages-server";
import {
  buildTakeoffLaunchManifest, describeTakeoffLaunchReason, describeTakeoffRelaunchWithoutPlans, splitTakeoffLaunchManifest,
  TAKEOFF_GROUPED_UNIT_KEY, type TakeoffLaunchManifest, type TakeoffLaunchOrder, type TakeoffRelaunchChoice,
} from "@/lib/takeoff/launch-request";
import { launchError } from "@/lib/takeoff/launch-request-errors-server";
import { dispatchLaunchRequestJobs, launchJobPayload, planUnitJobs } from "@/lib/takeoff/launch-request-jobs-server";
import { isTakeoffPlanDispatchActive } from "@/lib/takeoff/local-dispatcher";
import { TAKEOFF_NANO_USD_PER_CENT, type TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import { takeoffPaymentChoiceRequired, usesTakeoffApiKey } from "@/lib/takeoff/payment-mandate-server";
import { assertImplicitTakeoffPlan, resolveTakeoffPayment, sealTakeoffPayment } from "@/lib/takeoff/payment-server";
import { itemListReadingTooLarge, sealItemListReading } from "@/lib/takeoff/poste-reading-admission-server";
import { planReadingReceipt } from "./plan-reading-receipt-server";
import { recoveryRefused, sameRecoveryScope, savedReadings } from "./reading-recovery-server";
import { parsePreparationSnapshot } from "./preparation-source-loader";
import { scopePlanReading } from "./plan-reading-scope";
import { recoveryChoices, type PlanReadingChoices } from "./plan-reading-choices";
import { postesAskedBy } from "./poste-reading-bounds";
import { createTakeoffPreparationSnapshot, TakeoffPreparationNotReadyError, type TakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import { assertConfirmedTakeoffPreparation, confirmedReferenceCoverage } from "@/lib/takeoff/preparation-server";
import {
  checkCurrentCommandCopies, currentPlanCopies, recordedPlanPieces, relaunchIdentities, type CurrentPlanCopies,
} from "@/lib/takeoff/relaunch-plan-copies-server";
import { isTakeoffSourceVisible } from "@/lib/takeoff/request-activity";
import { readTakeoffVisibleSources } from "@/lib/takeoff/source-visibility-server";
import type { Database, Json } from "@/types/database";
import { databaseError } from "./launch-payer-server";

type Service = SupabaseClient<Database>;
type Context = AuthenticatedTenantContext;

// An explicit command: a relaunch from the takeoff's options, on the subscription of the member who clicks.

/**
 * `already_running` names the analysis that runs: a request's, or one launched outside any request before the activation
 * (no `requestId` then). `plans_to_choose` records nothing: a plan of the analysis it replaces has no working copy now,
 * and the member chooses which of its other plans to read (`choice`), by a command that names them.
 */
export type TakeoffRelaunchResult = {
  outcome: "admitted" | "replayed" | "already_running" | "plans_to_choose" | "stale"; requestId: string | null; jobId: string | null;
  choice?: TakeoffRelaunchChoice;
};


/**
 * A manual request created, sealed and admitted in one commit from the member's confirmed preparation, naming the
 * analysis it replaces (none for the affaire's first analysis: its intent is then « initial »); its end goes to that
 * member. The intent key is answered first: a double click or a replay gets
 * what the command answered (its job, or the analysis that was running then), whatever changed since; the same key for
 * another command is a conflict. While another request of the affaire runs, the command is recorded as refused.
 * Once the owner activated one analysis per plan, the command reads only the plans it names (`planFileIds`), by default
 * the plan of the analysis it replaces, each as its own unit; a plan added to the dossier after the analysis is read by
 * a command that names it and the analysis it extends; the first analysis of an affaire, launched without naming any
 * plan, reads every plan its preparation retains. The receipt is read first, whatever the activation now: the database
 * answers it under either identity the command can have had, and decides the order of its refusals.
 */
export async function launchTakeoffRelaunch(input: {
  context: Context; projectId: string; planSetId: string; preparationRevision: number; intentKey: string;
  predecessorJobId: string | null; planFileIds?: string[] | null; host?: string | null; protocol?: string | null;
  paymentChoice?: TakeoffPaymentChoice;
  choices?: PlanReadingChoices;
  expectedPlanRequests?: Record<string, string | null>;
}): Promise<TakeoffRelaunchResult> {
  const { context } = input;
  await assertPreparationProjectAccess(context, input.projectId, true);
  // The address of the gesture first: its job is started on this Mac right after the admission commits, and an address
  // that cannot use the subscription must not leave an admitted request with an undispatched job.
  if (input.host !== undefined) {
    try {
      assertLocalChatGptHost(input.host, input.protocol);
    } catch {
      throw new TakeoffError({ status: 422, code: TakeoffErrorCode.AI_PROVIDER, retryable: false,
        message: describeTakeoffLaunchReason("HOST_NOT_AUTHORISED") });
    }
  }
  const service = createServiceRoleClient();
  const intent: TakeoffLaunchManifest["intent"] = input.predecessorJobId ? "reread_plans" : "initial";
  const command = { p_tenant_id: context.tenantId, p_project_id: input.projectId, p_actor: context.userId,
    p_intent_key: input.intentKey, p_intent: intent,
    // None for a first analysis.
    p_predecessor_job_id: nullable(input.predecessorJobId ?? null),
    p_plan_set_id: input.planSetId, p_preparation_revision: input.preparationRevision };
  // The command's receipt first, before any read of the plan set: a double click or a replay gets what it answered
  // whatever changed since, the activation included. A command naming its plans has one identity, scoped to them; one
  // naming none, M4's or the one scoped to the plans of the analysis it replaces (derived here, not named). It is looked
  // up under the copies that analysis read; when another identity holds the key, under each identity the same command
  // can have had since (the copies the dossier's replacements of those plans went through). Another selection of plans
  // under the same key is a conflict.
  const commandPlans = await relaunchCommandPlans(service, input);
  if (input.choices && !input.planFileIds?.length) throw conflict("Nommez les plans à analyser.");
  const replay = (planFileIds: string[] | null) => input.choices
    ? customPlanCommand(service, input) : service.rpc("replay_manual_takeoff_plan_request",
    { ...command, p_plan_file_ids: planFileIds as string[], p_plans_named: Boolean(input.planFileIds?.length) });
  let { data: replayed, error: replayError } = await replay(commandPlans.ids);
  if (replayError?.message === "TAKEOFF_LAUNCH_INTENT_CONFLICT" && commandPlans.derived) {
    for (const identity of await relaunchIdentities(service, context.tenantId, input.planSetId, commandPlans.ids!)) {
      const answer = await replay(identity);
      if (answer.error?.message === "TAKEOFF_LAUNCH_INTENT_CONFLICT") continue;
      ({ data: replayed, error: replayError } = answer);
      break;
    }
  }
  if (input.choices && (replayError?.code === "PGRST202" || replayError?.code === "42883")) {
    throw conflict("La relecture personnalisée sera disponible après la mise à jour de la base.");
  }
  if (replayError) launchError(replayError, "Impossible de relancer le métré.");
  const recorded = (replayed as Array<{ outcome: string; request_id: string; job_id: string | null }> | null)?.[0];
  if (recorded) {
    return { outcome: recorded.outcome as TakeoffRelaunchResult["outcome"], requestId: recorded.request_id, jobId: recorded.job_id };
  }
  if (commandPlans.predecessorUsedKey && !input.paymentChoice) {
    throw takeoffPaymentChoiceRequired("Choisissez qui paiera cette nouvelle analyse du métré.");
  }
  if (await isTakeoffPlanDispatchActive(service)) {
    // No receipt: the plans of the analysis it replaces are read at their current copies.
    const current = commandPlans.derived
      ? await currentPlanCopies(service, context, input.projectId, input.planSetId, commandPlans.ids!) : null;
    return launchTakeoffPlanCommand(service, input, command, current?.scope ?? commandPlans.ids, current, commandPlans.names);
  }
  // Plans are named one by one only by one analysis per plan.
  if (input.planFileIds?.length || input.choices) {
    throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false,
      message: "Une analyse groupée lit tous les plans de sa préparation : relancez-la sans choisir de plans." });
  }
  const { snapshot, owner, config, payment } = await relaunchSeal(service, input);
  const jobId = deriveDeterministicJobId(context.tenantId,
    `takeoff-request-command:${input.projectId}:${input.intentKey}:${TAKEOFF_GROUPED_UNIT_KEY}`);
  const plans = snapshot.preparation.sources.filter((source) => source.active && source.kind === "plan");
  const sourceFile = await resolvePlanSetSourceFile({ supabase: context.supabase, tenantId: context.tenantId, planSetId: input.planSetId,
    jobId, maxPages: config.maxPdfPages, selectedFileIds: plans.map((source) => source.document_id) });
  // A grouped command (one analysis per plan not active): the free extraction.
  const order = await relaunchOrder(service, context, input.projectId, false, snapshot);
  const relaunched = await relaunchManifest(service, context, input.planSetId, snapshot, config, intent,
    planSetCopiesSetAside(snapshot.preparation.sources, input.planSetId), order.order);
  const { manifest, refusal: tooLarge } = await sealItemListReading(relaunched.manifest, async () => config, order.items);
  if (tooLarge) throw itemListReadingTooLarge(tooLarge);
  await sealTakeoffPayment({ ...context, projectId: input.projectId }, payment, service);
  const { data, error } = await service.rpc("launch_manual_takeoff_request", {
    ...command, p_host: owner.execution_host_id, p_selection: snapshot.execution_selection as unknown as Json,
    p_manifest: manifest as unknown as Json, p_snapshot: snapshot as unknown as Json,
    p_job: launchJobPayload(jobId, input.planSetId, sourceFile, owner.execution_host_id),
    p_module_default: takeoffModuleDefault(),
  });
  if (error?.message === "TAKEOFF_LAUNCH_PLAN_COPY_STALE") {
    await checkCurrentCommandCopies(service, input, plans.map((plan) => plan.document_id), snapshot);
  }
  if (error) launchError(error, "Impossible de relancer le métré.");
  const row = data?.[0];
  if (!row) throw new TakeoffError({ status: 500, code: TakeoffErrorCode.INTERNAL_ERROR, retryable: false, message: "Impossible de relancer le métré." });
  if (row.outcome === "admitted" && row.job_id) await dispatchLaunchRequestJobs({ jobIds: [row.job_id], host: input.host ?? null, protocol: input.protocol });
  return { outcome: row.outcome as TakeoffRelaunchResult["outcome"], requestId: row.request_id, jobId: row.job_id };
}

type RelaunchInput = Parameters<typeof launchTakeoffRelaunch>[0];

/** The member's confirmed preparation of the plan set and their own subscription; the caller records a key's `payment`. */
async function relaunchSeal(service: Service, input: RelaunchInput) {
  const { context } = input;
  const snapshot = await assertConfirmedTakeoffPreparation({ context, estimateVersionId: null, projectId: input.projectId,
    preparationRevision: input.preparationRevision, planSetId: input.planSetId, level: "C", provider: "chatgpt",
    ...(input.choices && { planReading: true }) });
  // The member's own subscription, as pinned at the confirmation of the preparation (its connection included), and the
  // same on this Mac now.
  const explicit = input.paymentChoice
    ? await resolveTakeoffPayment({ ...context, projectId: input.projectId }, input.paymentChoice, service) : null;
  if (explicit) {
    snapshot.execution_selection = explicit.selection;
    snapshot.confirmed_by = context.userId;
    snapshot.confirmed_at = new Date().toISOString();
  } else if (snapshot.execution_selection?.source === "personal_api_key") {
    throw takeoffPaymentChoiceRequired("Choisissez qui paiera la nouvelle analyse du métré.");
  }
  if (!explicit) await assertImplicitTakeoffPlan(context);
  const owner = await getConfirmedTakeoffExecutionOwner(context.supabase, context, snapshot,
    snapshot.execution_selection?.source === "personal_api_key" ? input.projectId : undefined, explicit?.apiMandate);
  if (!snapshot.execution_selection?.authorizationId) {
    throw new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, retryable: false,
      message: "Confirmez à nouveau la préparation pour utiliser votre forfait ChatGPT." });
  }
  const config = await getTakeoffLevelCProcessingConfigForTenant(context.tenantId, { supabase: service });
  // A key's mandate seals dollars only (no token ceiling): the manifest's tokens stay the tenant's figure, an estimate.
  if (explicit?.apiMandate) config.maxCostCents = explicit.apiMandate.maxNanoUsd / TAKEOFF_NANO_USD_PER_CENT;
  return { snapshot, owner, config, payment: explicit };
}

/**
 * The manifest of a member's command, with the plans it does not read (`omittedPlans`): the plan set's copies set aside,
 * and for a command of one analysis per plan, the plans an earlier analysis read that it does not name.
 */
/**
 * The measuring order a member's command seals (lot 4): the list of items behind the second order's activation, the free
 * extraction before it; a list still to prepare refuses the command.
 */
async function relaunchOrder(service: Service, context: Context, projectId: string, perPlan: boolean,
  snapshot: TakeoffPreparationSnapshot, approvedScope = snapshot.preparation.scope) {
  const order = await sealedMeasuringOrder(service, { tenantId: context.tenantId, projectId, payerId: context.userId, perPlan, plans: snapshot.preparation.sources,
    method: snapshot.preparation.measurement_method, scope: approvedScope });
  if ("blocked" in order) {
    if (order.blocked === "PREPARATION_NEEDS_REVIEW") {
      throw conflict("Les sources du métré ont changé. Vérifiez la méthode et confirmez à nouveau.", undefined, order.blocked);
    }
    throw conflict("Validez la liste des postes avant la mesure détaillée.", undefined, order.blocked);
  }
  return order;
}

export async function relaunchManifest(service: Service, context: Context, planSetId: string, snapshot: TakeoffPreparationSnapshot,
  config: { maxTotalTokens: number; maxCostCents: number }, intent: TakeoffLaunchManifest["intent"],
  omittedPlans: TakeoffLaunchManifest["coverage"]["plans_omitted"], order: TakeoffLaunchOrder) {
  const files = await readAllRows(() => context.supabase.from("plan_files").select("id, metadata", { count: "exact" })
    .eq("tenant_id", context.tenantId).eq("plan_set_id", planSetId).order("id"));
  if (files.error) databaseError(files.error, "Impossible de lire les plans de l’affaire.");
  const pieces = await recordedPlanPieces(service, context.tenantId, planSetId, (files.data ?? []).map((file) => file.id));
  const fileIds = new Set((files.data ?? []).map((file) => file.id.toLowerCase()));
  const heldPieces = new Set(pieces.values());
  return {
    manifest: buildTakeoffLaunchManifest({ intent, sources: snapshot.preparation.sources,
      intakeDocumentByPlanFile: intakeDocumentsByPlanFile(files.data ?? [], pieces),
      omittedPlans, ...confirmedReferenceCoverage(snapshot), preparationRevision: snapshot.preparation_revision,
      budget: { tokens: config.maxTotalTokens, cost_cents: config.maxCostCents }, order }),
    /** Whether a plan is one of the plan set now: its copy, or a copy of its dossier piece. */
    held: (plan: { id: string; intake_document_id: string | null }) => fileIds.has(plan.id.toLowerCase())
      || Boolean(plan.intake_document_id && heldPieces.has(plan.intake_document_id.toLowerCase())),
  };
}

/**
 * The plans a command's identity names (`ids`): those it names, else the plans the analysis it replaces read (its unit's
 * plan, or every plan of a grouped analysis, inside a request or not), as that analysis read them (`derived`); none for
 * a first analysis that names no plan (it reads every plan of its preparation), or for an analysis that names no plan of
 * the affaire. Read from the analysis alone, before any read of the plan set: the command's receipt is looked up with
 * them. `names`: each plan of that analysis as it named it.
 */
async function relaunchCommandPlans(service: Service, input: RelaunchInput): Promise<{
  ids: string[] | null; derived: boolean; names: Map<string, string>; predecessorUsedKey?: boolean;
}> {
  const names = new Map<string, string>();
  const named = input.planFileIds?.length ? [...new Set(input.planFileIds.map((id) => id.toLowerCase()))].sort() : null;
  if (!input.predecessorJobId) return { ids: named, derived: false, names };
  const { data: predecessor, error } = await service.from("takeoff_jobs").select("launch_unit_key, preparation_snapshot")
    .eq("tenant_id", input.context.tenantId).eq("project_id", input.projectId).eq("id", input.predecessorJobId!).maybeSingle();
  if (error) databaseError(error, "Impossible de lire l’analyse à relancer.");
  const predecessorUsedKey = usesTakeoffApiKey(predecessor?.preparation_snapshot);
  if (named) return { ids: named, derived: false, names, predecessorUsedKey };
  const sources = ((predecessor?.preparation_snapshot as { preparation?: { sources?: Array<{ document_id?: unknown;
    document_name?: unknown; kind?: unknown; active?: unknown }> } } | null)?.preparation?.sources ?? []);
  for (const source of sources) {
    if (typeof source.document_id === "string" && typeof source.document_name === "string") {
      names.set(source.document_id.toLowerCase(), source.document_name);
    }
  }
  const key = predecessor?.launch_unit_key;
  const read = key?.startsWith("plan:") ? [key.slice("plan:".length)]
    : sources.flatMap((source) => source.active === true && source.kind === "plan" && typeof source.document_id === "string"
      && !source.document_id.startsWith("upload:") ? [source.document_id] : []);
  if (!read.length) return { ids: null, derived: false, names, predecessorUsedKey };
  return { ids: [...new Set(read.map((id) => id.toLowerCase()))].sort(), derived: true, names, predecessorUsedKey };
}

type LaunchCommand = Pick<Database["public"]["Functions"]["launch_manual_takeoff_request"]["Args"],
  "p_tenant_id" | "p_project_id" | "p_actor" | "p_intent_key" | "p_intent" | "p_predecessor_job_id" | "p_plan_set_id" | "p_preparation_revision">;

/**
 * A command of one analysis per plan, after its receipt was looked up (none): the plans it names (`scope`), or every plan
 * its preparation retains for a first analysis that names none. A command names the analysis it replaces or extends (a
 * plan added to the dossier since included); without one it is the affaire's first analysis. The database decides its
 * refusals, in its own order (an automatic start that can still begin, then an affaire that has an analysis).
 */
async function launchTakeoffPlanCommand(service: Service, input: RelaunchInput,
  command: LaunchCommand, named: string[] | null, current: CurrentPlanCopies | null = null,
  names: ReadonlyMap<string, string> = new Map()): Promise<TakeoffRelaunchResult> {
  const { context } = input;
  if (input.predecessorJobId && !named) {
    throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false,
      message: "L’analyse à relancer n’appartient pas à cette affaire, ou ne nomme aucun plan : choisissez les plans à lire." });
  }
  const intent = command.p_intent as TakeoffLaunchManifest["intent"];
  // Only the plans named are read: the member's confirmed preparation of the plan set, the other plans set aside.
  const { snapshot: confirmed, owner, config, payment } = await relaunchSeal(service, input);
  const scope = named ?? confirmed.preparation.sources.filter((source) => source.active && source.kind === "plan")
    .map((source) => source.document_id).sort();
  const active = new Set(confirmed.preparation.sources.filter((source) => source.active && source.kind === "plan").map((source) => source.document_id));
  const missing = scope.filter((id) => !active.has(id));
  // A plan of the analysis it replaces with no working copy now cannot be confirmed with it: that analysis is not
  // relaunched as it was. Another of its plans missing from the confirmed preparation is asked to be confirmed first (the
  // member is never offered fewer plans without being told why). Then the member is told which plan has no copy and why,
  // by name, and chooses which of its other plans to read (a command that names them: another scope, under its own
  // identity); never asked to confirm the options with a plan that has no copy.
  const withoutCopy = current?.withoutCopy ?? [];
  if (missing.length > 0) {
    throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false,
      message: "Ce plan ne fait pas partie de la préparation confirmée : confirmez les options du métré avec ce plan, puis relancez." });
  }
  if (withoutCopy.length > 0) {
    const visible = await readTakeoffVisibleSources({ supabase: context.supabase, tenantId: context.tenantId, projectId: input.projectId,
      ids: withoutCopy.flatMap(({ id, piece }) => [id, piece]) });
    const named = withoutCopy.map(({ id, piece, removed }, index) => ({
      name: isTakeoffSourceVisible(visible, id, piece) ? names.get(id) ?? `Plan ${index + 1}` : `Plan ${index + 1}`,
      reason: removed ? "removed" as const : "copy_missing" as const }));
    const remaining = scope;
    if (remaining.length === 0) {
      throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false,
        message: describeTakeoffRelaunchWithoutPlans(named) });
    }
    const confirmedName = new Map(confirmed.preparation.sources.map((source) => [source.document_id, source.document_name]));
    return { outcome: "plans_to_choose", requestId: null, jobId: null, choice: { withoutCopy: named,
      remaining: remaining.map((id) => ({ id, name: confirmedName.get(id) ?? names.get(id) ?? "Plan" })) } };
  }
  let snapshot: TakeoffPreparationSnapshot;
  try {
    const preparation = scopePlanReading(confirmed.preparation, scope, input.choices);
    snapshot = createTakeoffPreparationSnapshot({
      preparation, reviewPlanAreas: confirmed.preparation.scope.plan_areas,
      confirmedBy: confirmed.confirmed_by, confirmedAt: confirmed.confirmed_at, revision: confirmed.preparation_revision,
      executionSelection: confirmed.execution_selection, referenceCoverage: confirmed.reference_coverage,
    });
  } catch (error) {
    if (error instanceof TakeoffPreparationNotReadyError) {
      throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false,
        message: "Ces plans ne peuvent pas être lus seuls avec la préparation confirmée : revoyez les options du métré." });
    }
    throw error;
  }
  if (input.choices) snapshot.plan_reading_choices = input.choices;
  // Read plan by plan, each plan within the page limit of a reading now, on its stored count or its pages counted on its
  // bytes (the count its sizing weighs): a plan past it is named.
  const countedPages = await countUnstoredPlanPages(service, snapshot.preparation.sources);
  const pastLimit = snapshot.preparation.sources.filter((source) => source.kind === "plan" && source.active
    && (source.page_count ?? countedPages.get(source.document_id) ?? 0) > config.maxPdfPages);
  if (pastLimit.length) throw planPagesPastLimit(pastLimit, config.maxPdfPages);
  // The dossier's limits on every plan the command reads, before its units (each is checked again on its own): read plan
  // by plan, the page limit is each plan's.
  const jobKey = `takeoff-request-command:${input.projectId}:${input.intentKey}`;
  await resolvePlanSetSourceFile({ supabase: service, tenantId: context.tenantId, planSetId: input.planSetId,
    jobId: deriveDeterministicJobId(context.tenantId, `${jobKey}:scope`), maxPages: config.maxPdfPages, selectedFileIds: scope,
    pagesPerPlan: true });
  // Not read by this command: the plan set's copies set aside, and the plans an earlier analysis read (they stay its),
  // except the plans it reads again, at any copy (a plan of the dossier replaced since is read at its new copy).
  // A plan read before is one of the plan set now (a plan whose copy and piece left it is not left out by this command,
  // and its removal is not told again); a revision the member set aside in the confirmed preparation stays set aside.
  // A targeted reread can narrow pages without changing the contours approved on the other pages.
  const order = await relaunchOrder(service, context, input.projectId, true, snapshot, confirmed.preparation.scope);
  const resume = input.choices?.resumeFrom;
  if (resume) {
    const mode = order.order.kind === "item_list" ? "list" : snapshot.preparation.measurement_method?.kind === "automatic" ? "automatic" : "direct";
    if (scope.length !== 1 || resume.mode !== mode) {
      throw recoveryRefused();
    }
    const previous = await context.supabase.from("takeoff_jobs").select("preparation_snapshot,launch_request_id").eq("tenant_id", context.tenantId)
      .eq("project_id", input.projectId).eq("id", resume.jobId).eq("status", "failed").maybeSingle();
    if (!previous.data?.launch_request_id) throw recoveryRefused();
    let prior;
    try { prior = parsePreparationSnapshot(previous.data.preparation_snapshot); }
    catch { throw recoveryRefused(); }
    // The sealed order is server-only. Follow just the failed job already visible under the viewer's RLS.
    const request = await service.from("takeoff_launch_requests").select("item_list_revision_id,asked:manifest->order->list->asked_item_ids")
      .eq("tenant_id", context.tenantId).eq("project_id", input.projectId).eq("id", previous.data.launch_request_id).maybeSingle();
    if (!prior || !request.data || request.data.item_list_revision_id !== input.choices?.listRevisionId) throw recoveryRefused();
    const settings = recoveryChoices(prior.plan_reading_choices, request.data.asked, request.data.item_list_revision_id);
    if (!settings || !sameRecoveryScope({ ...prior, plan_reading_choices: settings }, snapshot, scope[0])) throw recoveryRefused();
    const saved = (await savedReadings(context.tenantId, context.userId, [resume.jobId])).saved.get(resume.jobId);
    if (!saved || saved.mode !== resume.mode || saved.planId !== scope[0] || saved.requestId !== input.expectedPlanRequests?.[scope[0]] ||
      saved.revision !== input.preparationRevision || saved.calls !== resume.calls || saved.total !== resume.total) throw recoveryRefused();
  }
  if (input.choices) {
    const { itemIds, listRevisionId } = input.choices;
    const revision = order.order.kind === "item_list" ? order.order.list.revision_id : null;
    const selected = postesAskedBy(order.items, itemIds);
    if (listRevisionId !== revision || !selected || (itemIds && order.order.kind !== "item_list")) {
      throw conflict("La liste des postes a changé. Rouvrez la sélection.");
    }
    if (order.order.kind === "item_list" && itemIds) {
      order.items = selected;
      order.order = { ...order.order, list: { ...order.order.list, asked_item_ids: itemIds } };
    }
    for (const source of snapshot.preparation.sources) {
      const pages = input.choices.pages[source.document_id];
      const count = source.sealed_page_count ?? source.page_count ?? countedPages.get(source.document_id);
      if (pages && (!count || pages.some((page) => page > count))) throw conflict("Une page choisie est absente du plan.");
    }
  }
  const { manifest: grouped, held } = await relaunchManifest(service, context, input.planSetId, snapshot, config, intent,
    planSetCopiesSetAside(confirmed.preparation.sources, input.planSetId), order.order);
  const reading = new Set(grouped.plans.map((plan) => logicalPlanKey({ id: plan.plan_file_id, intake_document_id: plan.intake_document_id })));
  const omitted = new Map(grouped.coverage.plans_omitted.map((plan) => [plan.id, plan]));
  for (const plan of await readPlansAnalysedBefore(service, context.tenantId, input.projectId)) {
    if (scope.includes(plan.id) || reading.has(logicalPlanKey(plan)) || !held(plan) || omitted.has(plan.id)) continue;
    omitted.set(plan.id, { ...plan, reason: "not_requested" });
  }
  // Keep recognised plans outside a named selection visible. A relaunch's preparation marks the active
  // plans the member left unticked; earlier successful readings keep their own coverage above.
  if (named && (!input.predecessorJobId || input.planFileIds?.length)) {
    for (const source of confirmed.preparation.sources) {
      if (source.kind === "plan" && source.plan_set_id === input.planSetId && !scope.includes(source.document_id)
        && (!input.predecessorJobId || source.selected_in_plan_set === true)
        && !omitted.has(source.document_id)) {
        omitted.set(source.document_id, { id: source.document_id, name: source.document_name, reason: "not_selected" });
      }
    }
  }
  const { manifest: split, refusal: tooLarge } = await sealItemListReading(splitTakeoffLaunchManifest({ ...grouped,
    coverage: { ...grouped.coverage, plans_omitted: [...omitted.values()] } }, snapshot.preparation.sources, countedPages), async () => config, order.items);
  if (tooLarge) throw itemListReadingTooLarge(tooLarge);
  const units = await planUnitJobs(service, { tenantId: context.tenantId, planSetId: input.planSetId, jobKey,
    hostId: owner.execution_host_id, manifest: split });
  const admission = { ...command, p_host: owner.execution_host_id, p_selection: snapshot.execution_selection as unknown as Json,
    p_manifest: { ...units.manifest, ...(input.choices && { plan_reading_choices: input.choices }) } as unknown as Json, p_snapshot: snapshot as unknown as Json, p_module_default: takeoffModuleDefault() };
  const checkCopies = () => checkCurrentCommandCopies(service, input, scope, confirmed);
  // A new named relaunch can only spend on the exact copies the member selected.
  // Replay was resolved first and an older unnamed command can still resolve its replacement copies.
  if (input.predecessorJobId && input.planFileIds?.length) await checkCopies();
  if (!input.choices && input.predecessorJobId && order.order.kind === "item_list") {
    await planReadingReceipt(service, context, input.projectId, input.intentKey);
  }
  await sealTakeoffPayment({ ...context, projectId: input.projectId }, payment, service);
  // A first analysis that names no plan keeps M4's identity (every plan of the preparation), its units as its jobs; a
  // command naming plans, its own.
  const { data, error } = input.choices
    ? await customPlanCommand(service, input, { ...admission, p_jobs: units.jobs }) : named
    ? await service.rpc("launch_manual_takeoff_plan_request", { ...admission, p_plan_file_ids: named, p_jobs: units.jobs as unknown as Json })
    : await service.rpc("launch_manual_takeoff_request", { ...admission, p_job: units.jobs as unknown as Json });
  if (error?.message === "TAKEOFF_LAUNCH_PLAN_COPY_STALE") await checkCopies();
  if (error) launchError(error, "Impossible de relancer le métré.");
  const row = (data as Array<{ outcome: string; request_id: string; job_id: string | null }> | null)?.[0];
  if (!row) throw new TakeoffError({ status: 500, code: TakeoffErrorCode.INTERNAL_ERROR, retryable: false, message: "Impossible de relancer le métré." });
  if (row.outcome === "admitted" && row.job_id) {
    await dispatchLaunchRequestJobs({ jobIds: units.jobs.map((job) => job.id), host: input.host ?? null, protocol: input.protocol });
  }
  return { outcome: row.outcome as TakeoffRelaunchResult["outcome"], requestId: row.request_id, jobId: row.job_id };
}

/** Recover a lost response by its original key. This read has no admission payload and cannot dispatch a job. */
export async function readPlanReadingReceipt(context: Context, projectId: string, intentKey: string) {
  await assertPreparationProjectAccess(context, projectId, true);
  return planReadingReceipt(createServiceRoleClient(), context, projectId, intentKey);
}

/** The receipt binds the member's choices as well as the plan copies, list revision and payment they saw. */
function customPlanCommand(service: Service, input: RelaunchInput, payload?: Record<string, unknown>) {
  return service.rpc("custom_takeoff_plan_command", {
    p_tenant_id: input.context.tenantId, p_project_id: input.projectId, p_actor: input.context.userId,
    p_intent_key: input.intentKey,
    p_command: { planSetId: input.planSetId, preparationRevision: input.preparationRevision,
      predecessorJobId: input.predecessorJobId, planFileIds: [...new Set(input.planFileIds)].sort(),
      expectedPlanRequests: input.expectedPlanRequests, choices: input.choices, payment: input.paymentChoice } as Json,
    ...(payload && { p_payload: payload as Json }),
  });
}
