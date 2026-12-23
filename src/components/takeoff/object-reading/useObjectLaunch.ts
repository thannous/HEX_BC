"use client";

import { useRef, useState } from "react";

import { parseCeilingCents } from "@/lib/ai/request-ceilings";
import { euroInputFromCents } from "@/lib/money";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { launchObjectReading, previewObjectReading } from "@/lib/takeoff/object-reading/client";
import { OBJECT_READING_REFUSALS, type ObjectReadingPreview } from "@/lib/takeoff/object-reading/contracts";
import type { ObjectReadingState } from "./useObjectReading";

/** A ceiling as it is typed over the one offered: `cents` null while it cannot be used, `refusal` why. */
export function readCeiling(typed: string | null, offered: number, least: number, most: number) {
  const text = typed ?? euroInputFromCents(offered), read = parseCeilingCents(text);
  const refusal = read === null ? "Indiquez un montant en euros." : read < least ? `Au moins ${euroInputFromCents(least)} €.` : read > most ? `Au plus ${euroInputFromCents(most)} €.` : null;
  return { text, cents: refusal ? null : read, refusal };
}
export type Ceiling = ReturnType<typeof readCeiling>;

/**
 * The price of a sheet, then its launch. An intention key goes with the ceiling confirmed: the same launch sent again
 * after a lost answer is the same reading, another ceiling is another one. What was typed goes with the price it was
 * typed for. The sheet's reading is asked for again with the price, before the launch and after one that failed: another
 * tab, a colleague or a launch whose answer was lost may have started it, and a sheet is never paid twice unseen.
 */
export function useObjectLaunch(projectId: string, at: { planFileId: string; page: number }, { settle, follow }: { settle: () => Promise<number>; follow: ObjectReadingState["follow"] }) {
  const [preview, setPreview] = useState<ObjectReadingPreview | null>(null);
  const [typed, type] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<unknown>(null);
  const [busy, setBusy] = useState<"price" | "launch" | null>(null);
  const intent = useRef<{ ceiling: number; key: string } | null>(null);
  // An answer that comes once the person went back, or turned the page, is dropped.
  const asked = useRef(0);

  function leave() {
    asked.current += 1;
    intent.current = null;
    setPreview(null);
    type(null);
    setRefusal(null);
    setBusy(null);
  }

  /**
   * Of the book as it is on screen: neither before it is saved, nor once somebody else changed it. `readingId`: of a
   * reading already there, which keeps the book it was launched with.
   */
  async function price(readingId?: string) {
    leave();
    const ask = asked.current;
    setBusy("price");
    try {
      await settle();
      const [answer] = await Promise.all([previewObjectReading(projectId, { ...at, ...(readingId && { readingId }) }), follow()]);
      // Changed here meanwhile, the screen asks for the price again; a later book than the screen's own is somebody else's.
      if (answer.bookRevision > await settle()) throw new TakeoffApiError(OBJECT_READING_REFUSALS.TAKEOFF_OBJECTS_BOOK_CHANGED, 409, null, "TAKEOFF_OBJECTS_BOOK_CHANGED");
      if (ask === asked.current) setPreview(answer);
    } catch (error) {
      if (ask === asked.current) setRefusal(error);
    } finally {
      if (ask === asked.current) setBusy(null);
    }
  }

  /** `over`: the reading the price was asked over. Another one there now is shown instead, and nothing is launched. */
  async function launch(ceilingEuroCents: number, over: string | null) {
    if (!preview || busy) return;
    const ask = asked.current;
    if (intent.current?.ceiling !== ceilingEuroCents) intent.current = { ceiling: ceilingEuroCents, key: crypto.randomUUID() };
    const intentKey = intent.current.key;
    setBusy("launch");
    setRefusal(null);
    try {
      if (((await follow())?.id ?? null) !== over) return;
      await follow(await launchObjectReading(projectId, { ...at, bookRevision: preview.bookRevision, estimateEuroCents: preview.estimateEuroCents,
        expectedConnectionId: preview.connectionId, ceilingEuroCents, intentKey }));
    } catch (error) {
      if (ask === asked.current) setRefusal(error);
      void follow();
    } finally {
      if (ask === asked.current) setBusy(null);
    }
  }

  return { preview, typed, type, refusal, busy, price, launch, leave };
}
