import type { TakeoffActivityCenterJobRow } from "@/lib/takeoff/types";
import { TAKEOFF_RESUME_RELOAD_TEXT } from "@/components/takeoff/takeoff-resume-view";
import { isTakeoffLaunchRequestCanceled } from "@/lib/takeoff/launch-request";
import { describeTakeoffResume, viewerLaunchAction } from "@/lib/takeoff/operator-state";
import { describeTakeoffRequestActivityCoverage, reviewableTakeoffRequestUnits } from "@/lib/takeoff/request-activity";
import type { TakeoffRequestActivity } from "@/lib/takeoff/request-activity-contracts";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { plural } from "@/lib/text/plural";
import { describeTakeoffJobFailure, isTakeoffKeyStopMessage } from "@/lib/takeoff/visible-status";

const LEAVE_PAGE = "Vous pouvez quitter cette page.";

export type TakeoffNextStepAction =
  | { kind: "launch"; label: string }
  | { kind: "href"; label: string; href: string };

function preparationLink(href?: string): TakeoffNextStepAction | null {
  return href ? { kind: "href", label: "Paramètres du métré", href } : null;
}

/** The one thing the métreur should do now on the affaire's métrés page. */
export type TakeoffNextStep = {
  title: string;
  /** What the title and the action do not say; null when they say it all. */
  description: string | null;
  action: TakeoffNextStepAction | null;
};

/** What the server resolved for the affaire's latest analysis, as the hub does. */
export type TakeoffLatestJobContext = {
  jobId: string;
  /**
   * The version the review opens on: the current one when the job was carried over to it; null for an analysis read
   * outside any version.
   */
  reviewVersionId: string | null;
  failureReasonLabel: string | null;
};

// Visible statuses of an analysis still running (see resolveTakeoffVisibleJobStatus).
const RUNNING = new Set(["queued", "processing", "provider_pending"]);

/**
 * Like the hub, the step follows the affaire's latest analysis, whatever the list filters:
 * an older analysis it replaced no longer asks for a review.
 */
export function resolveTakeoffNextStep({
  projectId,
  latestJob,
  latestJobContext,
  canLaunch,
  optionsHref,
  firstUsablePlanSetName,
  planSetCount,
}: {
  projectId: string;
  latestJob: TakeoffActivityCenterJobRow | null;
  latestJobContext: TakeoffLatestJobContext | null;
  /** The preparation dialog is available on this page. */
  canLaunch: boolean;
  optionsHref?: string;
  firstUsablePlanSetName: string | null;
  planSetCount: number;
}): TakeoffNextStep {
  const plansHref = `/dashboard/affaires/${projectId}/plans`;
  const launchAgain: TakeoffNextStepAction | null = canLaunch
    ? { kind: "launch", label: "Préparer un nouveau métré" }
    : preparationLink(optionsHref);

  if (!latestJob) {
    if (firstUsablePlanSetName) {
      return {
        title: "Préparer le premier métré",
        description: `Confirmez le périmètre : l’IA lit ensuite « ${firstUsablePlanSetName} » et propose les quantités.`,
        action: canLaunch ? { kind: "launch", label: "Préparer le métré" } : preparationLink(optionsHref),
      };
    }
    if (planSetCount > 0) {
      return {
        title: "Vos jeux de plans sont vides",
        description: null,
        action: { kind: "href", label: "Ajouter des plans", href: plansHref },
      };
    }
    return {
      title: "Ajouter les plans de l’affaire",
      description: null,
      action: { kind: "href", label: "Ajouter un jeu de plans", href: plansHref },
    };
  }

  const context = latestJobContext?.jobId === latestJob.jobId ? latestJobContext : null;

  if (RUNNING.has(latestJob.statusRaw)) {
    return {
      title: "Analyse en cours",
      description: LEAVE_PAGE,
      action: null,
    };
  }

  if (latestJob.neverApplied) {
    const source = latestJob.planSetLabel ? `« ${latestJob.planSetLabel} »` : "ces plans";
    const versionId = context?.reviewVersionId ?? latestJob.estimateVersionId;
    return {
      title: "Vérifier le métré proposé",
      description: `${plural(latestJob.itemCount, "élément proposé", "éléments proposés")} pour ${source}.`,
      action: {
        kind: "href",
        label: "Ouvrir la revue",
        href: takeoffReviewHref({ projectId, jobId: latestJob.jobId, versionId }),
      },
    };
  }

  if (latestJob.technicalStatusRaw === "applied") {
    return {
      title: "Métré reporté au devis",
      description: null,
      action: launchAgain,
    };
  }

  // A stopped analysis: the banner says what its resume decision says, and offers a new analysis only when the decision
  // does (a member who cannot act, a retry to wait for or a retry of the same analysis get no launch button).
  const canceled = latestJob.technicalStatusRaw === "canceled";
  if (canceled || latestJob.statusRaw === "action_required") {
    // The server read the job's stored message: a stop of a request paid by a key is told as its worker recorded it.
    const stored = context?.failureReasonLabel;
    const lead = canceled
      ? "La dernière analyse a été arrêtée avant la fin."
      : `La dernière analyse n’a pas abouti. ${isTakeoffKeyStopMessage(stored) ? stored : describeTakeoffJobFailure(latestJob.errorCode)}`;
    const decision = latestJob.resume;
    const next = decision ? describeTakeoffResume(decision) : TAKEOFF_RESUME_RELOAD_TEXT;
    return {
      title: canceled ? "Analyse annulée" : decision?.reason === "retry_scheduled" ? "Reprise programmée" : "Analyse à reprendre",
      description: next ? `${lead} ${next}` : lead,
      action: decision?.action === "new_analysis" ? launchAgain : null,
    };
  }

  return {
    title: "Rien à traiter pour l’instant",
    description: null,
    action: launchAgain,
  };
}

/**
 * The step when the affaire's latest execution is a launch request: it follows the request and its plans, never the latest
 * job by date (a failure or a wait of one plan never hides the review of another). « Revoir [plan] » from the first plan
 * read, while the others are still read. Null when there is no request to follow (or only one set aside).
 */
export function resolveTakeoffRequestStep({
  projectId,
  request,
  canLaunch,
  optionsHref,
}: {
  projectId: string;
  request: TakeoffRequestActivity | null;
  canLaunch: boolean;
  optionsHref?: string;
}): TakeoffNextStep | null {
  if (!request) return null;
  const launchAgain: TakeoffNextStepAction | null = canLaunch ? { kind: "launch", label: "Préparer un nouveau métré" } : preparationLink(optionsHref);
  // A launch canceled before it started: the takeoff's options launch again. One set aside by a relaunch has no step.
  if (request.state === "superseded") {
    return isTakeoffLaunchRequestCanceled(request.state, request.reason?.code)
      ? { title: "Lancement annulé", description: request.reason?.message ?? "Le métré n’a pas démarré.", action: launchAgain } : null;
  }
  const coverage = describeTakeoffRequestActivityCoverage(request);
  const covered = coverage ? `${coverage}.` : null;
  const lead = covered ? `${covered} ` : "";
  const jobs = new Map(request.jobs.map((job) => [job.jobId, job]));
  const readable = reviewableTakeoffRequestUnits(request);
  const first = readable.find((unit) => !jobs.get(unit.jobId)?.applied);
  const grouped = request.units?.format === "grouped";
  const review: TakeoffNextStepAction | null = first ? {
    kind: "href",
    label: grouped ? "Ouvrir la revue" : `Revoir ${first.name}`,
    href: takeoffReviewHref({ projectId, jobId: first.jobId, versionId: jobs.get(first.jobId)?.estimateVersionId ?? null }),
  } : null;

  switch (request.state) {
    case "evaluating":
      return {
        title: "Métré en préparation",
        description: "Le Mac autorisé vérifie le dossier avant la lecture des plans.",
        action: null,
      };
    case "not_eligible":
    case "blocked":
      return {
        title: viewerLaunchAction(null, false, request.state, request.reason?.code ?? null) === "wait" ? "Métré en attente" : "Métré non démarré",
        description: request.reason?.message ?? "Le métré n’a pas encore démarré.",
        action: null,
      };
    case "admitted":
      if (grouped) {
        return review
          ? { title: "Vérifier le métré proposé", description: covered, action: review }
          : { title: "Analyse en cours", description: LEAVE_PAGE, action: null };
      }
      if (review) return { title: "Premiers plans prêts à revoir", description: covered, action: review };
      return { title: "Analyse en cours", description: `${lead}${LEAVE_PAGE}`, action: null };
    case "closed": {
      if (review) return { title: "Vérifier le métré proposé", description: covered, action: review };
      if (readable.length > 0) {
        // Only what this member can establish: the plans they review are sent; the others are out of their reach.
        return readable.length === (request.units?.coverage.succeeded ?? 0)
          ? { title: "Métré reporté au devis", description: null, action: launchAgain }
          : { title: "Plans lus", description: `${lead}Les plans que vous pouvez revoir sont au devis ; les autres ne sont pas accessibles avec votre profil.`, action: launchAgain };
      }
      // Read plans whose analyses this member does not read: said as such, never as plans that could not be read.
      if ((request.units?.coverage.succeeded ?? 0) > 0) {
        return { title: "Plans lus", description: `${lead}La revue n’est pas accessible avec votre profil.`, action: null };
      }
      // Nothing read: each plan says why, and a new analysis is offered only when a plan's decision offers it to this member.
      const offersNew = request.jobs.some((job) => job.resume?.action === "new_analysis");
      return {
        title: request.outcome === "canceled" ? "Analyse arrêtée" : "Aucun plan n’a pu être lu",
        description: covered,
        action: offersNew ? launchAgain : null,
      };
    }
  }
}
