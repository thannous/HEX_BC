import "server-only";

import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { databaseError } from "./launch-payer-server";

/**
 * The named refusals of the launch functions, in French, mapped once for every caller; any other error is the database's
 * (`fallback` is its message).
 */
export function launchError(error: { code?: string; message: string }, fallback: string): never {
  const refusal = (status: 403 | 404 | 409 | 422, code: TakeoffErrorCode, message: string, retryable = false) =>
    new TakeoffError({ status, code, retryable, message });
  switch (error.message) {
    case "TAKEOFF_LAUNCH_INACTIVE":
      throw refusal(409, TakeoffErrorCode.CONFLICT, "Le démarrage automatique du métré n’est pas activé.");
    case "TAKEOFF_LAUNCH_MODULE_DISABLED":
      throw refusal(403, TakeoffErrorCode.FORBIDDEN, "Le module Takeoff est désactivé pour ce tenant.");
    case "TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE":
      throw refusal(403, TakeoffErrorCode.FORBIDDEN, "Votre rôle ne permet pas de prendre en charge le métré de cette affaire.");
    case "TAKEOFF_BRIEF_CONFIRMATION_FORBIDDEN":
      throw refusal(403, TakeoffErrorCode.FORBIDDEN, "Votre rôle ne permet pas de confirmer le brief de cette affaire.");
    case "TAKEOFF_LAUNCH_REQUEST_NOT_FOUND":
      throw refusal(404, TakeoffErrorCode.NOT_FOUND, "Aucun métré n’attend sa prise en charge sur cette affaire.");
    case "TAKEOFF_LAUNCH_INTENT_CONFLICT":
      throw refusal(409, TakeoffErrorCode.CONFLICT, "Cette commande a déjà été envoyée pour une autre analyse. Rechargez les options du métré.");
    case "TAKEOFF_LAUNCH_PLAN_COPY_STALE":
      throw refusal(422, TakeoffErrorCode.VALIDATION_ERROR, "Un plan a changé pendant le lancement. Actualisez les plans à lire.");
    case "TAKEOFF_LAUNCH_PREDECESSOR_REQUIRED":
    case "TAKEOFF_LAUNCH_PREDECESSOR_INVALID":
      throw refusal(422, TakeoffErrorCode.VALIDATION_ERROR, "L’analyse à relancer n’appartient pas à cette affaire.");
    case "TAKEOFF_LAUNCH_AUTOMATIC_PENDING":
      throw refusal(409, TakeoffErrorCode.CONFLICT,
        "Le métré automatique de l’affaire peut encore démarrer : prenez-le en charge depuis l’état du métré de l’affaire.");
    case "TAKEOFF_LAUNCH_ANALYSIS_EXISTS":
      throw refusal(409, TakeoffErrorCode.CONFLICT, "L’affaire a déjà une analyse : rechargez l’affaire pour relancer celle qu’elle montre.");
    case "TAKEOFF_JOB_ADMISSION_LIMIT":
      throw refusal(409, TakeoffErrorCode.TAKEOFF_JOB_ADMISSION_LIMIT,
        "Trop d'analyses takeoff en cours ou créées récemment. Réessayez plus tard.", true);
    case "TAKEOFF_LAUNCH_STOP_GROUPED":
      throw refusal(422, TakeoffErrorCode.VALIDATION_ERROR,
        "Cette analyse lit tous ses plans en une fois : annulez-la depuis son suivi plutôt que d’arrêter ses plans un par un.");
    // Lot 4: the list of items changed while the command was sealed (once the second order is activated).
    case "TAKEOFF_LAUNCH_DOSSIER_CHANGED":
      throw refusal(409, TakeoffErrorCode.CONFLICT, "La liste des postes a changé pendant la relance : relancez l’analyse.");
    // Lot 4: a plan read against the list must have its page count known at the seal, before any call is paid.
    case "TAKEOFF_LAUNCH_PLAN_PAGES_UNKNOWN":
      throw refusal(422, TakeoffErrorCode.VALIDATION_ERROR,
        "Le nombre de pages d’un plan n’a pas pu être lu : vérifiez que son PDF s’ouvre, puis relancez la lecture contre la liste des postes.");
  }
  // Two operations of one affaire that crossed in the database and were rolled back (a deadlock, a serialization
  // failure): nothing was recorded, the same command may be sent again.
  if (error.code === "40P01" || error.code === "40001") {
    throw new TakeoffError({ status: 503, code: TakeoffErrorCode.CONFLICT, retryable: true,
      message: "Le métré de l’affaire est occupé par une autre opération. Réessayez dans un instant." });
  }
  databaseError(error, fallback);
}
