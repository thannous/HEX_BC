import { apiKeyErrorMessage } from "@/lib/ai/access/api-key-errors";
import type {
  TakeoffJobStatus,
  TakeoffProcessingStrategy,
  TakeoffProviderBatchState,
} from "@/lib/takeoff/types";

export const TAKEOFF_VISIBLE_JOB_STATUSES = [
  "queued",
  "processing",
  "provider_pending",
  "review_required",
  "action_required",
  "completed",
] as const;

export const TAKEOFF_IN_FLIGHT_VISIBLE_JOB_STATUSES = [
  "queued",
  "processing",
  "provider_pending",
] as const;

export type TakeoffVisibleJobStatus =
  (typeof TAKEOFF_VISIBLE_JOB_STATUSES)[number];

type ResolveTakeoffVisibleJobStatusInput = {
  status: TakeoffJobStatus | string;
  processingStrategy?: TakeoffProcessingStrategy | null;
  providerBatchState?: TakeoffProviderBatchState | null;
  exceptionCount?: number | null;
  compareSummaryUnavailable?: boolean;
};

type TakeoffVisibleJobStatusDescriptor = {
  status: TakeoffVisibleJobStatus;
  label: string;
};

const TAKEOFF_VISIBLE_JOB_STATUS_LABELS: Record<
  TakeoffVisibleJobStatus,
  string
> = {
  queued: "En file",
  processing: "En traitement",
  provider_pending: "En attente du fournisseur IA",
  review_required: "Revue requise",
  action_required: "Échec à corriger",
  completed: "Analyse terminée",
};

const PROVIDER_PENDING_STATES = new Set<TakeoffProviderBatchState>([
  "submitted",
  "pending",
  "running",
]);

const IN_FLIGHT_VISIBLE_STATUS_SET = new Set<TakeoffVisibleJobStatus>(
  TAKEOFF_IN_FLIGHT_VISIBLE_JOB_STATUSES,
);

export const REJECTED_PROVIDER_ANSWER_MESSAGE = "La réponse de l'analyse n'est pas exploitable pour ce plan et le métré peut être relancé.";

/** The rejected answer's fixed text, or nothing. Rows stored before the plain punctuation of #1848 carry « ’ ». */
export function rejectedProviderAnswerMessage(code: string | null | undefined, storedMessage: string | null | undefined) {
  return (code === "AI_SCHEMA" || code === "TAKEOFF_LEVEL_C_INVALID_SCHEMA")
    && storedMessage?.replaceAll("’", "'") === REJECTED_PROVIDER_ANSWER_MESSAGE
    ? REJECTED_PROVIDER_ANSWER_MESSAGE : undefined;
}

/**
 * Why a request paid by a personal key stopped, as its worker records it on the analysis: what happened and what to do.
 * Where a screen reads the stored message (the activity, the affaire's overview and the banner of its métrés page), it
 * shows these three texts as stored, and no other stored text.
 */
export const TAKEOFF_KEY_STOP_MESSAGES = {
  dollarCeiling: "Le plafond en dollars de cette demande avec la clé API OpenAI est atteint. Les résultats déjà enregistrés sont conservés. Pour lire ce qui manque, lancez une nouvelle demande.",
  confirmedCalls: "Les appels payants confirmés pour cette demande avec la clé API OpenAI sont tous utilisés. Les résultats déjà enregistrés sont conservés. Pour lire ce qui manque, lancez une nouvelle demande.",
  callOverBound: "Un appel a coûté plus que le montant réservé pour lui : la demande avec la clé API OpenAI est arrêtée. Les résultats déjà enregistrés sont conservés. Pour lire ce qui manque, lancez une nouvelle demande.",
} as const;

/**
 * Recorded under AI_PROVIDER by a request paid by a personal key when the key it was sealed with is no longer the one
 * this Mac reads: replaced or removed in « Accès IA », or its secret missing from this installation's Keychain (a
 * checkout whose `.private/chatgpt-local` is not the one the key was saved from). Rows already stored carry this text.
 */
export const TAKEOFF_API_CONNECTION_CHANGED =
  "La clé API OpenAI du payeur a été remplacée ou retirée. Les résultats déjà enregistrés sont conservés.";
/** What its readers are shown for it: what happened, then what to do, as TAKEOFF_KEY_STOP_MESSAGES. */
export const TAKEOFF_API_KEY_LOST_MESSAGE = "La clé API OpenAI du payeur a été remplacée ou retirée, ou ce Mac ne retrouve plus la clé "
  + "enregistrée : l'analyse s'est arrêtée. Les résultats déjà enregistrés sont conservés. Vérifiez la clé dans Mon profil › Accès IA, "
  + "enregistrez-la de nouveau si besoin, puis relancez ce plan.";

/**
 * Recorded under AI_PROVIDER by a request paid by a personal key when no exploitable result could be recorded for its
 * call (AI_KEY_RESPONSE_LOST: the connection ended, the wait ran out, the reply could not be read, or a reply « completed »
 * carried no usage). The code names no cause of size or limit (AI_KEY_OUTPUT_LIMIT is its own code), so the text states
 * only what is established and advises no split.
 */
export const TAKEOFF_API_RESPONSE_LOST_MESSAGE = "L'analyse n'a pas pu enregistrer un résultat exploitable pour ce plan. "
  + "L'appel a pu être facturé : vérifiez la consommation de votre projet OpenAI.";

/** The same on one line of a table, whose title and plan history hold the whole sentence. */
export const TAKEOFF_API_RESPONSE_LOST_SHORT = "Résultat non enregistré, appel peut-être facturé.";

/** One of the three stops of TAKEOFF_KEY_STOP_MESSAGES, compared as written: no other text, stored or not, passes. */
export function isTakeoffKeyStopMessage(message: string | null | undefined): message is string {
  return Object.values(TAKEOFF_KEY_STOP_MESSAGES).some((stop) => stop === message);
}

/**
 * The plan of a request paid by a personal key that stopped, where only its code is read and the screen knows the key
 * paid: which of its limits it reached is not said here, its plan in the activity says it.
 */
export const TAKEOFF_KEY_STOP_PLAN_FACT = "Une limite de cette demande payée avec la clé API OpenAI est atteinte : le motif est indiqué sur ce plan dans le suivi du métré.";

export const READING_RECOVERY_REFUSED = "La sauvegarde est indisponible ou les réglages ont changé. Vérifiez le plan avant de confirmer une nouvelle lecture.";
export const INCOMPLETE_CONTROL = "Contrôle indépendant incomplet. Aucune quantité validée.";
export function controlFailure(code?: string | null, message?: string | null) {
  return code === "TAKEOFF_LEVEL_C_INVALID_SCHEMA" && message === INCOMPLETE_CONTROL ? INCOMPLETE_CONTROL : undefined;
}

/** The stored message of a failed analysis that its readers are shown as written; any other gets the text of its code. */
export function storedTakeoffFailureMessage(code: string | null | undefined, storedMessage: string | null | undefined) {
  if (code === "TAKEOFF_JOB_NOT_RETRIABLE" && storedMessage === READING_RECOVERY_REFUSED) return READING_RECOVERY_REFUSED;
  const rejected = controlFailure(code, storedMessage) ?? rejectedProviderAnswerMessage(code, storedMessage);
  if (rejected) return rejected;
  if (code === "AI_PROVIDER" && storedMessage === TAKEOFF_API_CONNECTION_CHANGED) return TAKEOFF_API_KEY_LOST_MESSAGE;
  if (code === "AI_PROVIDER" && storedMessage === apiKeyErrorMessage("AI_KEY_RESPONSE_LOST")) return TAKEOFF_API_RESPONSE_LOST_MESSAGE;
  return code === "TAKEOFF_REQUEST_BUDGET_EXHAUSTED" && isTakeoffKeyStopMessage(storedMessage) ? storedMessage : undefined;
}

/** Leave the specific API limit in the plan's activity, outside dashboard summaries. */
export function progressFailureMessage(code: string | null, message?: string | null) {
  if (code === "TAKEOFF_REQUEST_BUDGET_EXHAUSTED" && isTakeoffKeyStopMessage(message)) {
    return TAKEOFF_KEY_STOP_PLAN_FACT;
  }
  return storedTakeoffFailureMessage(code, message) ?? describeTakeoffJobFailure(code);
}

// What happened, wherever a stopped analysis is shown only by its code (the affaire's overview, the notifications, the
// list): never what to do, which only the resume decision says where it is known. A new analysis stays detailed: no text
// proposes another level. The texts a key's worker records (TAKEOFF_KEY_STOP_MESSAGES) are shown where they are read, and
// say what to do: lancez une nouvelle demande.
const FAILURE_FACTS: Record<string, string> = {
  AI_PROVIDER: "Le service d'analyse n'a pas pu terminer le métré.",
  AI_RATE_LIMIT: "Le service d'analyse a refusé temporairement la demande.",
  FORBIDDEN: "L'accès nécessaire au traitement n'est plus disponible.",
  INTERNAL_ERROR: "Une erreur interne a interrompu l'analyse.",
  TAKEOFF_WORKER_NOT_STARTED: "L'analyse n'a pas pu démarrer sur le poste autorisé.",
  TAKEOFF_WORKER_HOST_SILENT: "Le poste autorisé ne s'est pas manifesté avant la fin du délai d'attente maximal : l'analyse n'a pas démarré.",
  TAKEOFF_WORKER_QUEUE_EXPIRED: "L'analyse attendait encore son tour sur le poste autorisé quand le délai d'attente maximal a expiré : elle n'a pas démarré.",
  TAKEOFF_WORKER_OUTCOME_UNKNOWN: "Le traitement a été interrompu. Son résultat est inconnu.",
  // A former level (A, B), or a method, contours or a grouped list that no reading takes together.
  TAKEOFF_LEVEL_UNSUPPORTED: "Aucun mode de lecture disponible ne correspond à cette analyse.",
  TAKEOFF_FILE_TYPE_INVALID: "Document non exploitable.",
  TAKEOFF_PDF_CORRUPTED: "Le PDF est invalide ou protégé.",
  TAKEOFF_PDF_NOT_INTERPRETABLE: "Le PDF est lisible mais reste inexploitable.",
  TAKEOFF_FILE_TOO_LARGE: "Document trop volumineux.",
  AI_SCHEMA: "Extraction incomplète sur ce document.",
  TAKEOFF_LEVEL_C_INVALID_SCHEMA: "Extraction incomplète sur ce document.",
  AI_TIMEOUT: "Délai dépassé.",
  TAKEOFF_LEVEL_C_TIMEOUT: "Délai dépassé.",
  AI_SAFETY: "Document bloqué pendant l'analyse.",
  TAKEOFF_LEVEL_C_BUDGET_EXCEEDED: "L'analyse détaillée dépasse le budget prévu.",
  TAKEOFF_REQUEST_BUDGET_EXHAUSTED: "Le budget de cette analyse était épuisé : ce plan n'a pas été lu en entier.",
  TAKEOFF_USAGE_UNRECORDED: "La consommation d'un appel de cette analyse est restée inconnue ou n'a pas pu être enregistrée : plus aucun appel payant n'est fait pour elle. Relancez les plans à lire.",
  TAKEOFF_PREPARATION_SOURCE_CHANGED: "Ce plan a changé dans le dossier après le lancement : il n'a pas été lu. Relancez-le pour lire sa version actuelle.",
};

export function getTakeoffVisibleJobStatusLabel(
  status: TakeoffVisibleJobStatus
): string {
  return TAKEOFF_VISIBLE_JOB_STATUS_LABELS[status];
}

export function isTakeoffVisibleJobInFlight(
  status: TakeoffVisibleJobStatus | null | undefined
): boolean {
  return status != null && IN_FLIGHT_VISIBLE_STATUS_SET.has(status);
}

export function canLaunchNewTakeoffAnalysis(
  status: TakeoffVisibleJobStatus | null | undefined
): boolean {
  return status == null;
}

export function resolveTakeoffVisibleJobStatus(
  input: ResolveTakeoffVisibleJobStatusInput
): TakeoffVisibleJobStatusDescriptor {
  if (input.status === "pending") {
    return { status: "queued", label: getTakeoffVisibleJobStatusLabel("queued") };
  }

  if (input.status === "processing") {
    if (
      input.processingStrategy === "batch" &&
      input.providerBatchState &&
      PROVIDER_PENDING_STATES.has(input.providerBatchState)
    ) {
      return {
        status: "provider_pending",
        label: getTakeoffVisibleJobStatusLabel("provider_pending"),
      };
    }

    return {
      status: "processing",
      label: getTakeoffVisibleJobStatusLabel("processing"),
    };
  }

  if (input.status === "completed" || input.status === "applied") {
    if (
      input.compareSummaryUnavailable ||
      (input.exceptionCount !== null &&
        input.exceptionCount !== undefined &&
        input.exceptionCount > 0)
    ) {
      return {
        status: "review_required",
        label: getTakeoffVisibleJobStatusLabel("review_required"),
      };
    }

    return {
      status: "completed",
      label: getTakeoffVisibleJobStatusLabel("completed"),
    };
  }

  if (input.status === "failed" || input.status === "canceled") {
    return {
      status: "action_required",
      label: getTakeoffVisibleJobStatusLabel("action_required"),
    };
  }

  return {
    status: "processing",
    label: getTakeoffVisibleJobStatusLabel("processing"),
  };
}

export function getTakeoffFailureReasonLabel(input: {
  errorCode?: string | null;
  fallbackMessage?: string | null;
}): string | null {
  const stored = storedTakeoffFailureMessage(input.errorCode, input.fallbackMessage);
  if (stored) return stored;
  if (input.errorCode) {
    return FAILURE_FACTS[input.errorCode] ?? null;
  }

  if (input.fallbackMessage && input.fallbackMessage.trim().length > 0) {
    return "Analyse interrompue.";
  }

  return null;
}

export function takeoffCompletionFailureReason(code: string | null | undefined) {
  return getTakeoffFailureReasonLabel({ errorCode: code })
    ?? "Le traitement n'a pas pu terminer le métré. Consultez l'activité de l'affaire.";
}

/**
 * What happened to a failed analysis, on its row and in the banner, in French: never its code, which the screen does not
 * show, and never an instruction, which the resume decision gives. An old row without a diagnostic says so; a code this
 * version does not know gets a general reason. A plan whose request a personal key paid (`paidWithKey`, where the screen
 * already knows it) and that stopped at one of its limits names none of them: its plan in the activity does.
 */
export function describeTakeoffJobFailure(code: string | null | undefined, options: { paidWithKey?: boolean } = {}) {
  if (!code) return "Échec sans code disponible.";
  if (code === "TAKEOFF_REQUEST_BUDGET_EXHAUSTED" && options.paidWithKey) return TAKEOFF_KEY_STOP_PLAN_FACT;
  return FAILURE_FACTS[code] ?? "L'analyse a été interrompue pour une raison non répertoriée.";
}
