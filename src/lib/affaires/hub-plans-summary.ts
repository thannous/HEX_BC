import type { TakeoffDocumentRecommendation } from "@/lib/takeoff/document-classifier";
import type { TakeoffVisibleJobStatus } from "@/lib/takeoff/visible-status";

export type AffaireHubPlansSummaryData = {
  planSetCount: number;
  planFileCount: number;
  totalSizeBytes: number;
  defaultPlanSetId: string | null;
  defaultPlanSetName?: string | null;
  defaultPlanSetSource?: string | null;
  defaultPlanSetFileCount?: number;
  defaultPlanSetUpdatedAt?: string | null;
  launchRecommendation?: TakeoffDocumentRecommendation | null;
  defaultPlanSetLatestJob?: {
    status: string;
    planSetId?: string | null;
    estimateVersionId?: string | null;
    createdAt?: string;
  } | null;
  latestJob: {
    jobId: string;
    status: TakeoffVisibleJobStatus;
    label: string;
    /** The version its review opens on; null for an analysis read outside any version and not carried over to one. */
    reviewVersionId: string | null;
    planSetId?: string | null;
    estimateVersionId?: string | null;
    createdAt?: string;
  } | null;
  coveragePercent: number | null;
  exceptionCount: number | null;
  openQuestionsCount: number;
  failureReasonLabel: string | null;
  /**
   * The affaire's list of items by decision once a reading finished (the takeoff table's count): how many are listed,
   * wait for a decision, and were retained (accepted or entered). Absent or null without a list.
   */
  itemDecisions?: { listed: number; pending: number; retained: number } | null;
};
