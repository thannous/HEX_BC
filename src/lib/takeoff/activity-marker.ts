/**
 * The takeoff activity marker of an affaire (GET /api/takeoff/activity-center/marker): a digest that moves whenever a
 * launch request or an analysis of the affaire moves by itself, and the pace at which it can move. The takeoff screens
 * of the affaire read their own answers again only when it moved.
 */
export const TAKEOFF_ACTIVITY_MARKER_PATH = "/api/takeoff/activity-center/marker";

/** reading: a plan is read or queued; waiting: the Mac, an admission, a closure, a provider or a retry is awaited. */
export type TakeoffActivityPace = "reading" | "waiting" | null;

export type TakeoffActivityMarkerAnswer = {
  marker: string | null;
  pace: TakeoffActivityPace;
  viewer: { tenantId: string; userId: string };
};

/** While a plan is read: a change shows within this delay plus the reads, under the 10 s the members are promised. */
export const TAKEOFF_ACTIVITY_READING_MS = 8_000;
/** While only the Mac, an admission, a closure, a provider or a retry is awaited: as the activity's former slow pace. */
export const TAKEOFF_ACTIVITY_WAITING_MS = 30_000;
/**
 * What the marker does not cover (the dossier, the brief, the flags, the rights on each plan) is read again when the
 * member comes back to the tab at most this often, and at once after their own gestures.
 */
export const TAKEOFF_ACTIVITY_FOCUS_REFRESH_MS = 5 * 60_000;
