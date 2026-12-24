import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { sheetLookFailure } from "./access-server";
import { sheetLookRefusal } from "./contracts";

/**
 * The database may have recorded a call whose response was lost: the same one is repeated, it changes nothing twice. For
 * three minutes in all: when the network goes away, an answer received and paid waits here for it to come back.
 */
const RETRY_DELAYS_MS = [0, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 30_000, 30_000, 30_000, 30_000, 30_000];
/** While a person waits for the answer. */
export const WAITED_FOR = RETRY_DELAYS_MS.slice(0, 4);

/** The one place that calls the functions of the looks. Their errors keep their code only (sheetLookFailure). */
export async function inDatabase<T>(call: () => PromiseLike<{ data: T; error: { code: string; message: string } | null }>, delays: readonly number[] = RETRY_DELAYS_MS): Promise<T> {
  let failure = { code: "", message: "" };
  for (const pause of delays) {
    if (pause > 0) await delay(pause);
    const { data, error } = await call();
    if (!error) return data;
    failure = error;
    // Its answer, not a fault: asked again, it would be the same.
    if (sheetLookRefusal(error.message)) break;
  }
  throw sheetLookFailure(failure, "La demande de fiche n’a pas pu être enregistrée. Réessayez : rien ne sera payé deux fois.");
}
