import type { ItemDetailQueuePage } from "./item-detail";
import type { TakeoffItemAnswerOutcome } from "./item-answers";

export type AnalysisReviewEvidence = {
  outcome: TakeoffItemAnswerOutcome;
  quantity: { value: number; unit: string } | null;
  reference: { value: number; unit: string | null } | null;
  reason: string | null;
  pages: number[];
  observations: Array<{ id: string; page: number; evidence: string; method: string }>;
};

export type AnalysisReviewPage = ItemDetailQueuePage & {
  evidence: Record<string, AnalysisReviewEvidence>;
  withdrawnCount: number;
  notFoundCount: number;
  firstNotFoundItemId: string | null;
  firstFoundItemId: string | null;
};

export type AnalysisReview = {
  jobId: string;
  requestId?: string;
  planKey: string;
  planName: string | null;
  at: string;
  listSource: string | null;
  listRevision: number | null;
  method: string | null;
  versionId: string | null;
  initial: AnalysisReviewPage;
};
