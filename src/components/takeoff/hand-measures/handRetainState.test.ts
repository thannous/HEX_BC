import { describe, expect, it, vi } from "vitest";

import { flaggedSentence, type SharedBandExclusion } from "@/lib/takeoff/shared-bands/bands";

import type { HandMeasuresContextValue } from "./handMeasuresContext";
import { handRetainState } from "./handRetainState";

// The poste's surfaces on a fictional plan: 40 m² once the bands left out what another sheet counts.
function hand(excluded: SharedBandExclusion | null, onRetain = vi.fn()) {
  return {
    unit: "m²", frozen: false, settling: false, measuredPages: [1],
    total: { measure: "surface", total: 40, counted: 2, leftOut: 0, provenances: [], mixed: false, note: null },
    excluded,
    retain: { refusal: null, entry: null, affaireEntry: false, onRetain },
  } as unknown as HandMeasuresContextValue;
}

describe("handRetainState with shared bands", () => {
  it("refuses « Retenir » while a surface's part in a band cannot be told exactly", () => {
    const state = handRetainState(hand({ measure: "surface", excluded: 10, traces: [], flagged: 1, countedOn: ["Z1"] }));
    expect(state).toEqual({ kind: "blocked", sentence: flaggedSentence(1) });
  });

  it("offers the net total, the bands' sentence in its note", () => {
    const onRetain = vi.fn();
    const state = handRetainState(hand({ measure: "surface", excluded: 10, traces: [], flagged: 0, countedOn: ["Z1"] }, onRetain));
    expect(state.kind).toBe("offer");
    if (state.kind === "offer") state.open();
    expect(onRetain).toHaveBeenCalledWith(expect.objectContaining({ quantity: "40,00",
      note: expect.stringMatching(/10,00 m² exclus : bande commune comptée sur Z1\.$/) }));
  });
});
