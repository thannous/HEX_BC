import type { AffaireDossierState } from "@/lib/affaires/intake";
import { formatTakeoffCompletionDate, TAKEOFF_COMPLETION_LABELS, type TakeoffAnalysisOutcome } from "@/lib/takeoff/completion-outcome";
import { sayTakeoffReason } from "@/lib/takeoff/launch-reason-copy";
import {
  describeTakeoffLaunchCancel,
  describeTakeoffLaunchReason,
  describeTakeoffLaunchReasonWithKey,
  isTakeoffLaunchRequestCanceled,
  TAKEOFF_KEY_LIMIT_REACHED_NOTE,
  TAKEOFF_LAUNCH_TRANSIENT_REASONS,
  type TakeoffLaunchPiece,
  type TakeoffLaunchReason,
  type TakeoffLaunchRequestState,
} from "@/lib/takeoff/launch-request";
import { describeTakeoffLaunchAction, type TakeoffLaunchAction } from "@/lib/takeoff/operator-state";
import type { PosteReadingBoundsFacts } from "@/lib/takeoff/poste-reading-bounds-text";
import { isTakeoffVisibleJobInFlight, type TakeoffVisibleJobStatus } from "@/lib/takeoff/visible-status";
import { plural } from "@/lib/text/plural";

/**
 * The takeoff's zone on the affaire's page: the state of its latest launch request (or, without one, of its latest
 * analysis and of its dossier), the gesture it allows the member who reads it, its reviews and the access to its options.
 * The data is what the server projected for that member (affaire-takeoff-zone-server.ts); this module only words it.
 */

/** An analysis (a job): one grouped job per request in lot 2, one per plan in lot 3. */
export type AffaireTakeoffZoneJob = {
  id: string;
  /** The file it reads, as the activity names it. */
  name: string | null;
  status: TakeoffVisibleJobStatus;
  statusLabel: string;
  /** What happened when it stopped, in French. */
  failure: string | null;
  /** Its review, as soon as its result can be read. */
  reviewHref: string | null;
  createdAt: string;
  finishedAt: string | null;
};

export type AffaireTakeoffZoneRequest = {
  id: string;
  origin: "automatic" | "manual";
  state: TakeoffLaunchRequestState;
  /** A gesture names it, and is refused when it moved. */
  mandateRevision: number;
  reason: TakeoffLaunchReason | null;
  pieces: TakeoffLaunchPiece[];
  /** Lot 4: the bounds of a reading against the list of items, when they refused the request. */
  readingBounds?: PosteReadingBoundsFacts | null;
  hasPayer: boolean;
  payerIsViewer: boolean;
  createdAt: string;
  admittedAt: string | null;
  closedAt: string | null;
  outcome: "success" | "failure" | "canceled" | "partial" | null;
  units: { expected: number | null; succeeded: number; failed: number; canceled: number };
  /** The gesture the database allows this member (public.takeoff_launch_request_action), with what their Mac allows. */
  action: TakeoffLaunchAction;
  /**
   * An automatic request that can still start without a new dossier change, by the database's rule for this member
   * (public.takeoff_launch_request_can_start): the options only save. Otherwise a launch sets it aside.
   */
  canStart: boolean;
  /**
   * The request waits (not started) and this member may cancel it, by the database's rule
   * (public.takeoff_launch_request_can_cancel: a member who may pay on the affaire).
   */
  canCancel?: boolean;
  /** A launch canceled before it started: who canceled it, as this member names them (« vous », a name). */
  canceledBy?: string | null;
  /** Every analysis of the request, never only the latest by date. */
  jobs: AffaireTakeoffZoneJob[];
  /**
   * What the request sealed: the plans it reads and the pieces it left out, by name (a neutral « Plan N » or « Pièce N »
   * for a piece the member may not read), never by id.
   */
  coverage: null | {
    plansRetained: number;
    plansOmitted: Array<{ name: string; reason: "alternate" | "identical_copy" | "unsupported_format" | "not_requested" | "not_selected" }>;
    referencesOmitted: Array<{ name: string; reason: "unreadable" | "unsupported_format" | "limit" | "no_text" | "no_prescription" }>;
    /**
     * The CCTP the reading received less a part: the passages kept for the comparison (a planned quantity, a price, a
     * lump sum) and the pages whose text was not read whole: how many of each.
     */
    referencesWithheld?: Array<{ name: string; passages: number; unreadPages?: number }>;
  };
  /** The event of its end: the members' notification and its e-mail. */
  completionEventId: string | null;
  /**
   * Closed under BUDGET_EXHAUSTED at a limit of the key that paid it, as one of its jobs this member reads says
   * (takeoffRequestStoppedAtKeyLimit, decided on the server): its note names no limit. Never the stored text itself.
   */
  keyLimitReached?: boolean;
};

export type AffaireTakeoffZoneData = {
  /** Both cut-offs are set: the automatic start and the requests are on. */
  active: boolean;
  /** The member may prepare and launch a takeoff on this affaire (the preparation's write rule, read by the server). */
  canOperate: boolean;
  /** Active, and a dossier confirmed before it with no request. */
  confirmedWithoutRequest: boolean;
  planDispatch?: boolean;
  /** The affaire's latest execution, never hidden by an automatic start set aside for it. */
  request: AffaireTakeoffZoneRequest | null;
  dossierChangedSinceAnalysis: null | { added: TakeoffLaunchPiece[]; replaced: TakeoffLaunchPiece[]; removed: TakeoffLaunchPiece[] };
  /** The affaire's latest analysis, whatever its request and its version. */
  latestJob: AffaireTakeoffZoneJob | null;
  /** The affaire's latest analysis whose result can be reviewed: a later failure never hides it. */
  latestReview: AffaireTakeoffZoneJob | null;
  /** The affaire's latest end of analysis, as its readers' activity and the members' notifications show it. */
  latestEnd: null | { eventId: string; outcome: TakeoffAnalysisOutcome; finishedAt: string; reason: string | null };
  /**
   * An analysis of the affaire launched outside any request (before the activation) that something will still move, as
   * the database counts it (public.takeoff_running_analysis_outside_request, read by the server). A launch is answered
   * with it and an automatic start waits for it.
   */
  unrequestedRunning: boolean;
  /** Whom the server read this for: the page shows only its own member's zone. */
  viewer: { tenantId: string; userId: string };
  /** The affaire's takeoff marker read before this answer: the zone reads itself again when the marker moves. */
  activityMarker?: string | null;
};

export type AffaireTakeoffZoneInput = {
  projectId: string;
  /** Null when the takeoff could not be read. */
  data: AffaireTakeoffZoneData | null;
  /** The dossier as its title reads it; null when the affaire's dossier is unknown. */
  dossier: AffaireDossierState | null;
  /** Plans in the affaire's plan sets. */
  planFileCount: number;
  receivedPlanCount?: number;
  /** The page lets the member act (not a director's review). Combined with the server's own rule; every gesture is checked again. */
  canOperate: boolean;
};

export type AffaireTakeoffZoneTone = "neutral" | "info" | "progress" | "success" | "warning" | "danger";

export type AffaireTakeoffZoneLink =
  | { key: string; kind: "href"; label: string; href: string }
  | { key: string; kind: "brief" | "documents" | "add_documents"; label: string };

/**
 * What the options of the takeoff launch:
 * - `version`: while the automatic start is off, the launch on a draft or a new draft, as before it;
 * - `request`: once it is on, a manual request (a first analysis, or a relaunch naming the analysis it replaces), never
 *   a job without a request, and no version: the send chooses it;
 * - `save_only`: the options are saved for the analysis that waits or runs; nothing is launched from them.
 */
export type AffaireTakeoffZoneOptions =
  | { mode: "version" }
  | { mode: "request"; predecessorJobId: string | null }
  | { mode: "save_only"; reason: string };

/**
 * What a review is named by, said in the zone's words (AffaireTakeoffZone.tsx), which the interface translates: the
 * analysis, the previous one, the latest plan read of several, or one plan, by its file name or else its rank in the
 * request (the member may not read its name).
 */
export type AffaireTakeoffZoneReviewName =
  | { kind: "analysis" }
  | { kind: "previous" }
  | { kind: "latest-plan" }
  | { kind: "plan"; name: string | null; rank: number };

export type AffaireTakeoffZoneModel = {
  tone: AffaireTakeoffZoneTone;
  /** The state in a few words. */
  status: string;
  message: string | null;
  /** The message beside a gesture that reads « avec ma clé API », when it would tell the member to resume with a plan. */
  messageWithKey?: string | null;
  /** Short facts said on one muted line (« 7 déc., 23:53 »): never the state the badge says. */
  facts: string[];
  /** Pieces named by a blocking: what every reader of the affaire already sees in its dossier. */
  pieces: TakeoffLaunchPiece[];
  gesture: null | { kind: "take_on" | "resume"; label: string; requestId: string; revision: number };
  /** The gesture needs the connected Mac: this page runs elsewhere. */
  awayFromMac: boolean;
  /** The review in ink: the analysis's, or for a reading of several plans the latest plan read. */
  reviews: Array<{ key: string; name: AffaireTakeoffZoneReviewName; href: string }>;
  /** A reading of several plans: each plan's review, by its name (« Plan N » for a plan the member may not read). */
  planReviews: Array<{ key: string; name: string | null; rank: number; href: string }>;
  links: AffaireTakeoffZoneLink[];
  /**
   * The end of the affaire's latest analysis. The end of the request shown here says only its reason (its state is the
   * badge, its date a fact); null when it has none.
   */
  notice: null | { eventId: string; title: string | null; at: string | null; reason: string | null };
  dossierChange: AffaireTakeoffZoneData["dossierChangedSinceAnalysis"];
  options: AffaireTakeoffZoneOptions | null;
  /** « Annuler ce lancement »: the launch shown waits and this member may cancel it; null otherwise. */
  cancel: null | { requestId: string };
  /** « Arrêter le reste du métré »: the launch shown runs and this member may launch on the affaire; null otherwise. */
  stop?: null | { requestId: string };
  /** Something may change without a gesture of this member: read the state again while it is shown. */
  live: boolean;
};

const ACTIVITY_LABEL = "Ouvrir le métré";
const PROFILE_REASONS = new Set<TakeoffLaunchReason>([
  "CHATGPT_NOT_CONNECTED", "CHATGPT_ACCESS_REVOKED", "CHATGPT_MODEL_MISSING", "CHATGPT_SELECTION_CHANGED",
]);
const TRANSIENT_REASONS = new Set<string>(TAKEOFF_LAUNCH_TRANSIENT_REASONS);
const DOSSIER_WAIT: Partial<Record<AffaireDossierState, TakeoffLaunchReason>> = {
  processing: "DOSSIER_PROCESSING", to_review: "DOSSIER_TO_REVIEW", brief_to_confirm: "BRIEF_NOT_CONFIRMED",
};

function reasonLinks(reason: TakeoffLaunchReason | null, canOperate: boolean): AffaireTakeoffZoneLink[] {
  switch (reason) {
    case "BRIEF_NOT_CONFIRMED": return [{ key: "brief", kind: "brief", label: "Revoir le brief" }];
    case "DOSSIER_EMPTY":
    case "NO_EXPLOITABLE_PLAN": return canOperate ? [{ key: "add", kind: "add_documents", label: "Ajouter des pièces" }] : [];
    case "DOSSIER_PROCESSING":
    case "DOSSIER_TO_REVIEW":
    case "PLAN_COPY_MISSING": return [{ key: "documents", kind: "documents", label: "Voir le dossier" }];
    default:
      return reason && PROFILE_REASONS.has(reason) && canOperate
        ? [{ key: "profile", kind: "href", label: "Mon profil", href: "/dashboard/profile" }] : [];
  }
}

function jobMessage(job: AffaireTakeoffZoneJob) {
  if (job.status === "action_required") return job.failure ? `L’analyse s’est arrêtée : ${job.failure}` : "L’analyse s’est arrêtée.";
  if (job.status === "review_required") return "Analyse terminée : des écarts sont à revoir avant l’envoi au devis.";
  if (job.status === "completed") return "Analyse terminée : vérifiez les quantités proposées avant de les envoyer au devis.";
  return job.status === "queued" ? "Analyse enregistrée : elle démarre dès que le Mac connecté la prend en charge."
    : "Analyse détaillée en cours sur le Mac connecté.";
}

export function describeAffaireTakeoffJob(job: Pick<AffaireTakeoffZoneJob, "status">): Pick<AffaireTakeoffZoneModel, "tone" | "status"> {
  if (job.status === "queued") return { tone: "progress", status: "En attente du Mac" };
  if (isTakeoffVisibleJobInFlight(job.status)) return { tone: "progress", status: "En cours" };
  if (job.status === "action_required") return { tone: "danger", status: "Échoué" };
  return job.status === "review_required" ? { tone: "warning", status: "Revue requise" } : { tone: "success", status: "Terminé" };
}

type RequestState = Pick<AffaireTakeoffZoneModel, "tone" | "status" | "message" | "messageWithKey" | "facts">;

const ZONE_DATE = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
const ZONE_DATE_WITH_YEAR = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris",
});
const PARIS_YEAR = new Intl.DateTimeFormat("fr-FR", { year: "numeric", timeZone: "Europe/Paris" });

/** « 7 déc., 23:53 », the year said only when it is not this one. */
export function formatAffaireTakeoffZoneDate(timestamp: string, now = new Date()) {
  const date = new Date(timestamp);
  return (PARIS_YEAR.format(date) === PARIS_YEAR.format(now) ? ZONE_DATE : ZONE_DATE_WITH_YEAR).format(date);
}

export function describeAffaireTakeoffPlanProgress(units: Pick<AffaireTakeoffZoneRequest["units"], "expected" | "succeeded">) {
  return units.expected && units.expected > 1
    ? sayTakeoffReason(units.succeeded > 1 ? "plansReadMany" : "plansReadOne", { count: units.succeeded, expected: units.expected }) : null;
}

export function describeAffaireTakeoffRequest(request: Pick<AffaireTakeoffZoneRequest,
  "state" | "reason" | "pieces" | "readingBounds" | "hasPayer" | "createdAt" | "admittedAt" | "closedAt" | "outcome" | "units" | "jobs"
  | "keyLimitReached" | "canceledBy">): RequestState {
  const facts: string[] = [];
  const reasonText = request.reason ? describeTakeoffLaunchReason(request.reason, request.pieces, request.readingBounds ?? null) : null;
  switch (request.state) {
    case "evaluating":
      facts.push(sayTakeoffReason("requestRecordedOn", { date: formatAffaireTakeoffZoneDate(request.createdAt) }));
      return { tone: "progress", status: "En préparation", facts, message: request.hasPayer
        ? "Dossier confirmé : le Mac connecté vérifie les plans avant de lancer l’analyse détaillée."
        : "Dossier confirmé : le métré attend sa prise en charge." };
    case "not_eligible":
      return { tone: "info", status: request.reason === "NO_EXPLOITABLE_PLAN" ? "Aucun plan exploitable" : "En attente du dossier",
        message: reasonText, facts };
    case "blocked":
      return request.reason && TRANSIENT_REASONS.has(request.reason)
        ? { tone: "progress", status: "En attente", message: reasonText, facts }
        : { tone: "warning", status: "Non démarré", message: reasonText, messageWithKey: describeTakeoffLaunchReasonWithKey(request.reason), facts };
    case "superseded":
      // Canceled by a member before it started: never a failure.
      if (isTakeoffLaunchRequestCanceled(request.state, request.reason)) {
        facts.push(sayTakeoffReason("requestRecordedOn", { date: formatAffaireTakeoffZoneDate(request.createdAt) }));
        return { tone: "neutral", status: "Annulé", message: describeTakeoffLaunchCancel(request.canceledBy), facts };
      }
      return { tone: "neutral", status: "Remplacé", message: describeTakeoffLaunchReason("SUPERSEDED"), facts };
    case "admitted": {
      if (request.admittedAt) facts.push(sayTakeoffReason("requestStartedOn", { date: formatAffaireTakeoffZoneDate(request.admittedAt) }));
      const progress = describeAffaireTakeoffPlanProgress(request.units);
      if (progress) facts.push(progress);
      const running = request.jobs.find((entry) => isTakeoffVisibleJobInFlight(entry.status));
      const queued = running?.status === "queued" && !request.jobs.some((entry) => entry.status === "processing");
      return queued
        ? { tone: "progress", status: "En attente du Mac", message: jobMessage(running!), facts }
        : { tone: "progress", status: "En cours", message: "Analyse détaillée en cours sur le Mac connecté.", facts };
    }
    case "closed": {
      // Its end, dated: the badge says how it ended.
      if (request.closedAt) facts.push(formatAffaireTakeoffZoneDate(request.closedAt));
      if (request.reason === "BUDGET_EXHAUSTED") {
        return { tone: "danger", status: "Échoué", message: request.keyLimitReached ? TAKEOFF_KEY_LIMIT_REACHED_NOTE : reasonText, facts };
      }
      if (request.outcome === "success") {
        return { tone: "success", status: "Terminé", message: request.jobs.some((entry) => entry.status === "review_required")
          ? sayTakeoffReason("readingGapsToReview") : sayTakeoffReason("readingQuantitiesToCheck"), facts };
      }
      if (request.outcome === "partial") {
        return { tone: "warning", status: "Partiel", facts, message:
          `Analyse terminée pour ${plural(request.units.succeeded, "plan", "plans")} sur ${request.units.expected ?? request.jobs.length}.` };
      }
      if (request.outcome === "canceled") return { tone: "neutral", status: "Annulé", message: "Analyse annulée.", facts };
      const failed = request.jobs.find((entry) => entry.status === "action_required");
      return { tone: "danger", status: "Échoué", message: failed ? jobMessage(failed) : "L’analyse s’est arrêtée.", facts };
    }
  }
}

/** Requests that can still start (the automatic one, waiting for its dossier, its Mac or a gesture). */
function isOpen(request: AffaireTakeoffZoneRequest | null) {
  return request !== null && (request.state === "evaluating" || request.state === "not_eligible" || request.state === "blocked");
}

function decideOptions(input: AffaireTakeoffZoneInput, data: AffaireTakeoffZoneData): AffaireTakeoffZoneOptions | null {
  if (!input.canOperate || input.planFileCount === 0) return null;
  if (!data.active) return { mode: "version" };
  const { request } = data;
  if (request?.state === "admitted" || data.unrequestedRunning) {
    return { mode: "save_only", reason: "Une analyse de l’affaire est en cours : vos options s’appliqueront à la prochaine analyse." };
  }
  if (isOpen(request) && request?.canStart) {
    return { mode: "save_only", reason: "Le métré de l’affaire n’a pas encore démarré : il reprendra vos options à son démarrage." };
  }
  // No request yet and a dossier still on its way to « confirmé »: its confirmation starts the analysis.
  const dossierWait = input.dossier ? DOSSIER_WAIT[input.dossier] : undefined;
  if (!request && !data.latestJob && dossierWait && !data.confirmedWithoutRequest) {
    return { mode: "save_only", reason: "Vous pourrez choisir les plans à analyser en confirmant le brief." };
  }
  // A launch canceled before it started has no analysis: the relaunch names the affaire's latest one, or none.
  return { mode: "request", predecessorJobId: request?.jobs[0]?.id ?? data.latestJob?.id ?? null };
}

/** The server checks again that the member may launch on the affaire and that the request still runs. */
function decideStop(input: AffaireTakeoffZoneInput, data: AffaireTakeoffZoneData): AffaireTakeoffZoneModel["stop"] {
  const { request } = data;
  return input.canOperate && request?.state === "admitted" ? { requestId: request.id } : null;
}

function decideCancel(input: AffaireTakeoffZoneInput, data: AffaireTakeoffZoneData): AffaireTakeoffZoneModel["cancel"] {
  const { request } = data;
  return input.canOperate && isOpen(request) && request?.canCancel ? { requestId: request.id } : null;
}

export function buildAffaireTakeoffZone(zoneInput: AffaireTakeoffZoneInput): AffaireTakeoffZoneModel | null {
  const { data, projectId } = zoneInput;
  const input = { ...zoneInput, canOperate: zoneInput.canOperate && (data?.canOperate ?? false) };
  const activityHref = `/dashboard/affaires/${projectId}/takeoff`;
  if (!data) {
    return { tone: "neutral", status: "Indisponible", message: "L’état du métré n’a pas pu être lu. Réessayez dans un instant.",
      facts: [], pieces: [], gesture: null, awayFromMac: false, reviews: [], planReviews: [], links: [], notice: null, dossierChange: null,
      options: null, cancel: null, stop: null, live: false };
  }
  const { request, latestJob } = data;
  const hasDossier = input.dossier !== null && input.dossier !== "empty";
  if (!request && !latestJob && !data.unrequestedRunning && input.planFileCount === 0 && !hasDossier && !data.confirmedWithoutRequest) return null;

  let state: RequestState;
  let pieces: TakeoffLaunchPiece[] = [];
  const links: AffaireTakeoffZoneLink[] = [];
  if (data.unrequestedRunning) {
    state = latestJob && isTakeoffVisibleJobInFlight(latestJob.status)
      ? { ...describeAffaireTakeoffJob(latestJob), message: jobMessage(latestJob), facts: [] }
      : { tone: "progress", status: "En cours", message: "Une analyse de l’affaire est en cours.", facts: [] };
  } else if (request) {
    state = describeAffaireTakeoffRequest(request);
    pieces = request.pieces;
    links.push(...reasonLinks(request.state === "superseded" ? null : request.reason, input.canOperate));
  } else if (latestJob) {
    state = { ...describeAffaireTakeoffJob(latestJob), message: jobMessage(latestJob), facts: [] };
  } else if (data.confirmedWithoutRequest) {
    state = { tone: "neutral", status: "Métré non demandé", facts: [], message: input.canOperate && input.planFileCount > 0
      ? "Choisissez les plans à analyser dans les options du métré."
      : "Le brief est confirmé. Aucune analyse de plan n’a été demandée." };
  } else if (data.active && input.dossier && DOSSIER_WAIT[input.dossier]) {
    const reason = DOSSIER_WAIT[input.dossier]!;
    state = { tone: "info", status: "En attente du dossier", message: describeTakeoffLaunchReason(reason), facts: [] };
    links.push(...reasonLinks(reason, input.canOperate));
  } else if (input.planFileCount === 0 && input.receivedPlanCount) {
    state = { tone: "info", status: "Plans au dossier", message: "Vérifiez le classement et les zones du plan avant le métré.", facts: [] };
    links.push({ key: "documents", kind: "documents", label: "Voir le dossier" });
  } else if (input.planFileCount === 0) {
    state = { tone: "neutral", status: "Aucun plan", message: "Aucun plan à analyser pour le moment.", facts: [] };
    if (input.canOperate) links.push({ key: "plans", kind: "href", label: "Ajouter des plans", href: `/dashboard/affaires/${projectId}/plans` });
  } else {
    state = { tone: "neutral", status: "Non démarré", facts: [], message: input.canOperate
      ? "Aucune analyse des plans pour le moment. Lancez-la depuis les options du métré."
      : "Aucune analyse des plans pour le moment." };
  }

  // Every analysis of the request whose result can be read, then the affaire's latest one when none of them can.
  const requestJobs = request?.jobs ?? (latestJob ? [latestJob] : []);
  const readable = requestJobs.filter((entry) => entry.reviewHref);
  // A reading of several plans: one review in ink, the latest plan read, and each plan's under one disclosure, by name.
  const rank = (entry: AffaireTakeoffZoneJob) => requestJobs.indexOf(entry) + 1;
  const latestRead = readable.reduce<AffaireTakeoffZoneJob | null>((latest, entry) =>
    !latest || (entry.finishedAt ?? "") > (latest.finishedAt ?? "") ? entry : latest, null);
  const planReviews = readable.length > 1
    ? readable.map((entry) => ({ key: entry.id, href: entry.reviewHref!, name: entry.name, rank: rank(entry) })) : [];
  const reviews: AffaireTakeoffZoneModel["reviews"] = readable.length > 1 && latestRead
    ? [{ key: latestRead.id, href: latestRead.reviewHref!, name: { kind: "latest-plan" } }]
    : readable.map((entry) => ({ key: entry.id, href: entry.reviewHref!,
      name: requestJobs.length > 1 ? { kind: "plan", name: entry.name, rank: rank(entry) } : { kind: "analysis" } }));
  if (reviews.length === 0 && data.latestReview?.reviewHref && !requestJobs.some((entry) => entry.id === data.latestReview!.id)) {
    reviews.push({ key: data.latestReview.id, href: data.latestReview.reviewHref,
      name: requestJobs.length > 0 ? { kind: "previous" } : { kind: "analysis" } });
  }
  if (request || latestJob) links.push({ key: "activity", kind: "href", label: ACTIVITY_LABEL, href: activityHref });

  const action = data.active && input.canOperate && request ? request.action : "none";
  const gesture = action === "take_on" || action === "resume"
    ? { kind: action, label: describeTakeoffLaunchAction(action)!, requestId: request!.id, revision: request!.mandateRevision }
    : null;
  const { latestEnd } = data;
  const live = data.unrequestedRunning || (request ? request.state === "evaluating" || request.state === "admitted"
    || (request.state === "blocked" && TRANSIENT_REASONS.has(request.reason ?? ""))
    : latestJob ? isTakeoffVisibleJobInFlight(latestJob.status) : false);

  return {
    ...state,
    pieces,
    gesture,
    awayFromMac: action === "open_mac",
    reviews,
    planReviews,
    links,
    // The request's own end: its state is the badge and its date a fact; only a reason is left to say.
    notice: !latestEnd ? null : request?.completionEventId === latestEnd.eventId
      ? latestEnd.reason && latestEnd.reason !== state.message ? { eventId: latestEnd.eventId, title: null, at: null, reason: latestEnd.reason } : null
      : { eventId: latestEnd.eventId, title: TAKEOFF_COMPLETION_LABELS[latestEnd.outcome],
        at: formatTakeoffCompletionDate(latestEnd.finishedAt), reason: latestEnd.reason },
    dossierChange: data.dossierChangedSinceAnalysis,
    options: decideOptions(input, data),
    cancel: decideCancel(input, data),
    stop: decideStop(input, data),
    live,
  };
}
