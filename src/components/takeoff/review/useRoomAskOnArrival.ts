import { useEffect, useEffectEvent } from "react";

/** What the viewer knows of the sheet while « Mesurer une pièce » is asked for on arrival. */
export type RoomAskSheet = {
  /** The vector reading answered. */
  read: boolean;
  /** The reading failed: nothing more will come. */
  failed: boolean;
  /** The sheet takes a room: editable, a surface sheet with a usable scale, a plan that did not fail. */
  takesRoom: boolean;
  /** The plan is drawn. */
  drawn: boolean;
  /** No other task holds the plan. */
  free: boolean;
};

/**
 * The room measure the address asked for: it waits while the reading loads and the plan is drawn, arms as soon as the
 * sheet takes a room, and is dropped where it cannot (read only, no surface sheet, a plan that failed, another task
 * under way): the workshop then opens as it does without it.
 */
export function roomAskStep(asked: boolean, sheet: RoomAskSheet): "wait" | "arm" | "drop" | null {
  if (!asked) return null;
  if (!sheet.read) return sheet.failed ? "drop" : "wait";
  if (!sheet.takesRoom) return "drop";
  if (!sheet.drawn) return "wait";
  return sheet.free ? "arm" : "drop";
}

/** Ends the ask once it can be decided (`onSettled`, either way), and arms the tool when the sheet takes the room. */
export function useRoomAskOnArrival(asked: boolean, sheet: RoomAskSheet, arm: () => void, onSettled?: () => void) {
  const step = roomAskStep(asked, sheet);
  const settle = useEffectEvent((armed: boolean) => {
    onSettled?.();
    if (armed) arm();
  });
  useEffect(() => {
    if (step === "arm" || step === "drop") settle(step === "arm");
  }, [step]);
}
