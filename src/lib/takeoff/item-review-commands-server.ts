import "server-only";
import { selectInChunks } from "@/lib/supabase/in-chunks";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { headers } from "next/headers";

import { readMeasureCatalogue } from "./item-measure-catalogue-server";
import { readTakeoffLaunchRequestUnits } from "./launch-request-units-server";
import type { ItemMeasureScope } from "./item-table-contracts";
import { readLocalChatGptSubscription, type LocalChatGptSubscriptionIssue } from "@/lib/ai/chatgpt-takeoff";
import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { conflict, forbidden, mapSupabaseError, unprocessableEntity } from "@/lib/http/api-response";
import { recomputeTakeoffRulesQuietly } from "@/lib/takeoff/rules/recompute-server";
import { noteLength } from "@/lib/takeoff/rules/verification";
import { asRecord } from "@/lib/value-guards";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TAKEOFF_NANO_USD_PER_CENT, type TakeoffPaymentChoice } from "./payment-choice";
import { resolveTakeoffPayment, sealTakeoffPayment } from "./payment-server";
import type { Database } from "@/types/database";
import { quantityEntryError } from "./quantity-entry";
import { bimSurveyDocumentId } from "./bim-survey";
import { ITEM_INELIGIBILITIES, planItemReviewCommand, type ItemIneligibility, type ItemTableScope } from "./item-table";
import {
  ITEM_SET_ASIDE_NOTE,
  type ItemRemeasureCommand,
  type ItemRemeasurePreview,
  type ItemRemeasureResult,
  type ItemRemeasureSeen,
  type ItemReviewCommand,
  type ItemReviewResult,
  type ItemTracesSeen,
} from "./item-table-contracts";
import { itemReviewerRight, loadItemLines } from "./item-table-server";
import { describePosteReadingBounds } from "./poste-reading-bounds-text";
import {
  launchTakeoffItemRemeasure,
  planTakeoffItemRemeasure,
  replayTakeoffItemRemeasure,
  type TakeoffItemRemeasurePlan,
  type TakeoffItemRemeasureTargets,
} from "./item-remeasure-server";
import { readAffaireTakeoffLaunchState } from "./launch-request-server";
import { handMeasureOf, quantityInUnit } from "./plan-traces/hand-measures";
import { EMPTY_SCALE_READINGS_SHA256 as EMPTY_READINGS_SHA256, readPlanTraces } from "./plan-traces/server";
import { tracePickNet, tracesSeenZones } from "./plan-traces/trace-pick";
import type { TakeoffExecutionSelection } from "./preparation";

/**
 * The one commands module of the table of items (lot 4): the bulk gestures (accept the measured items without anomaly,
 * set the selection aside, reinstate it), the complementary entry and the inclusion of an entered hypothesis, and the
 * preview of a new measure of the selection. A command names its targets (each current answer with its decision's
 * revision, the scope's entry with its revision); the server builds the lines again and sends the items it finds
 * eligible; the database (public.review_takeoff_items, in the member's session) answers the receipt of the same command
 * first, then compares every target again under its lock, re-checks each gesture's rules, and writes the decisions, the
 * entries, their effects on the answers' positive rows and the journal in one transaction. A stale selection writes
 * nothing and names its items. No gesture forces anything, ever.
 *
 * A new measure of a selection (lot 4 PR 4b) is a manual request of one analysis per plan that asks the selected items
 * only: its preview plans it (calls, budget) without writing, its confirmation plans it again, compares, and admits it
 * through public.launch_takeoff_item_remeasure, which compares the selection's readings again under its locks.
 */

type Client = SupabaseClient<Database>;

export const ITEM_REVIEW_STALE = "TAKEOFF_ITEM_REVIEW_STALE";
export const ITEM_REVIEW_TRACES_CHANGED = "TAKEOFF_ITEM_REVIEW_TRACES_CHANGED";
/** An entry naming the tracés of one copy of the plan whose answer is of another (private.takeoff_item_review_traces_seen). */
export const ITEM_REVIEW_TRACES_OTHER_COPY = "TAKEOFF_ITEM_REVIEW_TRACES_OTHER_COPY";
const TRACES_OTHER_COPY = "La réponse visée porte sur une autre copie du plan que les tracés du calcul : rien n’est retenu. "
  + "Relisez le poste sur la copie de cette réponse.";
/** An entry naming the tracés it was computed from whose value is not their net (readTracesSeen). */
export const ITEM_REVIEW_TRACES_QUANTITY = "TAKEOFF_ITEM_REVIEW_TRACES_QUANTITY";
const TRACES_CHANGED = "Les tracés de ce plan ont changé depuis le calcul : rien n’est retenu. Relisez le total avant de recommencer.";

const FORBIDDEN = "Seul un opérateur du métré de l’affaire peut revoir les postes.";

export async function requireReviewer(projectId: string): Promise<AffaireAccess> {
  const access = await requireAffaireAccess(projectId, "read");
  if (!await itemReviewerRight(access)) throw forbidden(FORBIDDEN, undefined, "TAKEOFF_ITEM_REVIEW_FORBIDDEN");
  return access;
}

function invalid(message: string): never {
  throw unprocessableEntity(message, undefined, "VALIDATION_ERROR");
}

/** What the request itself must hold before anything is read: one target per item, a value per item entered. */
function assertCommandShape(command: ItemReviewCommand) {
  const ids = command.targets.map(({ itemId }) => itemId.toLowerCase());
  if (new Set(ids).size !== ids.length) invalid("Un poste figure deux fois dans la sélection.");
  if (command.gesture === "accept_measured" && command.quantity_choice && (command.targets.length !== 1 || command.scope.kind !== "plan")) {
    throw unprocessableEntity("Choisissez la quantité pour un seul poste sur son plan.");
  }
  if (command.gesture === "set_aside") {
    const length = noteLength(command.note ?? "");
    if (command.reason === "other" && (length < ITEM_SET_ASIDE_NOTE.min || length > ITEM_SET_ASIDE_NOTE.max)) {
      invalid(`Le motif « Autre » s’accompagne d’une note (${ITEM_SET_ASIDE_NOTE.min} à ${ITEM_SET_ASIDE_NOTE.max} caractères).`);
    }
    if (length > ITEM_SET_ASIDE_NOTE.max) invalid(`La note tient en ${ITEM_SET_ASIDE_NOTE.max} caractères au plus.`);
  }
  if (command.gesture === "enter_quantity") {
    const valued = command.values.map(({ item_id }) => item_id.toLowerCase());
    if (new Set(valued).size !== valued.length || valued.length !== ids.length || valued.some((id) => !ids.includes(id))) {
      invalid("Chaque poste de la sélection reçoit sa propre valeur, saisie à part.");
    }
    const proposed = command.dpgf_proposal;
    if (proposed && (ids.length !== 1 || command.entry.category !== "dpgf_cctp"
      || command.values[0].quantity !== proposed.quantity || command.values[0].unit !== proposed.unit)) {
      invalid("Confirmez la quantité DPGF d’un seul poste avec sa valeur et son unité.");
    }
    const error = quantityEntryError(command.entry);
    if (error) invalid(error);
    if (bimSurveyDocumentId(command.entry.note?.trim()) && (ids.length !== 1 || command.entry.category !== "documented_calculation")) {
      invalid("Confirmez un seul poste avec son relevé BIM en justificatif.");
    }
    // Every poste of the selection with its net, once: a value no net is compared with is never written as from the tracés.
    const seen = command.traces_seen;
    const netted = seen ? seen.totals.map(({ item_id }) => item_id.toLowerCase()) : [];
    if (seen && (command.scope.kind !== "plan" || new Set(netted).size !== netted.length || netted.length !== ids.length
      || netted.some((id) => !ids.includes(id)) || new Set(seen.pages.map(({ page }) => page)).size !== seen.pages.length)) {
      invalid("Les tracés vus se rapportent au plan de la saisie et donnent le net de chacun de ses postes, chaque page une fois.");
    }
  }
}

/**
 * The tracés an entry was computed from, read again with the member's session: the same pages at the same revisions and
 * the same fingerprint of the vector readings to choose their scales among, and, for each poste named, the same net: its
 * tracés of the measure valued now (the scales the server chooses now) less what the zones named leave out (tracePickNet,
 * the window's own). The database compares the pages and their readings' fingerprints again under the affaire's lock, in
 * the entry's transaction (public.review_takeoff_items), with the fingerprints read here; told the net changed, it refuses
 * the entry there too, after answering the receipt of the same command sent before.
 * The net unchanged, each poste's value must be that net in its unit, rounded as the window rounds it (quantityInUnit,
 * the rule of tracePickRetain): an entry that names the tracés and writes another quantity is refused, nothing written.
 */
async function readTracesSeen(projectId: string, planKey: string, seen: ItemTracesSeen,
  values: ReadonlyArray<{ item_id: string; quantity: number; unit: string }>) {
  const view = await readPlanTraces(projectId, { planLogicalId: planKey, planContentSha256: seen.plan_content_sha256 });
  const byPage = new Map(view.pages.map((page) => [page.page, page]));
  const samePages = byPage.size === seen.pages.length && seen.pages.every(({ page, revision, readings_sha256 }) => {
    const now = byPage.get(page);
    return now?.revision === revision && (readings_sha256 === undefined || readings_sha256 === now.readingsSha256);
  });
  const zonesOf = tracesSeenZones(seen);
  const nets = seen.totals.map(({ item_id, measure, total }) => {
    const net = tracePickNet(view, item_id.toLowerCase(), measure, zonesOf);
    return { item_id: item_id.toLowerCase(), measure, net, same: net !== null && Math.abs(net - total) <= 1e-9 * Math.max(1, total) };
  });
  const same = samePages && nets.every((entry) => entry.same);
  if (same) {
    for (const { item_id, measure, net } of nets) {
      const value = values.find((entry) => entry.item_id.toLowerCase() === item_id);
      const written = value && handMeasureOf(value.unit) === measure ? quantityInUnit(net!, value.unit) : null;
      if (written === null || written !== value!.quantity) {
        throw unprocessableEntity("La quantité saisie n’est pas le net des tracés vus, dans l’unité du poste : rien n’a été écrit.",
          undefined, ITEM_REVIEW_TRACES_QUANTITY);
      }
    }
  }
  return { same,
    pages: seen.pages.map(({ page, revision }) => ({ page, revision,
      readings_sha256: byPage.get(page)?.readingsSha256 ?? EMPTY_READINGS_SHA256 })) };
}

function staleRefusal(stale: Array<{ itemId: string; label: string | null }>): never {
  throw conflict("Des postes de la sélection ont changé depuis son affichage : rien n’a été appliqué. Rafraîchissez la sélection.",
    { stale }, ITEM_REVIEW_STALE);
}

/** The refusals of public.review_takeoff_items, by their own code: a fixed French answer, never the database's text. */
export function reviewFailure(error: { message?: string }): never {
  switch (error.message?.trim()) {
    case "TAKEOFF_ITEM_REVIEW_FORBIDDEN": throw forbidden(FORBIDDEN, undefined, "TAKEOFF_ITEM_REVIEW_FORBIDDEN");
    case "TAKEOFF_ITEM_REVIEW_INVALID": throw unprocessableEntity("Commande de revue invalide.", undefined, "VALIDATION_ERROR");
    case "TAKEOFF_BIM_SURVEY_PROOF_REQUIRED":
      throw unprocessableEntity("Impossible de retrouver le relevé dans le dossier.", undefined, "TAKEOFF_BIM_SURVEY_PROOF_REQUIRED");
    case "TAKEOFF_ITEM_REVIEW_INTENT_CONFLICT":
      throw conflict("Cette décision a déjà été envoyée avec un autre contenu : rechargez la page avant de recommencer.",
        undefined, "TAKEOFF_ITEM_REVIEW_INTENT_CONFLICT");
    default: throw mapSupabaseError(error as Parameters<typeof mapSupabaseError>[0], "Impossible d’enregistrer la décision sur les postes.");
  }
}

const isIneligibility = (value: unknown): value is ItemIneligibility => (ITEM_INELIGIBILITIES as readonly unknown[]).includes(value);

/**
 * A set aside or a reinstatement changed the exclusion of positive rows, which the rules read: their rules (and their
 * peers') wait for the server. The database names those jobs in its answer, kept in the command's receipt; the server
 * computes their rules again now, as a member's save of a row does (item-patch-server.ts), for the version of a job
 * sent, or else the job, and again on a replay of the same command, so that a refresh a stopped server owed is finished
 * without deciding anything twice. Best effort: a failed computation leaves them waiting, as it does there.
 */
async function refreshRulesOfJobs(access: AffaireAccess, jobIds: readonly string[]) {
  if (!jobIds.length) return;
  const { data, error } = await (access.context.supabase as unknown as Client).from("takeoff_jobs")
    .select("id, estimate_version_id, project_id").eq("tenant_id", access.context.tenantId).in("id", [...jobIds]);
  if (error) return;
  const tenantId = access.context.tenantId;
  const versions = [...new Set((data ?? []).flatMap(({ estimate_version_id }) => estimate_version_id ? [estimate_version_id] : []))];
  for (const estimateVersionId of versions.sort()) {
    await recomputeTakeoffRulesQuietly({ tenantId, estimateVersionId, context: "item_review" });
  }
  for (const job of [...(data ?? [])].sort((left, right) => left.id.localeCompare(right.id))) {
    if (job.estimate_version_id === null && job.project_id) {
      await recomputeTakeoffRulesQuietly({ tenantId, jobId: job.id, projectId: job.project_id, context: "item_review" });
    }
  }
}

/** A command's identifiers as the database writes and compares them as text (its targets against what it applies). */
function lowerIdentifiers(command: ItemReviewCommand): ItemReviewCommand {
  const targets = command.targets.map((target) => ({ ...target, itemId: target.itemId.toLowerCase(),
    answers: target.answers.map((answer) => ({ ...answer, answerId: answer.answerId.toLowerCase() })) }));
  return command.gesture === "enter_quantity"
    ? { ...command, targets, values: command.values.map((value) => ({ ...value, item_id: value.item_id.toLowerCase() })) }
    : { ...command, targets };
}

export async function runItemReviewCommand(projectId: string, received: ItemReviewCommand): Promise<ItemReviewResult> {
  assertCommandShape(received);
  const command = lowerIdentifiers(received);
  const access = await requireReviewer(projectId);
  const itemIds = command.targets.map(({ itemId }) => itemId);
  const { lines } = await loadItemLines(access, { scope: command.scope, itemIds });
  const labels = new Map(lines.map((line) => [line.itemId, line.label]));
  const survey = command.gesture === "enter_quantity" && command.scope.kind === "affaire"
    && Boolean(bimSurveyDocumentId(command.entry.note?.trim()));
  const tracesSeen = command.gesture === "enter_quantity" && command.traces_seen && command.scope.kind === "plan"
    ? await readTracesSeen(projectId, command.scope.planKey, command.traces_seen, command.values) : null;
  const plan = planItemReviewCommand(lines, command, survey);
  // A stale selection still goes to the database, the same command already recorded answering what it answered; it goes
  // with every item to apply, never with none, so that the database records no command that applied nothing on a stale
  // selection: it answers the receipt of the same command, refuses the selection as stale (its predicate is the
  // planner's), or applies the whole selection it finds current and eligible under its lock.
  const apply = plan.kind === "planned" ? plan.apply.map(({ itemId }) => itemId) : itemIds;
  const skipped = plan.kind === "planned" ? plan.skipped.map(({ itemId, label, reason }) => ({ item_id: itemId, label, reason })) : [];
  const { data, error } = await (access.context.supabase as unknown as Client).rpc("review_takeoff_items", {
    p_tenant_id: access.context.tenantId, p_project_id: access.project.id,
    p_command: {
      command_version: command.command_version,
      intent_key: command.intent_key,
      gesture: command.gesture,
      scope: command.scope.kind === "plan" ? { kind: "plan", plan_logical_id: command.scope.planKey } : { kind: "affaire" },
      // The vertical part's revision the selection saw, when it saw one: the database compares it under its key (absent: 0).
      targets: command.targets.map((target) => ({ item_id: target.itemId, entry_revision: target.entryRevision,
        ...(target.verticalRevision !== undefined ? { vertical_revision: target.verticalRevision } : {}),
        answers: target.answers.map((answer) => ({ answer_id: answer.answerId, decision_revision: answer.decisionRevision,
          entry_revision: answer.entryRevision, ...(answer.marksRevision !== undefined ? { marks_revision: answer.marksRevision } : {}) })) })),
      apply,
      skipped,
      ...(command.gesture === "accept_measured" && command.quantity_choice ? { quantity_choice: command.quantity_choice } : {}),
      ...(command.gesture === "set_aside" ? { reason: command.reason, ...(command.note?.trim() ? { note: command.note.trim() } : {}) } : {}),
      ...(command.gesture === "enter_quantity" ? { values: command.values, entry: command.entry,
        ...(command.dpgf_proposal ? { dpgf_proposal: command.dpgf_proposal } : {}),
        // The pages and their readings' fingerprints read above: the database compares them under the affaire's lock; the
        // nets were compared above (`changed`).
        ...(command.traces_seen && tracesSeen ? { traces_seen: { plan_content_sha256: command.traces_seen.plan_content_sha256,
          pages: tracesSeen.pages, ...(tracesSeen.same ? {} : { changed: true }) } } : {}) } : {}),
    },
  });
  if (error?.message?.trim() === "TAKEOFF_DPGF_REFERENCE_CHANGED") {
    throw conflict("La référence DPGF a changé ou le poste a reçu une quantité. Relisez le poste avant de confirmer.",
      { stale: itemIds.map((itemId) => ({ itemId, label: labels.get(itemId) ?? null })) }, "TAKEOFF_DPGF_REFERENCE_CHANGED");
  }
  if (error?.message?.trim() === ITEM_REVIEW_TRACES_CHANGED) throw conflict(TRACES_CHANGED, undefined, ITEM_REVIEW_TRACES_CHANGED);
  if (error?.message?.trim() === ITEM_REVIEW_TRACES_OTHER_COPY) {
    throw conflict(TRACES_OTHER_COPY, undefined, ITEM_REVIEW_TRACES_OTHER_COPY);
  }
  if (error) reviewFailure(error);
  const answer = asRecord(data) ?? {};
  if (answer.outcome === "stale") {
    const stale = Array.isArray(answer.stale) ? answer.stale.map(String) : itemIds;
    staleRefusal(stale.map((itemId) => ({ itemId, label: labels.get(itemId) ?? null })));
  }
  const applied = Array.isArray(answer.applied) ? answer.applied.map((entry) => {
    const row = asRecord(entry) ?? {};
    const itemId = String(row.item_id);
    return { itemId, label: labels.get(itemId) ?? "Poste", answers: Number(row.answers) || 0 };
  }) : [];
  const left = Array.isArray(answer.skipped) ? answer.skipped.flatMap((entry) => {
    const row = asRecord(entry) ?? {};
    return isIneligibility(row.reason) ? [{ itemId: String(row.item_id), label: String(row.label ?? "Poste"), reason: row.reason }] : [];
  }) : [];
  await refreshRulesOfJobs(access, Array.isArray(answer.rules_jobs) ? answer.rules_jobs.map(String) : []);
  return { outcome: answer.replayed === true ? "replayed" : "applied", applied, skipped: left };
}

const SUBSCRIPTION_REASONS: Record<LocalChatGptSubscriptionIssue, string> = {
  LOCAL_RUNTIME_REQUIRED: "Le forfait ChatGPT s’utilise dans MergeOne local, sur le Mac connecté.",
  HOST_NOT_AUTHORISED: "Cette adresse ne peut pas utiliser le forfait ChatGPT. Ouvrez MergeOne sur le Mac connecté.",
  CHATGPT_NOT_CONNECTED: "Connectez votre forfait ChatGPT dans Mon profil avant de demander une nouvelle mesure.",
  CHATGPT_ACCESS_REVOKED: "Reconnectez votre forfait ChatGPT dans Mon profil : la connexion a expiré ou le partage a été révoqué.",
  CHATGPT_MODEL_MISSING: "Choisissez un modèle ChatGPT dans Mon profil avant de demander une nouvelle mesure.",
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return "{" + Object.entries(value).filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left < right ? -1 : Number(left > right))
    .map(([key, entry]) => JSON.stringify(key) + ":" + canonical(entry)).join(",") + "}";
}

function measureHostProof(access: AffaireAccess, host: string) {
  return createHash("sha256").update(canonical([access.context.tenantId, access.context.userId, host])).digest("hex");
}

async function payerName(access: AffaireAccess) {
  const { data, error } = await (access.context.supabase as unknown as Client).from("profiles").select("full_name")
    .eq("id", access.context.userId).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire le membre qui confirme.");
  return data?.full_name?.trim() || null;
}

type RemeasureInput = { scope: ItemTableScope; itemIds: string[]; seen: ItemRemeasureSeen; detail?: ItemMeasureScope; fromFinds?: true };
type RemeasurePayment = Awaited<ReturnType<typeof resolveTakeoffPayment>>;

/**
 * What a new measure of the selection asks and who pays: the member who confirms, on their own subscription, with the
 * model and effort of their profile; the plans and items; the paid calls and the budget the admission will take; those a
 * new measure leaves out. The affaire's current confirmed preparation gives its content when it is admitted; the member
 * is not asked to confirm the brief again. Its digest holds what the member confirms: the payer and the setting, the
 * plans, the items, the list's revision and each item's current readings on those plans, the calls and the budget, and
 * the preparation it was planned on (its revision, each plan's sealed copy, identity, bytes and pages).
 */
async function remeasurePreview(input: RemeasureInput, access: AffaireAccess, payment?: RemeasurePayment) {
  const key = (input.detail || input.fromFinds) && input.scope.kind === "plan" ? input.scope.planKey : null;
  if (input.detail && (!key || input.itemIds.length !== 1)) invalid("Choisissez un seul poste sur son plan.");
  if (input.fromFinds) {
    if (!key || input.detail) invalid("Choisissez les postes ajoutés depuis le même plan.");
    const origins = await selectInChunks(input.itemIds, ids => access.context.supabase.from("takeoff_find_decisions")
      .select("item_id").eq("tenant_id", access.context.tenantId).eq("project_id", access.project.id)
      .eq("plan_logical_id",key).in("item_id",ids));
    if (origins.error) throw mapSupabaseError(origins.error,"Impossible de vérifier la source des postes.");
    if (origins.data.length !== new Set(input.itemIds).size) invalid("Ces postes ne proviennent plus du plan choisi.");
  }
  const { lines, plans: affairePlans, list } = await loadItemLines(access, { scope: key ? { kind: "affaire" } : input.scope, itemIds: input.itemIds, withPlans: true });
  const byId = new Map(lines.map((line) => [line.itemId, line]));
  const missing = input.itemIds.filter((id) => !byId.has(id));
  if (missing.length) {
    throw conflict("Des postes de la sélection ne sont plus dans la liste : rafraîchissez la sélection.",
      { stale: missing.map((itemId) => ({ itemId, label: null })) }, ITEM_REVIEW_STALE);
  }
  const selected = [...new Set(input.itemIds)].map((id) => byId.get(id)!);
  // What the member saw is what is measured again: a reading replaced since the line was shown (or the list revised) is
  // named, and nothing is admitted on it, never the reading the server finds now.
  const seenOnLines = seenAnswers(input.seen);
  const listMoved = (input.seen.list_revision_id ?? "").toLowerCase() !== (list?.revisionId ?? "").toLowerCase();
  const previous = key ? selected[0]?.readings.find((r) => r.planKey === key)?.answer : null;
  const changed = selected.filter((line) => listMoved || seenOnLines.get(line.itemId.toLowerCase())?.join()
    !== (key ? line.readings.find(r => r.planKey === key)?.answer?.answerId.toLowerCase() ?? "" : line.targets.answers.map(({ answerId }) => answerId.toLowerCase()).sort().join()));
  if (changed.length) staleRefusal(changed.map(({ itemId, label }) => ({ itemId, label })));
  const eligible = key ? selected : selected.filter(({ eligibility }) => eligibility.remeasure.eligible);
  const planKeys = new Set(key ? [key] : eligible.flatMap(({ remeasurePlans }) => remeasurePlans));
  const names = new Map([...affairePlans.map(({ key, name }) => [key, name] as const),
    ...selected.flatMap(({ readings }) => readings.map(({ planKey, planName }) => [planKey, planName] as const))]);
  const plans = [...planKeys].map((key) => ({ key, name: names.get(key) ?? "Plan" }))
    .sort((left, right) => left.name.localeCompare(right.name, "fr", { numeric: true }));
  const [name, subscription, launch] = await Promise.all([
    payerName(access),
    payment ? { issue: null, selection: payment.selection }
      : readLocalChatGptSubscription({ userId: access.context.userId, tenantId: access.context.tenantId }, (await headers()).get("host")),
    readAffaireTakeoffLaunchState(access.context, access.project.id),
  ]);
  const catalogue = !payment && input.detail && key && !subscription.issue ? await readMeasureCatalogue({ userId: access.context.userId, tenantId: access.context.tenantId }, subscription.selection) : null;
  const shown: ItemRemeasurePreview["subscription"] = subscription.issue
    ? { state: "unavailable", reason: SUBSCRIPTION_REASONS[subscription.issue] }
    : catalogue?.reason !== undefined ? { state: "unavailable", reason: catalogue.reason }
    : { state: "ready", model: payment?.preferences.model ?? subscription.selection.model,
      reasoningEffort: payment ? payment.preferences.reasoningEffort : subscription.selection.reasoningEffort ?? null };
  const items = eligible.map(({ itemId, label }) => ({ itemId, label }));
  const payer = { memberId: access.context.userId, name };
  // What the request would read and reserve, planned as its admission plans it (nothing written).
  const planned = items.length && plans.length
    ? await planTakeoffItemRemeasure(access.context, { projectId: access.project.id, planKeys: plans.map(({ key }) => key),
      itemIds: items.map(({ itemId }) => itemId), ...(input.detail && { detail: input.detail }), selection: null,
      ...(payment?.apiMandate && { apiMandate: payment.apiMandate }) })
    : null;
  if (key && planned && "refusal" in planned && planned.changedCopy) {
    throw conflict(planned.refusal, undefined, "TAKEOFF_ITEM_MEASURE_COPY_CHANGED");
  }
  const reading: ItemRemeasurePreview["reading"] = !planned ? { state: "refused", reason: "Aucun poste de la sélection ne peut être mesuré de nouveau." }
    : "refusal" in planned ? { state: "refused", reason: planned.refusal }
      : { state: "ready", summary: describePosteReadingBounds({ ...planned.plan.bounds, ok: true }), calls: planned.plan.markSchedule?.total_calls ?? planned.plan.bounds.calls,
        budgetTokens: planned.plan.manifest.budget.tokens };
  // Each item's answers as the member saw them (the same as stored now, compared above): what the database compares again
  // under its locks, and what identifies the confirmation.
  const file = planned && "plan" in planned ? planned.plan.manifest.plans[0] : null;
  const previousPages = [...new Set([...(previous?.searchedPages ?? []), ...(previous?.unreadablePages ?? [])])].sort((a,b) => a-b);
  const source = input.detail && planned && "plan" in planned ? planned.plan.snapshot.preparation.sources.find((s) => s.document_id === file?.plan_file_id) : null;
  let effect: "first" | "compare" | "replace" = previous ? "replace" : "first";
  if (file && previous && input.detail?.page) {
    effect = "compare";
    if (previousPages.length === 1 && previousPages[0] === input.detail.page) {
      const { data, error } = await access.context.supabase.from("takeoff_item_answers").select("plan_content_sha256")
        .eq("tenant_id", access.context.tenantId).eq("project_id", access.project.id).eq("id", previous.answerId).maybeSingle();
      if (error) throw mapSupabaseError(error, "Impossible de vérifier la version de la lecture précédente.");
      if (data?.plan_content_sha256 === file.content_sha256) effect = "replace";
    }
  }
  const detail = input.detail && file ? {
    ...(planned && "plan" in planned && planned.plan.markSchedule && { markSchedule: planned.plan.markSchedule }),
    hostProof: subscription.selection ? measureHostProof(access, subscription.selection.hostId) : null,
    revision: source?.revision ?? file.generation, pages: file.pages, pageCount: file.page_count, previousPages, effect,
  } : undefined;
  const targets = remeasureTargets(items.map(({ itemId }) => itemId), input.seen);
  return {
    preview: {
      items,
      plans: key && file ? [{ key, name: file.name }] : plans,
      payer,
      subscription: shown,
      ...(payment && { payment: { source: payment.selection.source,
        ...(payment.apiMandate && { maxCostCents: payment.apiMandate.maxNanoUsd / TAKEOFF_NANO_USD_PER_CENT }) } }),
      ...(detail && { detail }),
      ...(catalogue && "models" in catalogue && { models: catalogue.models }),
      reading,
      running: launch.request?.state === "admitted",
      previewDigest: createHash("sha256").update(canonical({ contract: 3, scope: input.scope, ...(input.detail && { detail: input.detail, pin: subscription.selection }), payer: payer.memberId,
        subscription: shown, ...(payment && { payment: payment.selection }), plans: plans.map(({ key }) => key), items: items.map(({ itemId }) => itemId),
        list: list?.revisionId ?? null, readings: targets,
        reading: reading.state === "ready" ? { calls: reading.calls, budgetTokens: reading.budgetTokens } : reading,
        // The preparation it was planned on: its revision and each plan as sealed (its copy, identity, bytes and pages).
        prepared: planned && "plan" in planned ? { ...(planned.plan.markSchedule && { markSchedule: planned.plan.markSchedule }), revision: planned.plan.preparationRevision,
          plans: planned.plan.manifest.plans.map((plan) => [plan.plan_file_id, plan.logical_id, plan.content_sha256, plan.pages,
            plan.page_count]) } : null })).digest("hex"),
      skipped: key ? [] : selected.filter(({ eligibility }) => !eligibility.remeasure.eligible)
        .map(({ itemId, label, eligibility }) => ({ itemId, label, reason: eligibility.remeasure.reason! })),
    } satisfies ItemRemeasurePreview,
    targets,
    planned: planned && "plan" in planned ? planned.plan : null,
    selection: subscription.issue ? null : subscription.selection,
    labels: new Map(selected.map(({ itemId, label }) => [itemId.toLowerCase(), label])),
  };
}

/** Each item's answers as its line showed them, by item, in their order. */
function seenAnswers(seen: ItemRemeasureSeen) {
  return new Map(seen.targets.map((target) => [target.itemId.toLowerCase(),
    target.answers.map(({ answerId }) => answerId.toLowerCase()).sort()]));
}

/** The targets of a confirmation: each item measured again with its answers as the member saw them. */
function remeasureTargets(itemIds: readonly string[], seen: ItemRemeasureSeen): TakeoffItemRemeasureTargets {
  const shown = seenAnswers(seen);
  return [...new Set(itemIds.map((id) => id.toLowerCase()))].sort()
    .map((itemId) => ({ item_id: itemId, answers: shown.get(itemId) ?? [] }));
}

/** The plan made for the admission is the plan the member confirmed: same revisions, scope, items, calls and budget. */
function samePlan(confirmed: TakeoffItemRemeasurePlan, admitted: TakeoffItemRemeasurePlan) {
  const identity = (plan: TakeoffItemRemeasurePlan) => JSON.stringify([plan.preparationRevision, plan.listRevisionId, plan.planSetId,
    [...plan.planFileIds].sort(), [...plan.planKeys].sort(), plan.askedItemIds, plan.bounds.calls, plan.manifest.budget.tokens,
    plan.manifest.budget.cost_cents, plan.manifest.plans]);
  return identity(confirmed) === identity(admitted);
}

/** The table command seals the payer's profile. The detail command carries its one-time setting in the confirmation. */
function sealedSelection(selection: TakeoffExecutionSelection, setting: ItemRemeasureCommand["setting"]): TakeoffExecutionSelection {
  if (setting?.reasoning_effort && setting.reasoning_effort !== (selection.reasoningEffort ?? null)) {
    invalid("Cette demande utilise le réglage de Mon profil : un autre effort pour elle seule n’est pas encore possible. Rouvrez l’aperçu et confirmez avec le réglage de Mon profil.");
  }
  return selection;
}

/** What a remeasure of the selection would ask, and who would pay: shown before its explicit confirmation. Reads only. */
export async function previewItemRemeasure(projectId: string, input: RemeasureInput & { paymentChoice?: TakeoffPaymentChoice }) {
  const access = await requireReviewer(projectId);
  const payment = input.paymentChoice
    ? await resolveTakeoffPayment({ ...access.context, projectId }, input.paymentChoice, createServiceRoleClient()) : undefined;
  return (await remeasurePreview(input, access, payment)).preview;
}

/**
 * A new manual request of the member who confirms, on their own subscription, for the items and plans the preview showed;
 * it may hold one item. The same confirmation sent again answers the request it admitted. Otherwise the preview is made
 * again and must be the one confirmed (payer, setting, plans, items, readings, calls and budget).
 * The database compares the readings once more under its locks.
 */
export async function runItemRemeasure(projectId: string, command: ItemRemeasureCommand): Promise<ItemRemeasureResult> {
  // The member's right first (requireReviewer: the right to launch on the affaire), a replay included.
  const access = await requireReviewer(projectId);
  if (command.payment_choice && command.setting) invalid("Utilisez les réglages de paiement affichés pour cette nouvelle mesure.");
  const service = createServiceRoleClient();
  const payer = { ...access.context, projectId };
  const payment = command.payment_choice ? await resolveTakeoffPayment(payer, command.payment_choice, service) : undefined;
  let setting = command.setting;
  if (payment) {
    setting = command.detail ? { model: payment.selection.model, reasoning_effort: payment.selection.reasoningEffort } : null;
  }
  if (command.detail && (command.item_ids.length !== 1 || command.plan_keys.length !== 1 || command.scope.kind !== "plan"
      || command.scope.planKey !== command.plan_keys[0] || !setting?.model)) invalid("Confirmez le poste, le plan et le modèle depuis le récapitulatif.");
  if (!command.detail && setting?.model) invalid("Choisissez le modèle depuis le poste ouvert sur le plan.");
  if (!!command.detail?.proposeMarks !== !!command.mark_schedule) invalid("Relisez le nombre d’appels des propositions avant de confirmer.");
  const confirmation = { ...(command.mark_schedule && { count_marks: command.mark_schedule }), ...(command.detail && { page: command.detail.page, shown_sha256: createHash("sha256").update(canonical(command.detail)).digest("hex") }), preview_digest: command.preview_digest, setting };
  // A lost answer sent again: compare only what the member confirmed.
  const subscription = payment ? { issue: null, selection: payment.selection }
    : await readLocalChatGptSubscription({ userId: access.context.userId, tenantId: access.context.tenantId }, (await headers()).get("host"));
  if (command.detail && subscription.selection && command.host_proof !== measureHostProof(access, subscription.selection.hostId)) {
    throw conflict("Le récapitulatif a été ouvert sur un autre Mac. Relisez-le sur le Mac connecté à votre forfait.", undefined, ITEM_REVIEW_STALE);
  }
  if (!subscription.issue && command.seen.list_revision_id) {
    const replayed = await replayTakeoffItemRemeasure(access.context, { projectId: access.project.id, intentKey: command.intent_key,
      planKeys: command.plan_keys, listRevisionId: command.seen.list_revision_id, targets: remeasureTargets(command.item_ids, command.seen),
      selection: command.detail || payment ? subscription.selection : sealedSelection(subscription.selection, setting), confirmation });
    if (replayed) return receipt(replayed);
  }
  const { preview, targets, selection, labels, planned: confirmed } = await remeasurePreview({ scope: command.scope,
    itemIds: command.item_ids, seen: command.seen, detail: command.detail, fromFinds: command.from_finds }, access, payment);
  const shownPlans = preview.plans.map(({ key }) => key);
  if (preview.subscription.state === "unavailable" || !selection) {
    throw unprocessableEntity(preview.subscription.state === "unavailable" ? preview.subscription.reason
      : "Votre forfait ChatGPT n’est pas disponible sur ce Mac.", undefined, "AI_PROVIDER");
  }
  if (preview.previewDigest !== command.preview_digest || shownPlans.join() !== command.plan_keys.join()) {
    throw conflict("Le payeur, le réglage, les plans, les postes ou leurs lectures ont changé depuis l’aperçu : vérifiez-le de nouveau avant de confirmer.",
      undefined, ITEM_REVIEW_STALE);
  }
  if (!preview.items.length) invalid("Aucun poste de la sélection ne peut être mesuré de nouveau.");
  if (preview.reading.state === "refused" || !confirmed) {
    invalid(preview.reading.state === "refused" ? preview.reading.reason : "Aucun poste de la sélection ne peut être mesuré de nouveau.");
  }
  const sealed = command.detail || payment ? selection : sealedSelection(selection, setting);
  if (command.detail && !payment) {
    const model = preview.models?.find((entry) => entry.id === command.setting?.model);
    if (!model || (command.setting?.reasoning_effort && !model.reasoningEfforts.includes(command.setting.reasoning_effort))) {
      invalid("Ce modèle ou ce niveau de raisonnement est indisponible sur votre forfait. Choisissez un réglage proposé.");
    }
  }
  const planned = await planTakeoffItemRemeasure(access.context, { projectId: access.project.id, planKeys: shownPlans,
    itemIds: preview.items.map(({ itemId }) => itemId), selection: sealed, ...(command.detail && { detail: command.detail }),
    ...(payment?.apiMandate && { apiMandate: payment.apiMandate }) });
  const items = preview.items.map(({ itemId, label }) => ({ itemId, label }));
  if ("refusal" in planned) {
    if (planned.stale) staleRefusal(items);
    invalid(planned.refusal);
  }
  // What is admitted is what was confirmed: a plan made since on other revisions, plans, calls or budget is stale.
  if (canonical(command.mark_schedule ?? null) !== canonical(planned.plan.markSchedule ?? null) || !samePlan(confirmed, planned.plan)) staleRefusal(items);
  const answer = await launchTakeoffItemRemeasure(access.context, { projectId: access.project.id, intentKey: command.intent_key,
    plan: planned.plan, selection: sealed, targets, confirmation, host: (await headers()).get("host"),
    // What was confirmed is what is admitted: a key's mandate is recorded only now.
    ...(payment?.apiMandate && { beforeAdmission: () => sealTakeoffPayment(payer, payment, service) }) });
  if (answer.outcome === "stale") {
    staleRefusal(answer.stale.map((itemId) => ({ itemId, label: labels.get(itemId.toLowerCase()) ?? null })));
  }
  return receipt(answer);

  async function receipt(result: ItemRemeasureResult): Promise<ItemRemeasureResult> {
    if (!command.detail || !result.requestId || result.outcome === "already_running") return result;
    const { units } = await readTakeoffLaunchRequestUnits(access.context, projectId, result.requestId);
    const unit = units.find((u) => u.logicalId === command.plan_keys[0]);
    if (!unit) throw conflict("Le reçu de cette demande est momentanément indisponible. Réessayez la même confirmation.");
    return { ...result, receipt: { intentKey: command.intent_key, jobId: unit.jobId, state: unit.state } };
  }
}
