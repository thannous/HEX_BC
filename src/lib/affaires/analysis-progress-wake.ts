/** The DOM event a member's own gesture fires after it starts or changes an analysis. */
export const ANALYSIS_PROGRESS_WAKE_EVENT = "mergeone:analysis-progress-wake";

/** Makes the dashboard's analysis progress indicator read the progress at once, in this tab or the tab that polls. */
export function wakeAnalysisProgress() {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(ANALYSIS_PROGRESS_WAKE_EVENT));
}

const CONTROL_UPDATED = "mergeone:takeoff-control-updated";

export function notifyControlUpdated(jobId: string) {
  window.dispatchEvent(new CustomEvent(CONTROL_UPDATED, { detail: jobId }));
}

export function listenForControlUpdates(jobId: string, refresh: () => void) {
  const receive = (event: Event) => {
    if (event instanceof CustomEvent && event.detail === jobId) refresh();
  };
  window.addEventListener(CONTROL_UPDATED, receive);
  return () => window.removeEventListener(CONTROL_UPDATED, receive);
}
