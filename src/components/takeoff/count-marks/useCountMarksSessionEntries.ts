"use client";

import { useCallback, type RefObject } from "react";

import type { Loaded } from "@/components/takeoff/count-marks/countMarksReads";
import {
  draftDistinct,
  draftSameAs,
  draftWithout,
  emptyCountMarkDraft,
  isDraftMarkId,
  type CountMarkDraft,
} from "@/lib/takeoff/count-marks-view";

import {
  newKey,
  UNDECIDED_STATES,
  type CountMarksRefusedQuestion,
  type Session,
  type UpdateCountMarkDraft,
} from "./countMarksContext";
import { IN_FLIGHT_NOTICE } from "./countMarksNotices";

/**
 * What the member does to the gestures already in the session: one undone (its page's verification with it when the
 * page is undecided again), one said distinct, the word on a gesture a save was refused for, all of them discarded.
 */
export function useCountMarksSessionEntries({ answerId, current, refusedQuestion, setRefusedQuestion, setAskWords,
  setNotice, undecidedOn, updateDraft, sessionRef, inFlightRef, savingRef }: {
  answerId: string | null;
  current: Loaded | null;
  refusedQuestion: CountMarksRefusedQuestion | null;
  setRefusedQuestion: (question: CountMarksRefusedQuestion | null) => void;
  setAskWords: (ask: boolean) => void;
  setNotice: (notice: string) => void;
  undecidedOn: (value: CountMarkDraft | null, onPage: number) => number | null;
  updateDraft: UpdateCountMarkDraft;
  /** The session as last written. */
  sessionRef: RefObject<Session | null>;
  /** The gestures being sent. */
  inFlightRef: RefObject<ReadonlySet<string>>;
  /** Whether a save is on its way. */
  savingRef: RefObject<boolean>;
}) {
  const withoutEntry = useCallback((id: string) => {
    if (inFlightRef.current.has(id)) {
      setNotice(IN_FLIGHT_NOTICE);
      return false;
    }
    // Undone, a gesture made on an undecided mark leaves it undecided again: its page's pending verification goes with
    // it (the command would refuse the whole batch), and the member is told.
    const value = sessionRef.current?.draft ?? null;
    const entry = value?.entries.find((candidate) => candidate.id === id);
    if (!entry || !value) return false;
    const verification = entry.gesture.op !== "verify"
      ? value.entries.find((candidate) => candidate.gesture.op === "verify" && candidate.page === entry.page) : undefined;
    // Only when the page really is undecided once the gesture is undone (a later gesture may still decide its mark); when
    // that cannot be told, when the undone gesture had decided an undecided mark.
    const after = verification ? draftWithout(value, id, "") : null;
    const left = after ? undecidedOn(after, entry.page) : null;
    const goes = Boolean(verification && (left !== null ? left > 0
      : entry.from !== null && UNDECIDED_STATES.includes(entry.from)));
    const undone = updateDraft((draftValue) => {
      const next = draftWithout(draftValue, id, newKey());
      return goes && verification ? draftWithout(next, verification.id, newKey()) : next;
    });
    if (undone && goes) {
      setNotice(`La déclaration de la page ${entry.page} vérifiée est retirée : un repère y redevient à décider.`);
    }
    return undone;
  }, [inFlightRef, sessionRef, setNotice, undecidedOn, updateDraft]);
  const giveDistinct = useCallback((id: string) => {
    if (inFlightRef.current.has(id)) {
      setNotice(IN_FLIGHT_NOTICE);
      return;
    }
    updateDraft((value) => draftDistinct(value, id, newKey()));
  }, [inFlightRef, setNotice, updateDraft]);

  /** The member's word on a gesture the database refused beside retained marks it named. */
  const answerRefused = useCallback((word: { object: "same"; sameAs: string } | { object: "distinct" } | "cancel") => {
    const asked = refusedQuestion;
    setRefusedQuestion(null);
    if (!asked || word === "cancel") return;
    let noted = true;
    if (word.object === "distinct") giveDistinct(asked.entryId);
    else if (isDraftMarkId(word.sameAs)) {
      // The same object as an addition of the session: the addition is withdrawn, the gesture goes as it was.
      const addition = word.sameAs.slice("draft:".length);
      noted = updateDraft((value) => draftWithout(value, addition, newKey()));
    } else if (asked.op === "retain" || asked.op === "restore") {
      noted = updateDraft((value) => draftSameAs(value, asked.entryId, word.sameAs, newKey()));
    } else {
      // An addition, a move or a reattribution onto an object already retained: the gesture is withdrawn.
      withoutEntry(asked.entryId);
    }
    if (noted) setNotice("Votre réponse est notée : enregistrez de nouveau.");
  }, [giveDistinct, refusedQuestion, setNotice, setRefusedQuestion, updateDraft, withoutEntry]);

  const discard = useCallback(() => {
    if (!answerId || !current || savingRef.current) return;
    updateDraft(() => emptyCountMarkDraft(answerId, current.view.revision, newKey()), { discard: true });
    setAskWords(false);
    setNotice("Modifications abandonnées.");
  }, [answerId, current, savingRef, setAskWords, setNotice, updateDraft]);
  return { withoutEntry, giveDistinct, answerRefused, discard };
}
