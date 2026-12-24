import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { questionPageStrokesSchema, reviewQuestionsSchema, type ReviewAnswerCommand } from "@/lib/takeoff/vectors/review-questions-contracts";

// The browser's calls for « Qu'est-ce que ces traits ? ». Each address in full (object-reading/client.ts).

export const fetchReviewQuestions = (jobId: string, signal?: AbortSignal) => callTakeoffApi(
  `/api/takeoff/jobs/${encodeURIComponent(jobId)}/questions`, { method: "GET", cache: "no-store", signal },
  reviewQuestionsSchema, "Impossible de lire les questions : vérifiez votre connexion.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);

/** `pageId`: a sheet's `id` in the questions, a question's `targets[].page`. */
export const fetchQuestionStrokes = (jobId: string, pageId: string, signal?: AbortSignal) => callTakeoffApi(
  `/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages/${encodeURIComponent(pageId)}/questions`, { method: "GET", cache: "no-store", signal },
  questionPageStrokesSchema, "Impossible de lire les tracés de cette feuille : vérifiez votre connexion.", TAKEOFF_READ_REQUEST_TIMEOUT_MS);

/** The questions left once the answer is kept. Sent again after a lost answer, it changes nothing more. */
export const sendReviewAnswer = (jobId: string, command: ReviewAnswerCommand) => callTakeoffApi(
  `/api/takeoff/jobs/${encodeURIComponent(jobId)}/questions`, { method: "POST", body: JSON.stringify(command) },
  reviewQuestionsSchema, "La réponse n’est pas enregistrée.", TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
