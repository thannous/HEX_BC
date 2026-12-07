"use client";

import { useCallback } from "react";

import type { Loaded } from "@/components/takeoff/count-marks/countMarksReads";
import { TAKEOFF_COUNT_MARK_EDIT_REFUSALS } from "@/lib/takeoff/count-marks";
import { draftVerify, type CountMarkDraft, type CountMarkShown, type CountMarkShownState } from "@/lib/takeoff/count-marks-view";

import { newKey, UNDECIDED_STATES, type CountMarksPlanFrame, type UpdateCountMarkDraft } from "./countMarksContext";
import { PAGE_NOT_DRAWN_NOTICE, PAGE_NOT_SHOWN_NOTICE } from "./countMarksNotices";

/** How many marks a page leaves to decide, and the page declared verified in the session only when none is left. */
export function useCountMarksPageVerification({ current, page, draft, drawn, pointingBlocked, shown, refuseGesture,
  updateDraft, setNotice, setAnnouncement }: {
  current: Loaded | null;
  page: number;
  draft: CountMarkDraft | null;
  /** The plan's frame while it shows the page, else null. */
  drawn: CountMarksPlanFrame | null;
  pointingBlocked: string | null;
  shown: CountMarkShown[];
  refuseGesture: () => boolean;
  updateDraft: UpdateCountMarkDraft;
  setNotice: (notice: string) => void;
  setAnnouncement: (announcement: string) => void;
}) {
  /**
   * How many marks of a page the session leaves to decide, as the command will judge it: the server's count for that page
   * at the revision read (its summary lists every page of the scope), or for the page shown with all its lots read, its
   * marks; then each mark the session's gestures on that page take from its first state to its last. null when it
   * cannot be told (the page shown with lots still to read, or another page the summary does not list).
   */
  const undecidedOn = useCallback((value: CountMarkDraft | null, onPage: number): number | null => {
    if (!current) return null;
    const facts = current.view.summary.pages.find((entry) => entry.page === onPage);
    const base = facts ? facts.proposed + facts.toAttribute
      : onPage === page && !current.nextAfter ? current.marks.filter((mark) => UNDECIDED_STATES.includes(mark.state)).length : null;
    if (base === null) return null;
    const first = new Map<string, CountMarkShownState | null>();
    const last = new Map<string, CountMarkShownState>();
    for (const entry of value?.entries ?? []) {
      if (entry.page !== onPage || !entry.markId || entry.gesture.op === "verify") continue;
      if (!first.has(entry.markId)) first.set(entry.markId, entry.from);
      last.set(entry.markId, entry.to);
    }
    let left = base;
    for (const [markId, from] of first) {
      left += (UNDECIDED_STATES.includes(last.get(markId)!) ? 1 : 0) - (from !== null && UNDECIDED_STATES.includes(from) ? 1 : 0);
    }
    return left;
  }, [current, page]);

  const verifyPage = useCallback(() => {
    if (refuseGesture()) return;
    if (!drawn || pointingBlocked) {
      setNotice(pointingBlocked ?? PAGE_NOT_SHOWN_NOTICE);
      return;
    }
    // Its sheet drawn: a size known and a render still pending is not a page seen.
    if (!drawn.painted) {
      setNotice(PAGE_NOT_DRAWN_NOTICE);
      return;
    }
    // Every mark of the page counts, those beyond the lots read included (the server's count of the page).
    const left = undecidedOn(draft, page);
    if (left === null) {
      setNotice("La page a d’autres repères à lire : chargez la suite avant de la déclarer vérifiée.");
      return;
    }
    const undecided = shown.filter((mark) => mark.state === "proposed" || mark.state === "to_attribute");
    if (left > 0 || undecided.length) {
      // A removed mark restored to a proposal in this session is one of them: say so, it is not on the page as read.
      setNotice(undecided.some((mark) => mark.unsaved && draft?.entries.some((entry) => entry.markId === mark.markId
        && entry.gesture.op === "restore"))
        ? "Un repère rétabli reste à décider sur cette page : retenez-le ou retirez-le avant de la déclarer vérifiée."
        : TAKEOFF_COUNT_MARK_EDIT_REFUSALS.TAKEOFF_MARKS_UNDECIDED);
      return;
    }
    updateDraft((value) => draftVerify(value, { id: newKey(), page }, newKey()));
    setAnnouncement(`Page ${page} déclarée vérifiée, non enregistrée.`);
  }, [draft, drawn, page, pointingBlocked, refuseGesture, setAnnouncement, setNotice, shown, undecidedOn, updateDraft]);
  return { undecidedOn, verifyPage };
}
