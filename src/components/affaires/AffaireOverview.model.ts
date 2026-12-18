import { dossierLabels, savedCategory } from "@/lib/affaires/document-triage";
import {
  AFFAIRE_INTAKE_PROCESSING_LABEL,
  type AffaireIntakeBriefDraft,
} from "@/lib/affaires/intake";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import type { AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { affaireSectionHref } from "@/lib/affaires/sections";
import { takeoffDpgfExceptionsHref } from "@/lib/takeoff/review-href";
import { affaireItemsToDecideHref } from "@/lib/takeoff/review-link";
import {
  describeAffaireTakeoffPlanProgress,
  describeAffaireTakeoffRequest,
  type AffaireTakeoffZoneData,
} from "@/lib/takeoff/affaire-takeoff-zone";
import { isTakeoffVisibleJobInFlight, type TakeoffVisibleJobStatus } from "@/lib/takeoff/visible-status";
import { plural } from "@/lib/text/plural";
import type { EstimateStatus } from "@/lib/estimates/status";
import type { StepProgress, StepState } from "@/components/ui/steps";

import type { buildAffaireJourney } from "./AffaireJourneyPanel.model";

/**
 * « Du plan au prix »: the seven steps of the board, read from what the hub already holds (the dossier, its brief, the
 * plans and the takeoff's zone, the current version). Presentation only: no step decides anything, and a step whose
 * datum does not exist says so instead of a figure.
 */

export type OverviewStepId = "pieces" | "brief" | "preparation" | "lecture" | "revue" | "chiffrage" | "remise";

/**
 * What is left to do in a step, with its count: listed under its row, each leading where it is done. Its words are the
 * view's (AffaireOverview.tsx), so that the interface translates them.
 */
export type OverviewTask = { id: "ecarts" | "postes" | "questions"; count: number; href: string | null };

/**
 * A fact of a step's row said with figures: its words are the view's (AffaireOverview.tsx), so that the interface
 * translates them; the model gives only which fact and its figures.
 */
export type OverviewPhrase =
  | { key: "plans-to-validate"; count: number }
  | { key: "proposed-to-validate" }
  | { key: "retained"; count: number; listed: number }
  | { key: "without-gap" }
  | { key: "reading-waits" }
  | { key: "reading-held" }
  | { key: "reading-stopped" }
  | { key: "stopped-on"; date: string };

export type OverviewStep = {
  id: OverviewStepId;
  title: string;
  /**
   * Where the step stands, in facts. What is left to do (`tasks`) is listed under the row, never in it, whether the step
   * is the current one or the work went past it; the current step's content adds its action.
   */
  detail: string | readonly OverviewPhrase[] | null;
  tasks?: OverviewTask[];
  /** The figure or the date at the row's end; null when the affaire has none yet. */
  value: string | null;
  state: StepState;
  /** Where the step is handled; null while that place does not exist yet. */
  href: string | null;
  progress?: StepProgress;
};

export type OverviewVersion = {
  id: string;
  status: EstimateStatus;
  versionNumber: number;
  totalHtCents: number;
};

export type OverviewInput = {
  projectId: string;
  journey: ReturnType<typeof buildAffaireJourney>;
  /** Null when the dossier could not be read. */
  documents: AffaireIntakeWorkspace["documents"] | null;
  briefDraft: AffaireIntakeBriefDraft | null;
  takeoffEnabled: boolean;
  plansSummary: AffaireHubPlansSummaryData | null;
  takeoffZone: AffaireTakeoffZoneData | null;
  currentVersion: OverviewVersion | null;
  lineCount: number;
  /** The remise date the dossier states, when it states one. */
  plansError?: string;
  deadline: string | null;
  /** The member may prepare and launch a takeoff here (the takeoff zone's rule, never in a director's review). */
  canPrepareTakeoff: boolean;
  /** The member may create an estimate (admins and estimators): without a version, the chiffrage step creates one. */
  canCreateEstimate: boolean;
};

const SHORT_DATE = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });
const LONG_DATE = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Paris" });

/** « 3 déc. »: a step's date, in the company's time zone so the server and the browser write the same. */
export const shortDate = (value: string) => SHORT_DATE.format(new Date(value));
/** « 18 déc. 2026 » */
export const longDate = (value: string) => LONG_DATE.format(new Date(value));

export const VERSION_STATUS_WORDS: Record<EstimateStatus, string> = {
  draft: "brouillon", sending: "envoi en cours", sent: "envoyé", accepted: "accepté", archived: "archivé",
};

export function estimateHref(projectId: string, version: Pick<OverviewVersion, "id" | "status"> | null) {
  return version ? `/dashboard/estimates/${version.id}${version.status === "draft" ? "/edit" : ""}` : `/dashboard/estimates/new?projectId=${projectId}`;
}

/**
 * The head's estimate action: « Ouvrir le chiffrage » for whoever reads the current version; without one, « Créer le
 * chiffrage » for a member who may create an estimate (admins and estimators), nothing for the others.
 */
export function overviewEstimateAction(projectId: string, version: Pick<OverviewVersion, "id" | "status"> | null, canCreateEstimate: boolean) {
  if (version) return { label: "Ouvrir le chiffrage", href: estimateHref(projectId, version) };
  return canCreateEstimate ? { label: "Créer le chiffrage", href: estimateHref(projectId, null) } : null;
}

/** The pieces the affaire holds, those on their way out of it set aside. */
export const keptDocuments = (documents: AffaireIntakeWorkspace["documents"] | null) =>
  (documents ?? []).filter((document) => !document.isBeingDeleted);

/** « 3 plans, 1 CCTP, 1 DPGF »: the dossier by kind, the most numerous first. */
function describeKinds(documents: AffaireIntakeWorkspace["documents"]) {
  const counts = new Map<string, number>();
  for (const document of documents) {
    const label = dossierLabels[savedCategory(document)];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].sort((left, right) => right[1] - left[1])
    .map(([label, count]) => `${count} ${label === "Plans" ? (count > 1 ? "plans" : "plan") : label}`).join(", ");
}

/**
 * The remise date the dossier's pieces state (the deadline their reading found): the main piece's when they differ,
 * none when nothing says which.
 */
export function dossierDeadline(documents: AffaireIntakeWorkspace["documents"] | null): string | null {
  const dated = keptDocuments(documents).filter((document) => document.extractedMetadata.deadlineAt);
  const days = new Set(dated.map((document) => document.extractedMetadata.deadlineAt!.slice(0, 10)));
  if (days.size === 1) return dated[0].extractedMetadata.deadlineAt;
  const primary = dated.filter((document) => document.documentPriority === "primary");
  return primary.length === 1 ? primary[0].extractedMetadata.deadlineAt : null;
}

/**
 * Where the plan reading stands, from the takeoff zone (the server's projection for this member, read live) and, when
 * the page has no zone, from the plans' summary:
 * - waiting: a request that has not started and will start alone (its plans being checked, its dossier, its Mac);
 * - held: a request that has not started and needs a gesture (a mandate, a key, the operator);
 * - running: an admitted request, or an analysis in flight, whatever an older analysis says; an analysis running outside
 *   the request (launched before the activation, or newer than it) comes first, as the takeoff zone puts it first;
 * - stopped: the latest reading failed or was cancelled;
 * - done: a request closed with its plans read (all or part), or, without a live request, a finished analysis;
 * - none: nothing was asked yet.
 * A request another replaced counts for nothing: what came before it speaks.
 */
export type OverviewReading = {
  phase: "none" | "waiting" | "held" | "running" | "stopped" | "done";
  /** The result's status once read (review_required or completed), for the review. */
  result: TakeoffVisibleJobStatus | null;
  /** The analyses whose result a finished reading speaks of; none otherwise. */
  jobs: readonly string[];
  /** What the reading says now, in a sentence; null when the step's own words say it. */
  message: string | null;
  /** The plans a finished reading read, when it read them one by one (more than one); absent otherwise. */
  plansRead?: number;
  startedAt: string | null;
  finishedAt: string | null;
};

/** The reading began: it runs, stopped or ended. A request that waits has not. */
export const readingStarted = (reading: OverviewReading) =>
  reading.phase === "running" || reading.phase === "stopped" || reading.phase === "done";

export function overviewReading(input: Pick<OverviewInput, "takeoffZone" | "plansSummary">): OverviewReading {
  const zone = input.takeoffZone;
  const request = zone?.request && zone.request.state !== "superseded" ? zone.request : null;
  const none: OverviewReading = { phase: "none", result: null, jobs: [], message: null, startedAt: null, finishedAt: null };
  // An analysis that runs outside the stored request speaks before it: a request closed earlier never ends the reading
  // nor points to its older result while another analysis of the affaire still reads the plans.
  const latestInFlight = zone?.latestJob && isTakeoffVisibleJobInFlight(zone.latestJob.status) ? zone.latestJob : null;
  if (zone?.unrequestedRunning || (latestInFlight && !request?.jobs.some((job) => job.id === latestInFlight.id))) {
    return { ...none, phase: "running", startedAt: latestInFlight?.createdAt ?? null };
  }
  if (request) {
    const said = describeAffaireTakeoffRequest(request);
    // The stored reason describes the last attempt. Only the takeoff screen reads the viewer’s current sources.
    const message = request.state === "blocked" && request.reason === "CHATGPT_NOT_CONNECTED"
      ? "Métré en attente — vérifiez la source IA."
      : said.message ?? said.status;
    const base = { result: null, jobs: [], message, startedAt: request.createdAt, finishedAt: null };
    if (request.state === "admitted" || request.jobs.some((job) => isTakeoffVisibleJobInFlight(job.status))) {
      return { ...base, message: said.message, phase: "running" };
    }
    if (request.state === "evaluating" || request.state === "not_eligible" || request.state === "blocked") {
      return { ...base, phase: said.tone === "warning" || said.tone === "danger" ? "held" : "waiting" };
    }
    if (request.outcome === "success" || request.outcome === "partial") {
      return { phase: "done", result: request.jobs.some((job) => job.status === "review_required") ? "review_required" : "completed",
        jobs: request.jobs.map((job) => job.id), message: request.outcome === "partial" ? said.message : null, startedAt: request.createdAt, finishedAt: request.closedAt,
        ...((request.units.expected ?? 0) > 1 && request.units.succeeded > 0 ? { plansRead: request.units.succeeded } : {}) };
    }
    return { ...base, phase: "stopped", finishedAt: request.closedAt };
  }
  if (zone) {
    const job = zone.latestJob;
    if (job && isTakeoffVisibleJobInFlight(job.status)) return { ...none, phase: "running", startedAt: job.createdAt };
    if (job?.status === "action_required") {
      return { ...none, phase: "stopped", message: job.failure, startedAt: job.createdAt, finishedAt: job.finishedAt };
    }
    const read = job?.status === "completed" || job?.status === "review_required" ? job : zone.latestReview;
    return read ? { phase: "done", result: read.status, jobs: [read.id], message: null, startedAt: read.createdAt, finishedAt: read.finishedAt } : none;
  }
  const job = input.plansSummary?.latestJob ?? null;
  if (!job) return none;
  const startedAt = job.createdAt ?? null;
  if (isTakeoffVisibleJobInFlight(job.status)) return { ...none, phase: "running", startedAt };
  if (job.status === "action_required") return { ...none, phase: "stopped", message: input.plansSummary?.failureReasonLabel ?? null, startedAt };
  return { ...none, phase: "done", result: job.status, jobs: [job.jobId], startedAt };
}

/**
 * The plans' summary of a finished reading: the one whose latest analysis is among those the reading ended with, read
 * once that analysis ended, null otherwise. Only it says whether the result has gaps (the takeoff zone reads its analyses
 * without their gaps): a summary read before an analysis that ended since, or while it still ran, speaks of an older
 * result.
 */
export function readingSummary(reading: OverviewReading, plansSummary: AffaireHubPlansSummaryData | null) {
  const latest = plansSummary?.latestJob;
  return reading.phase === "done" && latest && reading.jobs.includes(latest.jobId) && !isTakeoffVisibleJobInFlight(latest.status)
    ? plansSummary : null;
}

function readingProgress(zone: AffaireTakeoffZoneData | null): StepProgress | undefined {
  const units = zone?.request?.state === "admitted" ? zone.request.units : null;
  if (!units?.expected) return undefined;
  const read = Math.min(units.expected, units.succeeded + units.failed + units.canceled);
  return { value: read / units.expected, label: "Lecture des plans", valueText: describeAffaireTakeoffPlanProgress(units) ?? undefined };
}

/**
 * The review's facts, never the reading's (« Lecture terminée » is the reading's step): what was retained of the list,
 * and what is left to do with its count (the gaps with the DPGF, the items whose reading waits for a decision, the
 * register's open questions), each leading where it is done. While the summary of the finished reading is not read, its
 * counts speak of an older result: the step says what is known (the plans read), the register's questions aside.
 */
function reviewFacts(input: { projectId: string; reading: OverviewReading; reviewed: AffaireHubPlansSummaryData | null;
  plansSummary: AffaireHubPlansSummaryData | null }): { detail: readonly OverviewPhrase[]; retained: OverviewPhrase | null; tasks: OverviewTask[] } {
  const { projectId, reviewed } = input;
  const decisions = reviewed?.itemDecisions ?? null;
  const retained: OverviewPhrase | null = decisions && decisions.retained > 0
    ? { key: "retained", count: decisions.retained, listed: decisions.listed } : null;
  const exceptions = reviewed?.exceptionCount ?? 0;
  const questions = input.plansSummary?.openQuestionsCount ?? 0;
  const tasks: OverviewTask[] = [
    ...(exceptions > 0 && reviewed?.latestJob ? [{ id: "ecarts" as const, count: exceptions,
      href: takeoffDpgfExceptionsHref({ projectId, jobId: reviewed.latestJob.jobId, versionId: reviewed.latestJob.reviewVersionId }) }] : []),
    ...(decisions && decisions.pending > 0
      ? [{ id: "postes" as const, count: decisions.pending, href: affaireItemsToDecideHref(projectId) }] : []),
    ...(questions > 0 ? [{ id: "questions" as const, count: questions, href: affaireSectionHref(projectId, "register") }] : []),
  ];
  const plansRead = input.reading.plansRead;
  const lead: OverviewPhrase | null = reviewed ? null : plansRead ? { key: "plans-to-validate", count: plansRead } : null;
  // The tasks are listed under the row: the row says only where the review stands.
  const facts = [lead, retained].flatMap((fact) => fact ? [fact] : []);
  return { detail: facts.length ? facts : [{ key: "proposed-to-validate" }], retained, tasks };
}

const STEP_ORDER: readonly OverviewStepId[] = ["pieces", "brief", "preparation", "lecture", "revue", "chiffrage", "remise"];

/**
 * The seven steps. Each is done, the current one (or the current one stopped: `blocked`), still ahead, or `skipped`
 * when the work passed it by and will not take it (the takeoff not used, an affaire priced without a dossier): its
 * words say why. Done wins over current: a step whose work is done reads done even where the affaire's stage stands.
 */
export function buildOverviewSteps(input: OverviewInput): OverviewStep[] {
  const { journey, currentVersion, projectId, takeoffZone } = input;
  const documents = keptDocuments(input.documents);
  const brief = input.briefDraft;
  const planFileCount = input.plansSummary?.planFileCount ?? 0;
  const received = documents.filter(doc => doc.detectedCategory === "plans").length;
  const plans = input.plansError ? "Disponibilité du métré inconnue"
    : received ? `${plural(received, "plan reçu", "plans reçus")} · ${plural(planFileCount, "fichier de métré", "fichiers de métré")}`
      : planFileCount ? plural(planFileCount, "fichier de métré", "fichiers de métré")
        : input.documents ? "Aucun plan au dossier" : "Dossier indisponible";
  const reading = overviewReading(input);
  // Until the summary of the finished reading is read, its review is to do: never « sans écart » on an older result's figures.
  // Nor is it done while items of the list wait for a decision, when the summary counts them; those alone never hold
  // the work back once it went on to the estimate (below).
  const reviewed = readingSummary(reading, input.plansSummary);
  const exceptionCount = reviewed?.exceptionCount ?? null;
  const reviewBlocking = reading.phase === "done" && (!reviewed || reading.result === "review_required"
    || reviewed.latestJob?.status === "review_required" || (exceptionCount ?? 0) > 0);
  const itemsWaiting = reading.phase === "done" && (reviewed?.itemDecisions?.pending ?? 0) > 0;
  const reviewPending = reviewBlocking || itemsWaiting;
  const reviewDone = reading.phase === "done" && !reviewPending;
  const started = readingStarted(reading);
  const preparing = reading.phase === "waiting" || reading.phase === "held";
  const piecesDone = documents.length > 0 && journey.reviewCount === 0 && journey.processingCount === 0 &&
    !documents.some((document) => document.classificationStatus === "awaiting_launch");
  const remiseDone = journey.accepted || (journey.issued && currentVersion?.status !== "sending");

  // The reading's own step while it is not over: it runs or stopped, its quantities await their review, or it waits.
  // Items waiting for a decision keep the review current only while nothing later started (no line in the version,
  // the remise not reached): the review then stays not done, its row saying what waits.
  const readingStep: OverviewStepId | null = reading.phase === "running" || reading.phase === "stopped" ? "lecture"
    : reviewBlocking || (itemsWaiting && journey.current === "etude" && input.lineCount === 0) ? "revue"
      : preparing ? "preparation" : null;
  const current: OverviewStepId | null = journey.current === "cadrage" ? (piecesDone ? "brief" : "pieces")
    : journey.current === "etude"
      ? readingStep === "lecture" || readingStep === "revue" ? readingStep
        // A request that waits keeps the preparation current, unless the work went on to the estimate meanwhile.
        : input.takeoffEnabled && input.lineCount === 0 && (preparing || (planFileCount > 0 && reading.phase === "none")) ? "preparation"
          : "chiffrage"
      // The journey read the plans' summary the page was served with; the zone, read live, may have moved since. A
      // version not issued yet goes to the client only once no reading waits, runs, stopped or asks its review.
      : journey.current === "remise" ? (!journey.issued && input.takeoffEnabled && readingStep) || "remise" : null;
  const currentRank = current === null ? STEP_ORDER.length : STEP_ORDER.indexOf(current);
  const passed = (id: OverviewStepId) => STEP_ORDER.indexOf(id) < currentRank;
  // Stages the work passed by: no dossier on an affaire priced without one; no reading where the takeoff is off, or
  // once the work went on to the estimate without one.
  const noDossier = input.documents !== null && documents.length === 0;
  const takeoffSkipped = !input.takeoffEnabled || (reading.phase === "none" && passed("revue"));
  const skippedWhy: Partial<Record<OverviewStepId, string>> = {
    ...(noDossier && passed("brief") ? { pieces: "Chiffrée sans dossier", brief: "Chiffrée sans dossier" } : {}),
    ...(takeoffSkipped ? {
      preparation: !input.takeoffEnabled ? "Métré non utilisé pour cette affaire" : received || planFileCount ? "Chiffrée sans métré" : plans,
      lecture: input.takeoffEnabled ? "Aucune lecture des plans" : "Métré non utilisé pour cette affaire",
      revue: input.takeoffEnabled ? "Aucune quantité proposée" : "Métré non utilisé pour cette affaire",
    } : {}),
  };
  const stateOf = (id: OverviewStepId, done: boolean): StepState => done ? "done"
    : skippedWhy[id] ? "skipped"
      : id === current ? (reading.phase === "stopped" && id === "lecture") || (reading.phase === "held" && id === "preparation") ? "blocked" : "current"
        : "upcoming";
  // A step passed by says why, and leads nowhere.
  const step = (value: OverviewStep): OverviewStep =>
    value.state === "skipped" ? { ...value, detail: skippedWhy[value.id]!, value: null, href: null, progress: undefined } : value;

  const progress = reading.phase === "running" ? readingProgress(takeoffZone) : undefined;
  const review = reviewFacts({ projectId, reading, reviewed, plansSummary: input.plansSummary });
  const reviewHref = takeoffZone?.latestReview?.reviewHref ?? null;
  const coverage = reviewed?.coveragePercent ?? null;
  // Without a version the step creates one: only for a member who may create an estimate.
  const estimateStepHref = currentVersion || input.canCreateEstimate ? estimateHref(projectId, currentVersion) : null;

  return [
    step({
      id: "pieces", title: "Pièces reçues", state: stateOf("pieces", piecesDone),
      detail: input.documents === null ? "Dossier indisponible"
        : documents.length === 0 ? "Aucune pièce dans le dossier de travail"
          : journey.processingCount ? AFFAIRE_INTAKE_PROCESSING_LABEL
            : journey.reviewCount ? `${plural(journey.reviewCount, "pièce", "pièces")} à vérifier` : describeKinds(documents),
      value: documents.length ? plural(documents.length, "pièce", "pièces") : null,
      href: affaireSectionHref(projectId, "dossier"),
    }),
    step({
      id: "brief", title: journey.briefOutdated ? "Brief à actualiser" : journey.briefConfirmed ? "Brief confirmé" : "Brief à confirmer", state: stateOf("brief", journey.briefConfirmed),
      detail: brief ? brief.lots.join(", ") || brief.scope[0] || brief.projectObject : "Préparé à partir des pièces reçues",
      value: journey.briefConfirmed && brief?.confirmedAt ? shortDate(brief.confirmedAt) : null,
      href: brief ? "#brief" : null,
    }),
    step({
      id: "preparation", title: "Préparation du métré", state: stateOf("preparation", started),
      // Its state only: the reason, and what to do, is what the open step says (the takeoff zone's badge and message).
      detail: reading.phase === "waiting" ? [{ key: "reading-waits" }] : reading.phase === "held" ? [{ key: "reading-held" }]
        : plans,
      value: started && reading.startedAt ? shortDate(reading.startedAt) : null,
      // The preparation's options are the operator's: a member who cannot launch a takeoff reads the step only.
      href: input.takeoffEnabled && input.canPrepareTakeoff ? affaireTakeoffZoneHref(projectId, { openOptions: true }) : null,
    }),
    step({
      id: "lecture", title: "Lecture des plans", state: stateOf("lecture", reading.phase === "done"),
      // Stopped: when, as a finished reading says it; why, and what to do, is what the open step says.
      detail: reading.phase === "stopped" ? [reading.finishedAt ? { key: "stopped-on", date: shortDate(reading.finishedAt) } : { key: "reading-stopped" }]
        : reading.phase === "running" ? reading.message ?? "Lecture en cours"
          : reading.phase === "done" ? reading.message ?? (reading.finishedAt ? `Terminée le ${shortDate(reading.finishedAt)}` : "Lecture terminée")
            : "À lancer après la préparation",
      // The progress bar already prints the percentage when it has no plan count.
      value: progress?.valueText ? `${Math.round(progress.value * 100)} %` : null,
      href: input.takeoffEnabled && started ? affaireSectionHref(projectId, "takeoff") : null,
      progress,
    }),
    step({
      id: "revue", title: "Revue des quantités", state: stateOf("revue", reviewDone),
      detail: reviewPending ? review.detail
        : reviewDone ? review.retained ? [{ key: "without-gap" } as const, review.retained] : "Quantités proposées sans écart" : "Après la lecture des plans",
      ...(reviewPending && review.tasks.length ? { tasks: review.tasks } : {}),
      value: coverage !== null && (reviewPending || reviewDone) ? `${coverage} % prouvés` : null,
      href: reviewHref,
    }),
    step({
      id: "chiffrage", title: currentVersion ? `Chiffrage V${currentVersion.versionNumber}` : "Chiffrage",
      state: stateOf("chiffrage", (journey.canShowOutput && !journey.needsPricing) || journey.issued),
      // The total card carries the amount and status, including a missing or empty estimate.
      detail: currentVersion && input.lineCount > 0 ? plural(input.lineCount, "ligne", "lignes") : null,
      value: null, href: estimateStepHref,
    }),
    step({
      id: "remise", title: "Remise", state: stateOf("remise", remiseDone),
      detail: journey.accepted ? "Accepté par le client" : currentVersion?.status === "sent" ? "Envoyé, réponse du client attendue"
        : currentVersion?.status === "sending" ? "Envoi à reprendre" : currentVersion?.status === "archived" ? "Version archivée"
          : "Offre à envoyer au client",
      value: input.deadline ? shortDate(input.deadline) : null,
      href: affaireSectionHref(projectId, "submission"),
    }),
  ];
}

/**
 * The card's fact: the current step's own number in the list (« Étape 4 sur 7 », as its circle says), or, once no step
 * is current, the steps done among those that apply, the ones passed by named apart (« 4 étapes sur 4 faites, 3 sans
 * objet »).
 */
export function overviewStepsFact(steps: readonly Pick<OverviewStep, "state">[]) {
  const currentIndex = steps.findIndex((step) => step.state === "current" || step.state === "blocked");
  if (currentIndex >= 0) return `Étape ${currentIndex + 1} sur ${steps.length}`;
  const done = steps.filter((step) => step.state === "done").length;
  const skipped = steps.filter((step) => step.state === "skipped").length;
  const applying = steps.length - skipped;
  return `${plural(done, "étape", "étapes")} sur ${applying} ${done > 1 ? "faites" : "faite"}${skipped ? `, ${skipped} sans objet` : ""}`;
}

/** The affaire's status as its head's tag says it, from its stage and its current version. */
export function overviewStatus(journey: ReturnType<typeof buildAffaireJourney>, version: Pick<OverviewVersion, "status"> | null):
  { label: string; variant: "neutral" | "info" | "success" | "warning" } {
  if (journey.accepted || journey.current === "achats") return { label: "Accepté", variant: "success" };
  if (version?.status === "sent") return { label: "Remis au client", variant: "info" };
  if (version?.status === "sending") return { label: "Envoi en cours", variant: "warning" };
  if (version?.status === "archived") return { label: "Archivé", variant: "neutral" };
  if (journey.needsPricing) return { label: "Prix à vérifier", variant: "warning" };
  if (journey.current === "cadrage") return { label: "En cadrage", variant: "neutral" };
  if (journey.current === "remise") return { label: journey.readyForClient ? "À remettre" : "Remise à préparer", variant: "info" };
  return { label: "En chiffrage", variant: "info" };
}
