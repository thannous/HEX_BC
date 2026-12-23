import {
  isAffaireIntakeDocumentNeedingReview,
} from "@/lib/affaires/intake";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import {
  AFFAIRE_REGISTER_REVALIDATION_IMPACTED_STAGE_LABELS,
  buildAffaireRegisterHubHref,
  type AffaireRegisterSummary,
} from "@/lib/affaires/register";
import type {
  AffaireHubDpgfSourceResult,
  AffaireHubFinishLineSummaryResult,
} from "@/lib/affaires/server";
import type { EstimateApprovalSummary } from "@/lib/estimates/approval-types";
import type { EstimateStructureModeSummary } from "@/lib/estimates/structure-mode";
import type { CockpitSurfaceId } from "@/lib/cockpit/suggestions";
import { takeoffDpgfExceptionsHref } from "@/lib/takeoff/review-href";
import { type AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";

export type PilotageStepStatus = "done" | "in_progress" | "blocked" | "waiting";
export type PilotageExceptionSeverity = "critical" | "warning" | "info";

export type PilotageStep = {
  key: "dossier" | "brief" | "devis" | "metre" | "validation";
  label: string;
  status: PilotageStepStatus;
  summary: string;
};

export type PilotageAction =
  | {
      kind: "href";
      label: string;
      href: string;
    }
  | {
      kind: "surface";
      label: string;
      surfaceId: CockpitSurfaceId;
    };

export type PilotageException = {
  id: string;
  title: string;
  /** One sentence, left out when the title says it all. */
  summary?: string;
  severity: PilotageExceptionSeverity;
  action: PilotageAction;
};

export type AffairePilotageWorkspace = Pick<
  AffaireIntakeWorkspace,
  "documents" | "missingPieces" | "briefDraft" | "briefOutdated" | "briefNotes"
> | null;

export type AffairePilotageCurrentVersion =
  | {
      id: string;
      status: import("@/lib/estimates/status").EstimateStatus;
      versionNumber: number;
      preliminary?: boolean;
      updatedAt?: string;
    }
  | null;

export type AffairePilotageStructureMode =
  | (Pick<
      EstimateStructureModeSummary,
      | "mode"
      | "lineCount"
      | "importedLineCount"
      | "manualLineCount"
      | "canImportLinkedDpgfIntoCurrentStructure"
      | "linkedDpgfMappedRowCount"
    > & {
      unsupportedLineCount?: number;
    })
  | null;

type ReadyToSendBlockingFlag =
  NonNullable<AffaireHubFinishLineSummaryResult>["readyToSend"]["blockingFlags"][number];

type SubmissionReadinessSnapshot =
  NonNullable<AffaireHubFinishLineSummaryResult["submissionReadiness"]>;

export function resolveSubmissionReadiness(
  finishLineSummary: AffaireHubFinishLineSummaryResult | null | undefined
): SubmissionReadinessSnapshot | null {
  if (!finishLineSummary) {
    return null;
  }

  if (finishLineSummary.submissionReadiness) {
    return finishLineSummary.submissionReadiness;
  }

  const readyToSend = finishLineSummary.readyToSend;

  return {
    status: readyToSend.status === "waiting" ? "unavailable" : readyToSend.status,
    blockers: readyToSend.blockingFlags,
    alerts: readyToSend.warningFlags,
    groups: [],
    checkedAt: readyToSend.checkedAt,
    stalePriceDays: readyToSend.stalePriceDays,
    errorMessage: readyToSend.errorMessage,
  };
}

export function isPdfFinishLineFlag(flag: ReadyToSendBlockingFlag) {
  return flag.category === "pdf" || flag.key === "no_pdf_generated";
}

export function describeSubmissionCheck(flag: { key: string; count: number; label: string }) {
  const lines = flag.count + (flag.count > 1 ? " lignes" : " ligne");
  switch (flag.key) {
    case "missing_price": return lines + " sans prix de fourniture";
    case "missing_labor_time": return lines + " sans temps de pose";
    case "no_pdf_generated": return "PDF du devis à générer";
    default: return flag.label;
  }
}

function hasValidatedDpgfMapping(dpgfSource: AffaireHubDpgfSourceResult) {
  return (
    dpgfSource !== null &&
    dpgfSource.importStatus === "completed" &&
    (dpgfSource.mappingStatus === null ||
      dpgfSource.mappingStatus === "validated" ||
      dpgfSource.mappingStatus === "applied")
  );
}

export function buildTakeoffExceptionsHref(
  projectId: string,
  plansSummary: AffaireHubPlansSummaryData
) {
  const latestJob = plansSummary.latestJob;
  if (!latestJob) {
    return `/dashboard/affaires/${projectId}/takeoff`;
  }

  return takeoffDpgfExceptionsHref({ projectId, jobId: latestJob.jobId, versionId: latestJob.reviewVersionId });
}

function countDocumentsNeedingReview(intakeWorkspace: AffairePilotageWorkspace) {
  if (!intakeWorkspace) {
    return 0;
  }

  return intakeWorkspace.documents.filter(isAffaireIntakeDocumentNeedingReview).length;
}

export function buildPilotageSteps(input: {
  intakeWorkspace: AffairePilotageWorkspace;
  dpgfSource: AffaireHubDpgfSourceResult;
  plansSummary: AffaireHubPlansSummaryData | null;
  approvalSummary: EstimateApprovalSummary | null;
  currentVersion: AffairePilotageCurrentVersion;
  lineCount: number;
  structureMode?: AffairePilotageStructureMode;
  takeoffEnabled: boolean;
}) {
  const latestJob = input.plansSummary?.latestJob ?? null;
  const takeoffCoverageAvailable =
    input.plansSummary?.coveragePercent != null &&
    input.plansSummary?.exceptionCount != null;

  let metreStep: PilotageStep;
  if (!input.takeoffEnabled) {
    metreStep = {
      key: "metre",
      label: "Métré & preuves",
      status: "waiting",
      summary: "Le métré assisté n'est pas activé pour cette affaire.",
    };
  } else if ((input.plansSummary?.planSetCount ?? 0) === 0) {
    metreStep = {
      key: "metre",
      label: "Métré & preuves",
      status: "waiting",
      summary: "Ajoutez des plans pour lancer l'analyse et comparer les quantités.",
    };
  } else if (latestJob?.status === "action_required") {
    metreStep = {
      key: "metre",
      label: "Métré & preuves",
      status: "blocked",
      summary:
        input.plansSummary?.failureReasonLabel ??
        "La dernière analyse des plans n’a pas abouti.",
    };
  } else if (latestJob?.status === "review_required") {
    const exceptionCount = input.plansSummary?.exceptionCount;
    metreStep = {
      key: "metre",
      label: "Métré & preuves",
      status: "blocked",
      summary:
        typeof exceptionCount === "number" && exceptionCount > 0
          ? `${exceptionCount} écart${exceptionCount > 1 ? "s" : ""} majeur${exceptionCount > 1 ? "s" : ""} à revoir.`
          : takeoffCoverageAvailable
            ? "La revue des métrés reste requise avant d'appliquer les quantités dans le devis."
            : "La revue des métrés reste requise, mais le résumé comparé est indisponible.",
    };
  } else if (
    latestJob &&
    (latestJob.status === "queued" ||
      latestJob.status === "processing" ||
      latestJob.status === "provider_pending")
  ) {
    metreStep = {
      key: "metre",
      label: "Métré & preuves",
      status: "in_progress",
      summary: `${latestJob.label}.`,
    };
  } else if ((input.plansSummary?.exceptionCount ?? 0) > 0) {
    metreStep = {
      key: "metre",
      label: "Métré & preuves",
      status: "blocked",
      summary: `${input.plansSummary?.exceptionCount ?? 0} écart${(input.plansSummary?.exceptionCount ?? 0) > 1 ? "s" : ""} majeur${(input.plansSummary?.exceptionCount ?? 0) > 1 ? "s" : ""} à revoir.`,
    };
  } else if (latestJob && latestJob.status === "completed") {
    const coveragePercent = input.plansSummary?.coveragePercent;
    metreStep = {
      key: "metre",
      label: "Métré & preuves",
      status: "done",
      summary:
        typeof coveragePercent === "number"
          ? `${coveragePercent} % des postes sont couverts par l'analyse.`
          : "Analyse des plans disponible dans l'affaire.",
    };
  } else {
    metreStep = {
      key: "metre",
      label: "Métré & preuves",
      status: "in_progress",
      summary: "Les plans sont synchronisés et l'analyse peut être relancée.",
    };
  }

  return [metreStep] satisfies PilotageStep[];
}

export function buildPilotageExceptions(input: {
  projectId: string;
  intakeWorkspace: AffairePilotageWorkspace;
  dpgfSource: AffaireHubDpgfSourceResult;
  plansSummary: AffaireHubPlansSummaryData | null;
  registerSummary: AffaireRegisterSummary | null;
  approvalSummary: EstimateApprovalSummary | null;
  allowSurfaceActions?: boolean;
}) {
  const exceptions: PilotageException[] = [];
  const reviewDocumentsCount = countDocumentsNeedingReview(input.intakeWorkspace);
  const allowSurfaceActions = input.allowSurfaceActions ?? true;

  if (reviewDocumentsCount > 0) {
    exceptions.push({
      id: "intake-review",
      title: `Confirmer ${reviewDocumentsCount} pièce${reviewDocumentsCount > 1 ? "s" : ""} ambigu${reviewDocumentsCount > 1 ? "es" : "e"}`,
      summary:
        "Classez les documents à revoir avant de poursuivre.",
      severity: "warning",
      action: {
        kind: "href",
        label: "Ouvrir les pièces à revoir",
        href: `/dashboard/affaires/${input.projectId}?intakeFilter=a_revoir#intake`,
      },
    });
  }

  if (!input.intakeWorkspace?.briefOutdated && input.intakeWorkspace?.briefDraft?.status === "a_confirmer" && allowSurfaceActions) {
    exceptions.push({
      id: "brief-confirm",
      title: "Confirmer le brief affaire",
      summary:
        "Relisez les hypothèses, les points de vigilance et les manques.",
      severity: "warning",
      action: {
        kind: "surface",
        label: "Ouvrir le brief",
        surfaceId: "brief-confirm",
      },
    });
  }

  if (input.dpgfSource?.importStatus === "failed") {
    exceptions.push({
      id: "dpgf-import-failed",
      title: "Corriger l'import de la DPGF",
      summary:
        "L’import de la DPGF a échoué. Relancez-le.",
      severity: "critical",
      action: {
        kind: "href",
        label: "Voir la DPGF",
        href: "#dpgf",
      },
    });
  } else if (input.dpgfSource !== null && !hasValidatedDpgfMapping(input.dpgfSource)) {
    exceptions.push({
      id: "dpgf-mapping-pending",
      title: "Finaliser la structure du devis",
      summary:
        "Les colonnes de la DPGF restent à valider.",
      severity: "warning",
      action: {
        kind: "href",
        label: "Vérifier la DPGF",
        href: "#dpgf",
      },
    });
  }

  if ((input.registerSummary?.criticalOpenCount ?? 0) > 0) {
    const count = input.registerSummary?.criticalOpenCount ?? 0;
    exceptions.push({
      id: "register-critical",
      title: `${count} point${count > 1 ? "s" : ""} critique${count > 1 ? "s" : ""} à arbitrer`,
      summary: count > 1 ? "Ces points bloquent la suite du chiffrage." : "Ce point bloque la suite du chiffrage.",
      severity: "critical",
      action: {
        kind: "href",
        label: "Ouvrir le registre",
        href: `${buildAffaireRegisterHubHref({
          projectId: input.projectId,
          status: "open",
          severity: "critical",
          focusEntryId: input.registerSummary?.openQuestionsFocusEntryId ?? null,
        })}#register`,
      },
    });
  } else if ((input.registerSummary?.revalidationRequiredCount ?? 0) > 0) {
    const count = input.registerSummary?.revalidationRequiredCount ?? 0;
    const criticalCount = input.registerSummary?.criticalRevalidationRequiredCount ?? 0;
    const revalidationStages = (input.registerSummary?.revalidationImpactedStages ?? [])
      .slice(0, 2)
      .map((stage) => AFFAIRE_REGISTER_REVALIDATION_IMPACTED_STAGE_LABELS[stage])
      .join(" + ");
    exceptions.push({
      id: "register-revalidation",
      title: `${count} revalidation${count > 1 ? "s" : ""} à relancer`,
      summary: revalidationStages
        ? `Le dossier a changé. À reprendre : ${revalidationStages.toLowerCase()}.`
        : "Le dossier a changé. Reprenez les étapes concernées.",
      severity: criticalCount > 0 ? "critical" : "warning",
      action: {
        kind: "href",
        label: "Voir les revalidations",
        href: `${buildAffaireRegisterHubHref({
          projectId: input.projectId,
          severity: criticalCount > 0 ? "critical" : null,
          revalidationRequired: true,
          focusEntryId: input.registerSummary?.revalidationFocusEntryId ?? null,
        })}#register`,
      },
    });
  } else if ((input.registerSummary?.clarifyWithClientCount ?? 0) > 0) {
    const count = input.registerSummary?.clarifyWithClientCount ?? 0;
    const criticalCount = input.registerSummary?.criticalClarifyWithClientCount ?? 0;
    exceptions.push({
      id: "register-clarify",
      title: `${count} clarification${count > 1 ? "s" : ""} client à porter`,
      summary:
        criticalCount > 0
          ? "Réponse du client attendue sur un point critique."
          : "Réponse du client attendue.",
      severity: criticalCount > 0 ? "critical" : "warning",
      action: {
        kind: "href",
        label: "Voir les clarifications client",
        href: `${buildAffaireRegisterHubHref({
          projectId: input.projectId,
          status: "clarify_with_client",
          focusEntryId: input.registerSummary?.clarifyWithClientFocusEntryId ?? null,
        })}#register`,
      },
    });
  } else if ((input.registerSummary?.openQuestionsCount ?? 0) > 0) {
    const count = input.registerSummary?.openQuestionsCount ?? 0;
    exceptions.push({
      id: "register-open",
      title: `${count} point${count > 1 ? "s" : ""} à traiter au registre`,
      severity: "warning",
      action: {
        kind: "href",
        label: "Voir le registre",
        href: `${buildAffaireRegisterHubHref({
          projectId: input.projectId,
          status: "open",
          severity: null,
          focusEntryId: input.registerSummary?.openQuestionsFocusEntryId ?? null,
        })}#register`,
      },
    });
  }

  if (input.plansSummary?.latestJob?.status === "action_required") {
    exceptions.push({
      id: "takeoff-action-required",
      // The overview does not know the member's resume decision: the activity it links to says what to do.
      title: "Analyse des plans arrêtée",
      summary:
        input.plansSummary.failureReasonLabel ??
        "La dernière analyse des plans n’a pas abouti.",
      severity: "critical",
      action: {
        kind: "href",
        label: "Voir l'analyse",
        href: `/dashboard/affaires/${input.projectId}/takeoff`,
      },
    });
  } else if (
    (input.plansSummary?.exceptionCount ?? 0) > 0 &&
    input.plansSummary?.latestJob &&
    (input.plansSummary.latestJob.status === "completed" ||
      input.plansSummary.latestJob.status === "review_required")
  ) {
    const count = input.plansSummary.exceptionCount ?? 0;
    exceptions.push({
      id: "takeoff-exceptions",
      title: `${count} écart${count > 1 ? "s" : ""} majeur${count > 1 ? "s" : ""} sur les métrés`,
      summary:
        "Revoyez les écarts avant d’appliquer les quantités.",
      severity: "critical",
      action: {
        kind: "href",
        label: "Revoir les exceptions",
        href: buildTakeoffExceptionsHref(input.projectId, input.plansSummary),
      },
    });
  } else if (input.plansSummary?.latestJob?.status === "review_required") {
    exceptions.push({
      id: "takeoff-review-required",
      title: "Revoir l'analyse des plans",
      summary:
        "Une revue est requise avant d’utiliser les métrés dans le devis.",
      severity: "warning",
      action: {
        kind: "href",
        label: "Ouvrir la revue",
        href: buildTakeoffExceptionsHref(input.projectId, input.plansSummary),
      },
    });
  } else if (
    input.plansSummary &&
    input.plansSummary.planSetCount > 0 &&
    input.plansSummary.latestJob === null &&
    allowSurfaceActions
  ) {
    exceptions.push({
      id: "takeoff-launch",
      title: "Analyse des plans",
      summary:
        "Consultez l’état de l’analyse dans Métrés.",
      severity: "info",
      action: {
        kind: "href",
        label: "Voir l'état du métré",
        href: `/dashboard/affaires/${input.projectId}/takeoff`,
      },
    });
  }

  if (input.approvalSummary?.approvalStatus === "changes_requested") {
    exceptions.push({
      id: "approval-rejected",
      title: "Corriger avant validation",
      summary:
        "La direction a demandé des ajustements avant l’envoi.",
      severity: "warning",
      action: {
        kind: "href",
        label: "Ouvrir la validation",
        href: "#approval",
      },
    });
  }

  const severityRank: Record<PilotageExceptionSeverity, number> = {
    critical: 0,
    warning: 1,
    info: 2,
  };

  return exceptions.sort((left, right) => {
    const severityDiff = severityRank[left.severity] - severityRank[right.severity];
    if (severityDiff !== 0) {
      return severityDiff;
    }

    return left.title.localeCompare(right.title, "fr");
  });
}
