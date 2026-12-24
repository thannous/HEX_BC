import useSWR from "swr";

import { fetchReviewQuestions } from "@/lib/takeoff/vectors/review-questions-client";

/** The questions of a takeoff, one reading of them shared by the screen's parts; null: not asked. */
export function useQuestionList(jobId: string, asked: boolean) {
  return useSWR(asked ? ["takeoff-questions", jobId] as const : null, () => fetchReviewQuestions(jobId), { shouldRetryOnError: false });
}
