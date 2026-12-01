const SENDING_REFRESH_MS = 30_000;

/**
 * The estimate list reads itself again on focus, on reconnection and after the member's own changes. An estimate
 * being sent leaves "sending" without the member, so the list also reads itself on a timer while one is listed.
 */
export function estimateListRefreshInterval(estimates: ReadonlyArray<{ status: string }> | undefined) {
  return estimates?.some(({ status }) => status === "sending") ? SENDING_REFRESH_MS : 0;
}
