import "server-only";

import { ZodError } from "zod";
import { ApiError } from "@/lib/http/api-response";
import { reportUnexpectedError } from "@/lib/observability/unexpected-errors";
import { TakeoffError } from "@/lib/takeoff/errors";
import { TakeoffPreparationNotReadyError } from "@/lib/takeoff/preparation";
import type { SafeTakeoffActionResult, TakeoffActionFailure } from "@/lib/takeoff/action-result";
import { TAKEOFF_PAYMENT_SETTINGS_CHANGED } from "@/lib/takeoff/payment-choice";

const DEFAULT_FAILURE_MESSAGE = "Impossible de terminer cette étape. Rechargez la préparation pour retrouver les réponses enregistrées, puis réessayez.";

export function takeoffPaymentRefusal(error: unknown) {
  if (!(error instanceof ApiError) || error.code !== TAKEOFF_PAYMENT_SETTINGS_CHANGED) return null;
  return { status: error.status, code: error.code, message: error.message, retryable: false, reloadSettings: true } as const;
}

function expectedFailure(error: unknown, failureMessage: string): TakeoffActionFailure {
  const paymentRefusal = takeoffPaymentRefusal(error);
  if (paymentRefusal) return paymentRefusal;
  const details = error instanceof TakeoffError ? error.details : null;
  if (details && typeof details === "object" && "reason" in details && details.reason === "TAKEOFF_FLAG_INVALID" &&
      "flag" in details && (details.flag === "MERGEONE_TAKEOFF_VECTORS" || details.flag === "MERGEONE_TAKEOFF_RULES")) {
    return { status: 503, code: "TAKEOFF_FLAG_INVALID",
      message: `Configuration du métré invalide : ${details.flag} doit valoir 0 ou 1.`, retryable: false };
  }
  if (error instanceof TakeoffError && error.status === 503 &&
      typeof error.details === "object" && error.details !== null &&
      "reason" in error.details && error.details.reason === "PREPARATION_SCHEMA_REQUIRED") {
    return { status: 503, code: "TAKEOFF_PREPARATION_SCHEMA_REQUIRED",
      message: "La préparation du métré nécessite la mise à jour de la base de données. Contactez l'administrateur.", retryable: false };
  }
  if (error instanceof TakeoffPreparationNotReadyError) {
    return { status: 422, code: "TAKEOFF_PREPARATION_INCOMPLETE", message: error.message, retryable: false };
  }
  if (error instanceof ApiError && error.status < 500) {
    return {
      status: error.status, code: error.code,
      message: error.status === 401 ? "Votre session a expiré. Reconnectez-vous pour retrouver la préparation." : error.message,
      retryable: error instanceof TakeoffError ? error.retryable : false,
    };
  }
  if (error instanceof ZodError) {
    return { status: 400, code: "VALIDATION_ERROR", message: "La demande est invalide. Vérifiez les champs de la préparation avant de continuer.", retryable: false };
  }
  reportUnexpectedError(error, "Unexpected takeoff action error");
  return { status: 503, code: "TAKEOFF_ACTION_UNAVAILABLE", message: failureMessage, retryable: true };
}

/** Public error contract: no stack, SQL details, credentials or arbitrary exception text. */
export async function runSafeTakeoffAction<T>(
  operation: () => Promise<T>,
  failureMessage = DEFAULT_FAILURE_MESSAGE
): Promise<SafeTakeoffActionResult<T>> {
  try {
    return { ok: true, data: await operation() };
  } catch (error) {
    return { ok: false, error: expectedFailure(error, failureMessage) };
  }
}
