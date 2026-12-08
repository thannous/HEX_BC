import { describe, expect, it } from "vitest";

import { TOOLBAR_WORDS_MARGIN_PX, wordsHiddenNext } from "./useToolbarWords";

describe("the toolbar's words", () => {
  it("go as soon as they do not fit, and come back only with room to spare", () => {
    expect(wordsHiddenNext({ hidden: false, needed: 600, room: 600 })).toBe(false);
    expect(wordsHiddenNext({ hidden: false, needed: 601, room: 600 })).toBe(true);
    expect(wordsHiddenNext({ hidden: true, needed: 600, room: 600 + TOOLBAR_WORDS_MARGIN_PX - 1 })).toBe(true);
    expect(wordsHiddenNext({ hidden: true, needed: 600, room: 600 + TOOLBAR_WORDS_MARGIN_PX })).toBe(false);
  });

  it("never flip on every frame in the band where they barely fit", () => {
    let hidden = true;
    for (let frame = 0; frame < 4; frame += 1) {
      hidden = wordsHiddenNext({ hidden, needed: 600, room: 604 });
      expect(hidden).toBe(true);
    }
  });
});
