/** The DOM event a member's own gesture fires after it starts or changes an analysis. */
export const ANALYSIS_PROGRESS_WAKE_EVENT = "mergeone:analysis-progress-wake";

/** Makes the dashboard's analysis progress indicator read the progress at once, in this tab or the tab that polls. */
export function wakeAnalysisProgress() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(ANALYSIS_PROGRESS_WAKE_EVENT));
}
