/**
 * The takeoff activity marker of an affaire (GET /api/takeoff/activity-center/marker): a digest that moves whenever a
 * launch request or an analysis of the affaire moves by itself, and the pace at which it can move. The takeoff screens
 * of the affaire read their own answers again only when it moved.
 */
export const TAKEOFF_ACTIVITY_MARKER_PATH = "/api/takeoff/activity-center/marker";

/**
 * reading: a plan is read, or queued in a queue that moves; watching: what the affaire's zone followed every 15 s (the
 * request it shows evaluated, admitted or blocked for a passing reason, an analysis outside any request still running);
 * waiting: any other open request or awaited analysis; null: nothing moves by itself (takeoffActivityPace).
 */
export type TakeoffActivityPace = "reading" | "watching" | "waiting" | null;

export type TakeoffActivityMarkerAnswer = {
  marker: string | null;
  pace: TakeoffActivityPace;
  viewer: { tenantId: string; userId: string };
};

/** While a plan is read: a change shows within this delay plus the reads, under the 10 s the members are promised. */
export const TAKEOFF_ACTIVITY_READING_MS = 8_000;
/** What the affaire's zone re-read every 15 s while it was « live »: the same delay, now for a check of the marker. */
export const TAKEOFF_ACTIVITY_WATCHING_MS = 15_000;
/** Any other open request or awaited analysis: as the activity page's former slow pace. */
export const TAKEOFF_ACTIVITY_WAITING_MS = 30_000;
/**
 * What the marker does not cover (the dossier, the brief, the flags, the rights on each plan) is read again when the
 * member comes back to the tab at most this often, and at once after their own gestures.
 */
export const TAKEOFF_ACTIVITY_FOCUS_REFRESH_MS = 5 * 60_000;
/**
 * A marker that cannot vouch for the affaire (more activity than it reads at once) still counts as a change, but a screen
 * reads its answer again for it at most this often: an affaire that busy is not read every 8 s by each screen.
 */
export const TAKEOFF_ACTIVITY_UNVOUCHED_READ_GAP_MS = 30_000;
