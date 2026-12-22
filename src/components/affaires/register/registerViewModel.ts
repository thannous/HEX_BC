import { actionErrorMessage } from "@/lib/http/action-refusal";
import {
  AFFAIRE_REGISTER_REVALIDATION_CAUSE_LABELS,
  AFFAIRE_REGISTER_REVALIDATION_IMPACTED_STAGE_LABELS,
  canAffaireRegisterEntryClarifyWithClient,
  canAffaireRegisterEntryContinueWithHypothesis,
  canAffaireRegisterEntryRequestRevalidation,
  deriveAffaireRegisterBusinessImpact,
  AFFAIRE_REGISTER_ORIGIN_LABELS,
  AFFAIRE_REGISTER_SCOPE_LABELS,
  AFFAIRE_REGISTER_STATUS_LABELS,
  isAffaireRegisterEntryRevalidationRequired,
  type AffaireRegisterEntry,
  type AffaireRegisterEntryStatus,
  type AffaireRegisterSummary,
} from "@/lib/affaires/register";
import type { StateSignKind } from "@/components/ui/state-sign";

import type { PendingTransition } from "./registerTypes";

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export function getRegisterBlockingCount(summary: AffaireRegisterSummary) {
  return summary.criticalOpenCount + summary.clarifyWithClientCount +
    (summary.revalidationRequiredCount ?? 0);
}

/**
 * What a point does to the affaire, and its sign: a point that holds the remise back blocks (triangle); an assumption
 * waits for a confirmation (circle); a missing piece is followed, and a point set aside is left (dash); a handled point
 * is done (check).
 */
export function getRegisterEntryImpact(entry: AffaireRegisterEntry): {
  label: string;
  blocking: boolean;
  rank: number;
  sign: StateSignKind;
} {
  if (entry.status === "validated") return { label: "Traité", blocking: false, rank: 4, sign: "validated" };
  if (entry.status === "rejected") return { label: "Écarté", blocking: false, rank: 4, sign: "manual" };
  if (isAffaireRegisterEntryRevalidationRequired(entry)) {
    return { label: "À revalider", blocking: true, rank: 0, sign: "blocking" };
  }
  if (deriveAffaireRegisterBusinessImpact(entry).includes("blocks_submission")) {
    return { label: "Bloquant", blocking: true, rank: 1, sign: "blocking" };
  }
  if (entry.status === "clarify_with_client") {
    return { label: "Retour client", blocking: true, rank: 2, sign: "blocking" };
  }
  if (entry.code === "brief_vigilance") return { label: "À vérifier", blocking: false, rank: 3, sign: "proposed" };
  return entry.kind === "assumption"
    ? { label: "À confirmer", blocking: false, rank: 3, sign: "proposed" }
    : { label: "À suivre", blocking: false, rank: 3, sign: "manual" };
}

export type RegisterEntryWorkflowAction = {
  key: string;
  label: string;
  description: string;
  tone: "success" | "danger" | "brand" | "neutral";
  transition: PendingTransition;
};

export function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return DATE_TIME_FORMATTER.format(date);
}

export function getErrorMessage(error: unknown) {
  const fallback = "Une erreur est survenue sur le registre affaire.";
  return actionErrorMessage(error, fallback).trim() || fallback;
}

function hasAcceptedContinuationDecision(
  entry: Pick<AffaireRegisterEntry, "kind" | "status" | "continuationDecision">
) {
  return (
    entry.kind === "missing_piece" &&
    entry.status === "open" &&
    entry.continuationDecision?.status === "accepted_with_hypothesis"
  );
}

function hasRequiredRevalidation(
  entry: Pick<AffaireRegisterEntry, "status" | "revalidationRequest">
) {
  return isAffaireRegisterEntryRevalidationRequired(entry);
}

function formatRevalidationImpactedStages(entry: Pick<AffaireRegisterEntry, "revalidationRequest">) {
  const labels = (entry.revalidationRequest?.impactedStages ?? [])
    .map((stage) => AFFAIRE_REGISTER_REVALIDATION_IMPACTED_STAGE_LABELS[stage])
    .filter(Boolean);

  return labels.join(" + ");
}

function buildRevalidationNote(entry: AffaireRegisterEntry) {
  if (!hasRequiredRevalidation(entry)) {
    return null;
  }

  const cause = entry.revalidationRequest?.cause
    ? AFFAIRE_REGISTER_REVALIDATION_CAUSE_LABELS[entry.revalidationRequest.cause]
    : null;
  const impactedStages = formatRevalidationImpactedStages(entry);
  const details = [
    cause ? `Cause : ${cause}` : null,
    impactedStages ? `Étapes à revoir : ${impactedStages}` : null,
    entry.revalidationRequest?.triggerFileName
      ? `Pièce déclenchante : ${entry.revalidationRequest.triggerFileName}`
      : null,
    entry.revalidationRequest?.comment?.trim() || null,
  ]
    .filter(Boolean)
    .join(" · ");

  return details.length > 0
    ? {
        label: "Trace de revalidation",
        value: details,
      }
    : null;
}

type RegisterEntryStatusPanel = {
  title: string;
  description: string;
  note: {
    label: string;
    value: string;
  } | null;
};

export function getEntryStatusLabel(entry: AffaireRegisterEntry) {
  if (hasAcceptedContinuationDecision(entry)) {
    return "Ouverte · continuation sous hypothèse";
  }

  if (hasRequiredRevalidation(entry)) {
    return `${AFFAIRE_REGISTER_STATUS_LABELS[entry.status]} · revalidation requise`;
  }

  return AFFAIRE_REGISTER_STATUS_LABELS[entry.status];
}

export function buildDerivedSummary(
  items: AffaireRegisterEntry[]
): AffaireRegisterSummary {
  const standardWorkflowEntries = items.filter(
    (entry) => !isAffaireRegisterEntryRevalidationRequired(entry)
  );
  const openQuestionsCount = standardWorkflowEntries.filter(
    (entry) => entry.status === "open"
  ).length;
  const criticalOpenCount = standardWorkflowEntries.filter(
    (entry) => entry.status === "open" && entry.severity === "critical"
  ).length;
  const clarifyWithClientCount = standardWorkflowEntries.filter(
    (entry) => entry.status === "clarify_with_client"
  ).length;
  const criticalClarifyWithClientCount = standardWorkflowEntries.filter(
    (entry) =>
      entry.status === "clarify_with_client" && entry.severity === "critical"
  ).length;
  const openAssumptionCount = standardWorkflowEntries.filter(
    (entry) => entry.status === "open" && entry.kind === "assumption"
  ).length;
  const openMissingPieceCount = standardWorkflowEntries.filter(
    (entry) => entry.status === "open" && entry.kind === "missing_piece"
  ).length;
  const continuedWithHypothesisCount = standardWorkflowEntries.filter(
    (entry) =>
      entry.status === "open" &&
      entry.kind === "missing_piece" &&
      entry.continuationDecision?.status === "accepted_with_hypothesis"
  ).length;
  const continuedCriticalMissingPieceCount = standardWorkflowEntries.filter(
    (entry) =>
      entry.status === "open" &&
      entry.kind === "missing_piece" &&
      entry.severity === "critical" &&
      entry.continuationDecision?.status === "accepted_with_hypothesis"
  ).length;
  const revalidationRequiredEntries = items.filter(
    (entry) => isAffaireRegisterEntryRevalidationRequired(entry)
  );

  return {
    openQuestionsCount,
    criticalOpenCount,
    nonCriticalOpenCount: Math.max(openQuestionsCount - criticalOpenCount, 0),
    clarifyWithClientCount,
    criticalClarifyWithClientCount,
    openAssumptionCount,
    openMissingPieceCount,
    continuedWithHypothesisCount,
    continuedCriticalMissingPieceCount,
    revalidationRequired: revalidationRequiredEntries.length > 0,
    revalidationRequiredCount: revalidationRequiredEntries.length,
    criticalRevalidationRequiredCount: revalidationRequiredEntries.filter(
      (entry) => entry.severity === "critical"
    ).length,
    revalidationBlocksSubmission: revalidationRequiredEntries.length > 0,
  };
}

export type RegisterTransitionPrompt = {
  title: string;
  description: string;
  actionLabel: string;
  commentLabel: string;
  commentPlaceholder: string;
  impactTitle: string;
  impactItems: string[];
  /** The point's status once confirmed, and what qualifies it. */
  outcome: { label: string; note?: string };
};

export function resolveTransitionPrompt(transition: PendingTransition): RegisterTransitionPrompt {
  if (transition.kind === "continue_with_hypothesis") {
    return {
      title: "Continuer avec hypothèse",
      description:
        "Utilisez cette action pour poursuivre l'étude sans lever le manque. Le point reste ouvert et une hypothèse formelle est tracee dans le registre.",
      actionLabel: "Confirmer la continuation",
      commentLabel: "Commentaire de continuation (facultatif)",
      commentPlaceholder:
        "Ex. Budget exploratoire maintenu dans l'attente de la pièce definitive.",
      impactTitle: "Ce que cela change",
      impactItems: [
        "Le manque reste visible dans le registre et dans la readiness hub.",
        "Une hypothèse de continuation est créée ou mise à jour pour tracer la décision.",
        "Aucun hard-block n'est ajouté tant que l'affaire reste en étude.",
      ],
      outcome: { label: AFFAIRE_REGISTER_STATUS_LABELS.open, note: "Continuation sous hypothèse" },
    };
  }

  if (transition.kind === "request_revalidation") {
    return {
      title: "Demander une revalidation",
      description:
        "Utilisez cette action quand un additif ou une pièce critique reçue tardivement rouvre ce point. La revalidation reste ciblee sur les étapes declarees.",
      actionLabel: "Confirmer la revalidation",
      commentLabel: "Consigne de reprise (facultative)",
      commentPlaceholder:
        "Ex. Revoir le lot C avant remise après integration de l'additif.",
      impactTitle: "Ce que cela change",
      impactItems: [
        "Le point revient ouvert dans le registre avec une trace explicite de revalidation.",
        "La remise repasse sous blocage tant que les étapes impactees ne sont pas revues.",
        "Le dossier n'est pas reset globalement: seules les étapes cochees sont à rejouer.",
      ],
      outcome: { label: AFFAIRE_REGISTER_STATUS_LABELS.open, note: "Revalidation requise" },
    };
  }

  switch (transition.nextStatus) {
    case "validated":
      return {
        title: "Marquer ce point comme traité",
        description:
          "Utilisez ce statut quand le point est levé ou assumé de façon suffisamment claire pour poursuivre cette affaire.",
        actionLabel: "Marquer comme traité",
        commentLabel: transition.entry.scopeType === "project" ? "Décision et motif" : "Trace de résolution (facultative)",
        commentPlaceholder:
          "Ex. Hypothèse confirmée après contrôle interne ou pièce reçue et vérifiée.",
        impactTitle: "Ce que cela change",
        impactItems: [
          "Le point quitte les éléments ouverts du registre.",
          "La décision reste visible dans l'historique récent.",
        ],
        outcome: { label: AFFAIRE_REGISTER_STATUS_LABELS[transition.nextStatus] },
      };
    case "rejected":
      return {
        title: "Écarter ce point",
        description:
          "Utilisez ce statut si le point n'est pas retenu pour cette affaire et ne doit plus être suivi activement.",
        actionLabel: "Confirmer l'écart",
        commentLabel: transition.entry.scopeType === "project" ? "Motif de l’écart" : "Raison d'écart (facultative)",
        commentPlaceholder:
          "Ex. Doublon, faux positif ou sujet finalement hors périmètre.",
        impactTitle: "Ce que cela change",
        impactItems: [
          "Le point sort du traitement actif.",
          "La trace d'écart reste consultable dans l'historique.",
        ],
        outcome: { label: AFFAIRE_REGISTER_STATUS_LABELS[transition.nextStatus] },
      };
    case "clarify_with_client":
      return {
        title: "Demander un retour client",
        description:
          "Utilisez ce statut si la suite dépend d'une réponse client et doit rester visible avant remise.",
        actionLabel: "Confirmer l'attente client",
        commentLabel: "Message de suivi (facultatif)",
        commentPlaceholder:
          "Ex. Confirmation attendue sur la variante, le phasage ou la pièce manquante.",
        impactTitle: "Ce que cela change",
        impactItems: [
          "Le point remontera dans les clarifications client du registre.",
          "Il restera visible avant remise tant que la réponse manque.",
        ],
        outcome: { label: AFFAIRE_REGISTER_STATUS_LABELS[transition.nextStatus] },
      };
    case "open":
      return {
        title: "Rouvrir cette entrée",
        description:
          "Utilisez ce statut si le point doit revenir dans le traitement actif de l'affaire.",
        actionLabel: "Confirmer la réouverture",
        commentLabel: "Motif de réouverture (facultatif)",
        commentPlaceholder:
          "Ex. Un nouvel additif remet ce point en question ou la réponse reçue reste insuffisante.",
        impactTitle: "Ce que cela change",
        impactItems: [
          "Le point revient dans les éléments à traiter.",
          "La réouverture reste historisée dans le registre.",
        ],
        outcome: { label: AFFAIRE_REGISTER_STATUS_LABELS[transition.nextStatus] },
      };
  }
}

export function getEntryStatusPanel(
  entry: AffaireRegisterEntry
): RegisterEntryStatusPanel {
  if (hasAcceptedContinuationDecision(entry)) {
    return {
      title: "Continuation acceptée sous hypothèse",
      description:
        "Le manque reste ouvert pour suivi, mais l'étude peut continuer sous reserve jusqu'a confirmation avant remise.",
      note: entry.continuationDecision?.hypothesisText
        ? {
            label: "Hypothèse active",
            value: entry.continuationDecision.hypothesisText,
          }
        : entry.continuationDecision?.comment
          ? {
              label: "Trace de décision",
              value: entry.continuationDecision.comment,
            }
          : null,
    };
  }

  if (hasRequiredRevalidation(entry)) {
    return {
      title: "Revalidation requise",
      description:
        "Le point a été rouvert après evolution du dossier. Reprenez seulement les étapes impactees avant remise.",
      note: buildRevalidationNote(entry),
    };
  }

  switch (entry.status) {
    case "open":
      return {
        title: "Décision à prendre",
        description:
          "Le point reste actif. Choisissez maintenant comment le traiter.",
        note: null,
      };
    case "clarify_with_client":
      return {
        title: "En attente client",
        description:
          "Le point dépend d'un retour client. Gardez-le visible jusqu'à l'arbitrage.",
        note: null,
      };
    case "validated":
      return {
        title: "Point traité",
        description:
          "Le sujet est considéré comme résolu ou assumé pour cette affaire. Rouvrez seulement si le contexte change.",
        note: null,
      };
    case "rejected":
      return {
        title: "Point écarté",
        description:
          "Le sujet n'est pas retenu pour cette affaire. La trace d'écart reste consultable.",
        note: null,
      };
  }
}

export function getEntryStatusActions(
  entry: AffaireRegisterEntry
): RegisterEntryWorkflowAction[] {
  if (entry.status === "validated" || entry.status === "rejected") {
    const actions: RegisterEntryWorkflowAction[] = [
      {
        key: "reopen",
        label: "Rouvrir le point",
        description: "Le point redevient actif dans le registre.",
        transition: {
          kind: "status",
          entry,
          nextStatus: "open",
        },
        tone: "neutral" as const,
      },
    ];

    if (canAffaireRegisterEntryRequestRevalidation(entry)) {
      actions.push({
        key: "request_revalidation",
        label: "Demander une revalidation",
        description:
          "Rouvre ce point après additif ou pièce critique reçue tardivement.",
        transition: {
          kind: "request_revalidation",
          entry,
        },
        tone: "brand",
      });
    }

    return actions;
  }

  if (entry.status === "clarify_with_client") {
    return [
      {
        key: "resume_internal",
        label: "Reprendre en interne",
        description: "Le point revient dans les ouverts à traiter.",
        transition: {
          kind: "status",
          entry,
          nextStatus: "open",
        },
        tone: "neutral" as const,
      },
      {
        key: "validate",
        label: "Marquer comme traité",
        description: "La résolution est actée et historisée.",
        transition: {
          kind: "status",
          entry,
          nextStatus: "validated",
        },
        tone: "success" as const,
      },
      {
        key: "reject",
        label: "Écarter ce point",
        description: "Le point sort du flux actif mais reste traçable.",
        transition: {
          kind: "status",
          entry,
          nextStatus: "rejected",
        },
        tone: "danger" as const,
      },
    ];
  }

  const actions: RegisterEntryWorkflowAction[] = [
    {
      key: "validate",
      label: "Marquer comme traité",
      description: "Le point est considéré comme levé ou accepté.",
      transition: {
        kind: "status",
        entry,
        nextStatus: "validated",
      },
      tone: "success" as const,
    },
    {
      key: "reject",
      label: "Écarter ce point",
      description: "Le sujet n'est pas retenu dans ce flux et reste tracé.",
      transition: {
        kind: "status",
        entry,
        nextStatus: "rejected",
      },
      tone: "danger" as const,
    },
  ];

  if (canAffaireRegisterEntryContinueWithHypothesis(entry)) {
    actions.push({
      key: "continue_with_hypothesis",
      label: "Continuer avec hypothèse",
      description:
        "Le manque reste ouvert mais l'étude peut continuer sous reserve.",
      transition: {
        kind: "continue_with_hypothesis",
        entry,
      },
      tone: "brand",
    });
  }

  if (canAffaireRegisterEntryClarifyWithClient(entry)) {
    actions.push({
      key: "clarify_with_client",
      label: "Demander un retour client",
      description: "Le point reste visible jusqu'à la réponse attendue.",
      transition: {
        kind: "status",
        entry,
        nextStatus: "clarify_with_client",
      },
      tone: "brand" as const,
    });
  }

  return actions;
}

export function resolveStatusChangeFeedback(status: AffaireRegisterEntryStatus) {
  switch (status) {
    case "validated":
      return {
        inlineMessage:
          "Point marqué comme traité. La décision reste visible dans l'historique du registre.",
        toastTitle: "Point traité",
        toastDescription: "La résolution a été enregistrée dans le registre.",
      };
    case "rejected":
      return {
        inlineMessage:
          "Point écarté du traitement actif. La raison reste historisée dans le registre.",
        toastTitle: "Point écarté",
        toastDescription: "Le point sort du flux actif tout en restant traçable.",
      };
    case "clarify_with_client":
      return {
        inlineMessage:
          "Point passé en attente client. Il restera visible avant remise tant que la réponse manque.",
        toastTitle: "Retour client demandé",
        toastDescription: "Le point remonte désormais dans les clarifications client.",
      };
    case "open":
      return {
        inlineMessage:
          "Point rouvert. Il revient dans les éléments à traiter du registre.",
        toastTitle: "Point rouvert",
        toastDescription: "La reprise du traitement a été enregistrée.",
      };
  }
}

export function resolveTransitionFeedback(transition: PendingTransition) {
  if (transition.kind === "continue_with_hypothesis") {
    return {
      inlineMessage:
        "Continuation sous hypothèse enregistrée. Le manque reste ouvert et la trace est visible dans le registre.",
      toastTitle: "Continuation tracee",
      toastDescription:
        "Une hypothèse de continuation a été ajoutée sans masquer le point manquant.",
    };
  }

  if (transition.kind === "request_revalidation") {
    return {
      inlineMessage:
        "Revalidation demandée. Le point est rouvert avec une reprise ciblée des étapes impactées.",
      toastTitle: "Revalidation tracee",
      toastDescription:
        "La reouverture ciblee a été enregistrée sans reset global du dossier.",
    };
  }

  return resolveStatusChangeFeedback(transition.nextStatus);
}

function getEntryContextTarget(entry: AffaireRegisterEntry) {
  if (entry.scopeType === "project") {
    return entry.scopeLabel.trim().length > 0
      ? `toute l'affaire ${entry.scopeLabel}`
      : "toute l'affaire";
  }

  if (entry.scopeType === "lot") {
    return entry.scopeLabel.trim().length > 0
      ? `le lot ${entry.scopeLabel}`
      : "le lot concerné";
  }

  if (entry.scopeType === "line") {
    if (entry.scopeRef && entry.scopeLabel.trim().length > 0) {
      return `la ligne ${entry.scopeRef} · ${entry.scopeLabel}`;
    }

    return entry.scopeLabel.trim().length > 0
      ? `la ligne ${entry.scopeLabel}`
      : "la ligne concernée";
  }

  if (entry.scopeRef && entry.scopeLabel.trim().length > 0) {
    return `l'exception ${entry.scopeRef} · ${entry.scopeLabel}`;
  }

  return entry.scopeLabel.trim().length > 0
    ? `l'exception ${entry.scopeLabel}`
    : "l'exception concernée";
}

export function getEntryContextSummary(entry: AffaireRegisterEntry) {
  return `Ce point concerne ${getEntryContextTarget(entry)}.`;
}

export function getEntryContextTags(entry: AffaireRegisterEntry) {
  const tags = [
    {
      label: AFFAIRE_REGISTER_SCOPE_LABELS[entry.scopeType],
      value:
        entry.scopeRef && entry.scopeType !== "project" && entry.scopeType !== "lot"
          ? `${entry.scopeRef} · ${entry.scopeLabel}`
          : entry.scopeLabel,
    },
    {
      label: "Créé via",
      value: entry.briefMemberEdit ? "Équipe · brief" : AFFAIRE_REGISTER_ORIGIN_LABELS[entry.originKind],
    },
  ].filter((tag) => tag.value && tag.value.trim().length > 0);

  if (entry.sourceFileName) {
    tags.splice(1, 0, {
      label: "Pièce liée",
      value: entry.sourceFileName,
    });
  }

  return tags;
}
