import { describe, expect, it } from "vitest";
import { levenshteinDistance } from "@/lib/text/fuzzy-compare";
import { labelCounts, mayMatchLabels, prepareLabelDistance } from "./label-distance";

describe("prepared label distances", () => {
  it("counts repeated missing characters, net insertions and low-bit collisions conservatively", () => {
    expect(mayMatchLabels(labelCounts("aa"), labelCounts("xxxx"), 3)).toBe(false);
    expect(mayMatchLabels(labelCounts("aa"), labelCounts("xxxx"), 4)).toBe(true);
    expect(mayMatchLabels(labelCounts("p0"), labelCounts("00"), 0)).toBe(true);
    expect(mayMatchLabels(labelCounts("aa"), labelCounts("xx"), 2)).toBe(true);
  });

  it("agrees with unbounded Levenshtein around both sign bits and the carry between words", () => {
    let seed = 703;
    function word(length: number) {
      return Array.from({ length }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return "abc 012"[seed % 7];
      }).join("");
    }

    for (const n of [0, 1, 16, 30, 31, 32, 33, 34, 62, 63, 64, 65, 80]) {
      for (const pattern of [word(n), "a".repeat(n), "é".repeat(n)]) {
        const distance = prepareLabelDistance(pattern);
        for (const text of [
          "", pattern, pattern + "b", "b" + pattern, pattern.slice(1), word(n), word(n + 23),
          pattern.slice(0, 31) + "b" + pattern.slice(32), pattern.slice(0, 32) + "Ø" + pattern.slice(32),
        ]) {
          const exact = levenshteinDistance(pattern, text);
          expect(mayMatchLabels(labelCounts(pattern), labelCounts(text), exact)).toBe(true);
          for (const limit of [0, Math.max(0, exact - 2), exact, exact + 1]) {
            expect(distance(text, limit)).toBe(Math.min(exact, limit + 1));
          }
        }
      }
    }
  });
});
