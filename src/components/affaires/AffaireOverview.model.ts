import {
  AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS,
  AFFAIRE_INTAKE_PROCESSING_LABEL,
  type AffaireIntakeBriefDraft,
} from "@/lib/affaires/intake";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import type { AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { affaireSectionHref } from "@/lib/affaires/sections";
import { formatEUR } from "@/lib/money";
import {
  describeAffaireTakeoffPlanProgress,
  describeAffaireTakeoffRequest,
  type AffaireTakeoffZoneData,
  type AffaireTakeoffZoneJob,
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

export type OverviewStep = {
  id: OverviewStepId;
  title: string;
  detail: string;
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
  deadline: string | null;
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

/** The pieces the affaire holds, those on their way out of it set aside. */
export const keptDocuments = (documents: AffaireIntakeWorkspace["documents"] | null) =>
  (documents ?? []).filter((document) => !document.isBeingDeleted);

/** « 3 plans, 1 CCTP, 1 DPGF »: the dossier by kind, the most numerous first. */
function describeKinds(documents: AffaireIntakeWorkspace["documents"]) {
  const counts = new Map<string, number>();
  for (const document of documents) {
    const label = AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS[document.detectedCategory];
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

/** The affaire's latest analysis: the takeoff zone's (live per member), else the plans summary's. */
function latestAnalysis(input: OverviewInput): { status: TakeoffVisibleJobStatus; job: AffaireTakeoffZoneJob | null } | null {
  const zone = input.takeoffZone;
  const job = zone?.request?.jobs[0] ?? zone?.latestJob ?? null;
  const status = input.plansSummary?.latestJob?.status ?? job?.status ?? null;
  return status ? { status, job } : null;
}

function readingProgress(zone: AffaireTakeoffZoneData | null): StepProgress | undefined {
  const units = zone?.request?.state === "admitted" ? zone.request.units : null;
  if (!units?.expected) return undefined;
  const read = Math.min(units.expected, units.succeeded + units.failed + units.canceled);
  return { value: read / units.expected, label: "Lecture des plans", valueText: describeAffaireTakeoffPlanProgress(units) ?? undefined };
}

export function buildOverviewSteps(input: OverviewInput): OverviewStep[] {
  const { journey, currentVersion, projectId, takeoffZone } = input;
  const documents = keptDocuments(input.documents);
  const brief = input.briefDraft;
  const planFileCount = input.plansSummary?.planFileCount ?? 0;
  const analysis = latestAnalysis(input);
  const status = analysis?.status ?? null;
  // The plans' summary follows the dossier's reads; the takeoff zone is the server's render, its units the progress.
  const reading = status ? isTakeoffVisibleJobInFlight(status) : takeoffZone?.request?.state === "admitted";
  const readingFailed = status === "action_required";
  const exceptionCount = input.plansSummary?.exceptionCount ?? null;
  const reviewPending = status === "review_required" || (status === "completed" && (exceptionCount ?? 0) > 0);
  const reviewDone = status === "completed" && !reviewPending;
  const hasAnalysis = Boolean(takeoffZone?.request || takeoffZone?.latestJob || input.plansSummary?.latestJob);
  const piecesDone = documents.length > 0 && journey.reviewCount === 0 && journey.processingCount === 0 &&
    !documents.some((document) => document.classificationStatus === "awaiting_launch");
  const remiseDone = journey.accepted || (journey.issued && currentVersion?.status !== "sending");

  const current: OverviewStepId | null = journey.current === "cadrage" ? (piecesDone ? "brief" : "pieces")
    : journey.current === "etude"
      ? reading || readingFailed ? "lecture"
        : reviewPending ? "revue"
          : input.takeoffEnabled && planFileCount > 0 && !hasAnalysis && input.lineCount === 0 ? "preparation" : "chiffrage"
      : journey.current === "remise" ? "remise" : null;
  const stateOf = (id: OverviewStepId, done: boolean): StepState =>
    id === current ? (id === "lecture" && readingFailed ? "blocked" : "current") : done ? "done" : "upcoming";

  const request = takeoffZone?.request ?? null;
  const requestState = request ? describeAffaireTakeoffRequest(request) : null;
  const analysisDate = request?.createdAt ?? analysis?.job?.createdAt ?? input.plansSummary?.latestJob?.createdAt ?? null;
  const finishedAt = request?.closedAt ?? analysis?.job?.finishedAt ?? null;
  const progress = reading ? readingProgress(takeoffZone) : undefined;
  const reviewHref = takeoffZone?.latestReview?.reviewHref ?? null;
  const coverage = input.plansSummary?.coveragePercent ?? null;
  const versionStatus = currentVersion ? VERSION_STATUS_WORDS[currentVersion.status] : null;
  const total = currentVersion && (currentVersion.totalHtCents !== 0 || input.lineCount > 0) ? formatEUR(currentVersion.totalHtCents) : null;

  return [
    {
      id: "pieces", title: "Pièces reçues", state: stateOf("pieces", piecesDone),
      detail: input.documents === null ? "Dossier indisponible"
        : documents.length === 0 ? "Aucune pièce reçue"
          : journey.processingCount ? AFFAIRE_INTAKE_PROCESSING_LABEL
            : journey.reviewCount ? `${plural(journey.reviewCount, "pièce", "pièces")} à vérifier` : describeKinds(documents),
      value: documents.length ? plural(documents.length, "pièce", "pièces") : null,
      href: affaireSectionHref(projectId, "dossier"),
    },
    {
      id: "brief", title: journey.briefConfirmed ? "Brief confirmé" : "Brief à confirmer", state: stateOf("brief", journey.briefConfirmed),
      detail: brief ? brief.lots.join(", ") || brief.scope[0] || brief.projectObject : "Préparé à partir des pièces reçues",
      value: journey.briefConfirmed && brief?.confirmedAt ? shortDate(brief.confirmedAt) : null,
      href: brief ? "#brief" : null,
    },
    {
      id: "preparation", title: "Préparation du métré", state: stateOf("preparation", hasAnalysis),
      detail: !input.takeoffEnabled ? "Métré non activé pour cette affaire"
        : planFileCount ? `${plural(planFileCount, "plan", "plans")} au dossier` : "Aucun plan au dossier",
      value: hasAnalysis && analysisDate ? shortDate(analysisDate) : null,
      href: input.takeoffEnabled ? affaireTakeoffZoneHref(projectId, { openOptions: true }) : null,
    },
    {
      id: "lecture", title: "Lecture des plans", state: stateOf("lecture", status === "review_required" || status === "completed"),
      detail: readingFailed ? input.plansSummary?.failureReasonLabel ?? analysis?.job?.failure ?? "La lecture s’est arrêtée"
        : reading ? requestState?.message ?? "Lecture en cours"
          : hasAnalysis && finishedAt ? `Terminée le ${shortDate(finishedAt)}` : hasAnalysis ? "Lecture terminée" : "À lancer après la préparation",
      value: progress ? `${Math.round(progress.value * 100)} %` : null,
      href: input.takeoffEnabled && hasAnalysis ? affaireSectionHref(projectId, "takeoff") : null,
      progress,
    },
    {
      id: "revue", title: "Revue des quantités", state: stateOf("revue", reviewDone),
      detail: reviewPending ? exceptionCount ? `${plural(exceptionCount, "écart", "écarts")} à revoir` : "Écarts à revoir"
        : reviewDone ? "Quantités proposées sans écart" : "Après la lecture des plans",
      value: coverage !== null && (reviewPending || reviewDone) ? `${coverage} % prouvés` : null,
      href: reviewHref,
    },
    {
      id: "chiffrage", title: currentVersion ? `Chiffrage V${currentVersion.versionNumber}` : "Chiffrage",
      state: stateOf("chiffrage", journey.canShowOutput || journey.issued),
      detail: currentVersion ? `${versionStatus![0].toUpperCase()}${versionStatus!.slice(1)}, ${plural(input.lineCount, "ligne", "lignes")}` : "Aucun devis",
      value: total, href: estimateHref(projectId, currentVersion),
    },
    {
      id: "remise", title: "Remise", state: stateOf("remise", remiseDone),
      detail: journey.accepted ? "Accepté par le client" : currentVersion?.status === "sent" ? "Envoyé, réponse du client attendue"
        : currentVersion?.status === "sending" ? "Envoi à reprendre" : currentVersion?.status === "archived" ? "Version archivée"
          : "Offre à envoyer au client",
      value: input.deadline ? shortDate(input.deadline) : null,
      href: affaireSectionHref(projectId, "submission"),
    },
  ];
}

/** The affaire's status as its head's tag says it, from its stage and its current version. */
export function overviewStatus(journey: ReturnType<typeof buildAffaireJourney>, version: Pick<OverviewVersion, "status"> | null):
  { label: string; variant: "neutral" | "info" | "success" | "warning" } {
  if (journey.accepted || journey.current === "achats") return { label: "Accepté", variant: "success" };
  if (version?.status === "sent") return { label: "Remis au client", variant: "info" };
  if (version?.status === "sending") return { label: "Envoi en cours", variant: "warning" };
  if (version?.status === "archived") return { label: "Archivé", variant: "neutral" };
  if (journey.current === "cadrage") return { label: "En cadrage", variant: "neutral" };
  return journey.current === "remise" ? { label: "À remettre", variant: "info" } : { label: "En chiffrage", variant: "info" };
}
