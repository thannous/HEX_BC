import { takeoffAnalysisSelectionKey } from "@/lib/takeoff/atelier-proof";
import { HAND_ANALYSIS_INTENT, HAND_ANALYSIS_NAME } from "@/lib/takeoff/hand-analysis-contracts";
import { isTakeoffLaunchRequestCanceled } from "@/lib/takeoff/launch-request";
import { describeTakeoffRequestActivityCoverage } from "@/lib/takeoff/request-activity";
import type {
  TakeoffHistoryJob,
  TakeoffRequestActivity,
  TakeoffRequestActivityResponse,
} from "@/lib/takeoff/request-activity-contracts";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import type { TakeoffActivityCenterResponse } from "@/lib/takeoff/types";

/**
 * The readings of the Métrés page's reading card, and which one it shows: one derivation, read by the card itself and by
 * the page when it decides whether the next step would only repeat the card's review.
 */

export type StandaloneJob = TakeoffHistoryJob & Partial<Pick<TakeoffActivityCenterResponse["jobs"][number], "plans" | "operatorStateLabel">>;

export type TakeoffReading = {
  id: string;
  kind: "request" | "job";
  createdAt: string;
  settingsRevision: string;
  status: string;
  tone: "neutral" | "info" | "success" | "warning" | "danger";
  order: string | null;
  /** A plan opened by hand (« Mesurer ce plan à la main »): never read, nothing of it is a reading's result. */
  hand?: boolean;
  sourceName?: string | null;
  readsList: boolean;
  plans: NonNullable<StandaloneJob["plans"]>;
  coverage: string | null;
  progress: { read: number; total: number } | null;
  planReview?: boolean;
  /** A request that waits for a member: why it did not start, and the gesture the database allows the one who reads it. */
  held?: { reason: TakeoffRequestActivity["reason"]; action: NonNullable<TakeoffRequestActivity["action"]> };
  reviews: { id: string; versionId: string | null; label: string; sent?: boolean; fileId?: string | null; firstPage?: number }[];
};

/** The request's own state, for a request that has no unit to show (not admitted) or once it is closed. */
export function describeTakeoffRequestState(request: TakeoffRequestActivity) {
  switch (request.state) {
    case "evaluating": return "Vérification du dossier";
    case "not_eligible": return "En attente du dossier";
    case "blocked": return "Non démarrée";
    case "admitted": return "En cours";
    case "superseded":
      // Canceled by a member before it started: never a failure.
      return isTakeoffLaunchRequestCanceled(request.state, request.reason?.code) ? "Annulée" : "Remplacée par une relance";
    case "closed":
      // A plan opened for measuring by hand was never read: its request is open to the member's measures.
      if (request.intent === HAND_ANALYSIS_INTENT) return "Ouverte à la mesure à la main";
      switch (request.outcome) {
        case "success": return "Terminée";
        case "partial": return "Terminée en partie";
        case "failure": return "Échouée";
        case "canceled": return "Arrêtée";
        default: return "Close";
      }
  }
}

/** The actions that leave the request to a member: a gesture of theirs here, or on the Mac where their plan is connected. */
const HELD_ACTIONS: ReadonlySet<string> = new Set(["take_on", "resume", "open_mac"]);

function fromRequest(request: TakeoffRequestActivity): TakeoffReading {
  const reviewing = new Map(request.jobs.map((job) => [job.jobId, job]));
  const units = request.units?.units ?? [];
  const plans = request.units?.format === "grouped" ? request.groupedPlans
    : units.map(({ name, pages }) => ({ name, pages }));
  const tone = request.state === "admitted" ? "info"
    : request.outcome === "success" ? "success"
    : request.outcome === "failure" ? "danger"
    : request.outcome === "partial" ? "warning" : "neutral";

  return {
    id: request.id, kind: "request", createdAt: request.createdAt, status: describeTakeoffRequestState(request), tone, plans,
    // Its state and reason too: a request that waits changes them without being admitted (a gesture taken, another reason),
    // and the card's « why it waits » is read with these settings.
    settingsRevision: [request.state, request.reason?.code, request.admittedAt, request.closedAt,
      ...request.jobs.map((job) => job.lastTransitionAt)].join("|"),
    readsList: request.order === "item_list",
    ...(request.intent === HAND_ANALYSIS_INTENT && { hand: true }),
    order: request.intent === HAND_ANALYSIS_INTENT ? HAND_ANALYSIS_NAME
      : request.units ? (request.order === "item_list" ? "Lecture sur la liste des postes" : "Lecture libre") : null,
    coverage: describeTakeoffRequestActivityCoverage(request),
    progress: request.intent !== HAND_ANALYSIS_INTENT && request.units?.format === "per_plan" && request.units.coverage.expected > 0
      ? { read: request.units.coverage.succeeded, total: request.units.coverage.expected } : null,
    planReview: request.order === "item_list" && request.units?.format === "per_plan",
    ...(request.action && HELD_ACTIONS.has(request.action.kind) && { held: { reason: request.reason, action: request.action } }),
    reviews: units.flatMap((unit) => {
      const job = reviewing.get(unit.jobId);
      return unit.reviewable && job ? [{
        id: job.jobId, versionId: job.estimateVersionId, label: unit.name, sent: job.applied,
        fileId: unit.planFileId, firstPage: unit.pages[0] ?? 1,
      }] : [];
    }),
  };
}

function fromJob(job: StandaloneJob): TakeoffReading {
  const done = job.technicalStatusRaw === "completed" || job.technicalStatusRaw === "applied";
  const failed = job.technicalStatusRaw === "failed";
  return {
    id: job.jobId, kind: "job", createdAt: job.createdAt, status: job.operatorStateLabel ?? job.statusLabel,
    tone: done ? "success" : failed ? "danger" : "neutral",
    settingsRevision: [job.technicalStatusRaw, job.model].join("|"),
    sourceName: job.sourceFileName, order: null, readsList: false, plans: job.plans ?? [], coverage: null, progress: null,
    reviews: done ? [{ id: job.jobId, versionId: job.estimateVersionId, label: "Analyse", sent: job.technicalStatusRaw === "applied" }] : [],
  };
}

/**
 * What the history read gives the reading card: the older requests of its page, and the analyses launched without a
 * request on that page, completed with what the list of analyses already knows of them (their plans, their state's word).
 * Before the history answers (or for a linked analysis, which reads no history), the list's own standalone analyses.
 */
export function takeoffHistoryReadings(read: TakeoffRequestActivityResponse | undefined, known: StandaloneJob[]) {
  const knownJobs = new Map(known.map((job) => [job.jobId, job]));
  const standaloneHistory = read?.standaloneHistory;
  return {
    olders: read?.history ?? [],
    standaloneHistory,
    standaloneJobs: standaloneHistory?.jobs.map((job) => ({ ...knownJobs.get(job.jobId), ...job })) ?? known,
  };
}

/** Every reading the card lists, newest first: the latest request, the older ones, the standalone analyses. */
export function takeoffReadings({ current, history, standaloneJobs }: {
  current: TakeoffRequestActivity | null;
  history: TakeoffRequestActivity[];
  standaloneJobs: StandaloneJob[];
}) {
  return [...(current ? [current] : []), ...history.filter((entry) => entry.id !== current?.id)]
    .map((entry) => fromRequest(entry)).concat(standaloneJobs.map(fromJob))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The reading the card shows: the one the address selects, else the newest. */
export function shownTakeoffReading(readings: TakeoffReading[], selectedKey: string | null) {
  return readings.find((reading) => takeoffAnalysisSelectionKey(reading) === selectedKey) ?? readings[0];
}

/**
 * Where the card's « Ouvrir la revue » goes when it is one link: the review of its one reviewable analysis. Null when it
 * has none, or several (it then opens the list of their reviews, not a review).
 */
export function takeoffReadingReviewHref(projectId: string, reading: TakeoffReading) {
  const [review, ...others] = reading.reviews;
  return review && others.length === 0 ? takeoffReviewHref({ projectId, jobId: review.id, versionId: review.versionId }) : null;
}
