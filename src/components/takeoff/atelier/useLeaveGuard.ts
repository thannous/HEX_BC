"use client";

import { useCallback, useState, type RefObject } from "react";

/**
 * The atelier's one guard on its ways out (its sheets, the posts, the trail's way back, the count's switch): what is
 * under way on the screen (a trace, a scale check, a deduction, unsaved count decisions) holds a leave, and the note
 * that says so lasts as long as its cause.
 *
 * `guard` is where the part at work says whether it holds the screen: it assigns `guard.current` from a layout effect
 * each time that changes, as to a ref. `allowLeave` asks it before leaving; `held` is true from a leave it refused until
 * what held it ends (validated, cancelled, saved), so a later task never brings the note back without a new attempt.
 */
export function useLeaveGuard(): {
  guard: RefObject<(() => boolean) | null>;
  allowLeave: () => boolean;
  held: boolean;
  clear: () => void;
} {
  const [blocking, setBlocking] = useState(false);
  const [refused, setRefused] = useState(false);
  // A ref whose writes are read again: the part at work re-assigns it whenever its state changes, so the end of what
  // held a leave is seen without a new attempt. A part swapped for another clears it, then assigns it, in one commit.
  const [guard] = useState<RefObject<(() => boolean) | null>>(() => {
    let holds: (() => boolean) | null = null;
    return {
      get current() { return holds; },
      set current(next) {
        holds = next;
        setBlocking(Boolean(next?.()));
      },
    };
  });
  if (refused && !blocking) setRefused(false);
  const allowLeave = useCallback(() => {
    const blocked = Boolean(guard.current?.());
    setBlocking(blocked);
    setRefused(blocked);
    return !blocked;
  }, [guard]);
  const clear = useCallback(() => setRefused(false), []);
  return { guard, allowLeave, held: refused && blocking, clear };
}
