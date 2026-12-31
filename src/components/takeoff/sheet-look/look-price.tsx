"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, type RefObject } from "react";

import { userErrorMessage } from "@/lib/http/user-error-message";
import { euroInputFromCents } from "@/lib/money";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { SHEET_LOOK_FAILURES, type SheetLookView } from "@/lib/takeoff/sheet-look/contracts";

/** What the two screens that pay Claude for a look at a sheet share: the card of a sheet, and the check of a measured drawing. */

/** How long the amount stays on screen before a press pays: an impatient second press comes sooner, a person who read it later. */
const READ_MS = 800;

export const PROFILE = "/dashboard/profile#section-cle-api-claude";
export const isRunning = (look?: Pick<SheetLookView, "state">) => look?.state === "preparing" || look?.state === "sent";
export const isClosed = (error: unknown) => isTakeoffApiError(error) && error.status === 404;
/** Refused, the prices shown no longer hold. Without an answer, they still do. */
export const isRefused = (error: unknown) => isTakeoffApiError(error) && error.status >= 400 && error.status < 500;
export const sentence = (error: unknown) => userErrorMessage(error, "La réponse n'est pas arrivée : réessayez.");
export const euros = (cents: number) => `${euroInputFromCents(cents)}\u00a0€`;
/** The amount as it is read before the press that pays. */
export const amountText = (estimateEuroCents: number, ceilingEuroCents: number) => `Environ ${euros(estimateEuroCents)}, ${euros(ceilingEuroCents)} au plus.`;
/** Why a look brought nothing, with what it cost when that is known. */
export const failureText = ({ failure, costEuroCents }: Pick<SheetLookView, "failure" | "costEuroCents">) =>
  SHEET_LOOK_FAILURES[failure ?? "FAILED"].replace(/\.$/, costEuroCents ? ` (${euros(costEuroCents)}).` : ".");

/** Moves the keyboard to what was waited for, never the page, unless the person went on, out of what asked (`within`): to the launch for one. */
export function moveKeyboard(within: RefObject<HTMLElement | null>, place: RefObject<HTMLElement | null>) {
  if (document.activeElement === document.body || within.current?.contains(document.activeElement)) place.current?.focus({ preventScroll: true });
}

/** « Mon profil » leads there, in the sentence that sends to it. */
export function Said({ text }: { text: string }) {
  const [before, after] = text.split("Mon profil");
  // The hit area grows on touch, the line does not.
  return after === undefined ? text : <>{before}<Link href={PROFILE} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline underline-offset-2 pointer-coarse:py-2">
    Mon profil<span className="sr-only"> (nouvel onglet)</span></Link>{after}</>;
}

/**
 * Whether the amount was on screen long enough to be read when the button was pressed, `at`. Pressed too soon, it counts from
 * there at the latest, whatever the observer said: a member who insists is served as soon as one who waited. Read once, it stays read,
 * until what is laid out `beside` it changes: what pays may have come under a finger that was aimed at something else.
 */
export function useAmountRead(amount: string | null, place: RefObject<HTMLElement | null>, beside?: unknown) {
  /** Since when it is on screen: Infinity while it is not, -Infinity once read. */
  const since = useRef(Infinity);
  const isRead = useCallback((shown: boolean, at = Infinity) => {
    // A press handled late, the page being busy, is no older for it.
    const now = performance.now(), read = Math.min(at, now) - since.current >= READ_MS;
    since.current = read ? -Infinity : shown ? Math.min(since.current, now) : Infinity;
    return read;
  }, []);
  useEffect(() => {
    since.current = Infinity;
    if (!amount || !place.current) return;
    // Behind the bar along the bottom edge, it is not on screen.
    const bar = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) || 0;
    // Three quarters of its line hold all its text.
    const observer = new IntersectionObserver((entries) => isRead(entries.at(-1)!.intersectionRatio >= 0.75), { threshold: 0.75, rootMargin: `0px 0px -${bar}px` });
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [amount, place, beside, isRead]);
  return isRead;
}
