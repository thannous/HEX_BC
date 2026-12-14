import { describe, expect, it } from "vitest";

import { eur, signed } from "./shared";

// toLocaleString groups thousands with a narrow no-break space and puts a no-break space before the unit.
const plain = (text: string) => text.replace(/[  ]/g, " ");

describe("Finance amounts", () => {
  it("shows both decimals as soon as an amount has cents", () => {
    expect(plain(eur(136_850))).toBe("1 368,50 €");
    expect(plain(eur(136_805))).toBe("1 368,05 €");
    expect(plain(eur(5))).toBe("0,05 €");
  });

  it("keeps whole euros short", () => {
    expect(plain(eur(136_800))).toBe("1 368 €");
    expect(plain(eur(0))).toBe("0 €");
    expect(plain(eur(-0))).toBe("0 €");
    expect(eur(null)).toBe("—");
  });

  it("keeps the typographic minus and the sign of a variation", () => {
    expect(plain(eur(-136_850))).toBe("−1 368,50 €");
    expect(plain(signed(250))).toBe("+2,50 €");
  });
});
