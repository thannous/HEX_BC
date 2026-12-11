import { browserStorage, createPrefixedStore } from "../browser-preference-store";
import { EMPTY_SHARED_BANDS, sharedBandsStateSchema, type SharedBandsState } from "./bands";

/**
 * Where the shared bands of an affaire are kept: this browser's local storage, one entry per affaire. They are the
 * metreur's working aid on the plans of a local installation, read by the screen only: nothing is written to the
 * database, nothing reaches the estimate without the entry the member confirms (whose note names what a band left out).
 * Another browser, another profile or another address of the application does not see them. An entry that cannot be
 * read (removed by hand, an older form) reads as no band, and is never overwritten before the member changes a band.
 */

const PREFIX = "mergeone.bandes-communes.v1.";

const sharedBands = createPrefixedStore(PREFIX);
/** The last state read per affaire, by its raw text: the same text is the same object, as a store snapshot must be. */
const cache = new Map<string, { raw: string | null; state: SharedBandsState }>();

const keyOf = (projectId: string) => `${PREFIX}${projectId}`;

export function readSharedBands(projectId: string): SharedBandsState {
  let raw: string | null = null;
  try {
    raw = browserStorage()?.getItem(keyOf(projectId)) ?? null;
  } catch {
    raw = null;
  }
  const known = cache.get(projectId);
  if (known && known.raw === raw) return known.state;
  let state = EMPTY_SHARED_BANDS;
  if (raw) {
    try {
      const parsed = sharedBandsStateSchema.safeParse(JSON.parse(raw));
      if (parsed.success) state = parsed.data;
    } catch {
      state = EMPTY_SHARED_BANDS;
    }
  }
  cache.set(projectId, { raw, state });
  return state;
}

/** Writes the affaire's bands; false when the browser refuses (private window, storage full): nothing is kept then. */
export function writeSharedBands(projectId: string, change: (state: SharedBandsState) => SharedBandsState): boolean {
  const next = sharedBandsStateSchema.safeParse(change(readSharedBands(projectId)));
  if (!next.success) return false;
  const raw = JSON.stringify(next.data);
  try {
    const store = browserStorage();
    if (!store) return false;
    store.setItem(keyOf(projectId), raw);
  } catch {
    return false;
  }
  cache.set(projectId, { raw, state: next.data });
  sharedBands.notify();
  return true;
}

/** Told of every change, made here or in another tab of the same browser. */
export const subscribeSharedBands = sharedBands.subscribe;
