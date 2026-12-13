import { describe, expect, it, vi } from "vitest";

import { buildTakeoffDiff, computeTakeoffSimilarityRatio } from "@/lib/takeoff/diff";
import { levenshteinDistance, normalizeCompareText } from "@/lib/text/fuzzy-compare";
import * as labels from "./label-distance";
import type { TakeoffJobItem } from "@/lib/takeoff/types";

function makeItem(
  id: string,
  designation: string,
  overrides: Partial<TakeoffJobItem> = {}
): TakeoffJobItem {
  return {
    id,
    designation,
    quantity: 1,
    unit: "u",
    confidence: 0.9,
    evidence: null,
    source_file_name: "plan-a.pdf",
    source_page: 1,
    metadata: {},
    is_excluded: false,
    exclusion_reason: null,
    is_verified: false,
    verified_at: null,
    verified_by: null,
    created_at: "2026-02-25T10:00:00.000Z",
    updated_at: "2026-02-25T10:00:00.000Z",
    ...overrides,
  };
}

describe("buildTakeoffDiff", () => {

  it("respects threshold configuration", () => {
    const baseItems = [makeItem("b-1", "Fenetre PVC")];
    const otherItems = [makeItem("o-1", "Fenetre PVD")];

    const strict = buildTakeoffDiff({
      baseItems,
      otherItems,
      threshold: 0.95,
    });

    const loose = buildTakeoffDiff({
      baseItems,
      otherItems,
      threshold: 0.7,
    });

    expect(strict.summary.unchanged + strict.summary.changed).toBe(0);
    expect(strict.summary.added).toBe(1);
    expect(strict.summary.removed).toBe(1);

    expect(loose.summary.unchanged + loose.summary.changed).toBe(1);
  });

  it("can match with secondary designation+source_page strategy", () => {
    const baseItems = [
      makeItem("b-1", "aaa", {
        source_page: 12,
      }),
    ];
    const otherItems = [
      makeItem("o-1", "bbb", {
        source_page: 12,
      }),
    ];

    const diff = buildTakeoffDiff({
      baseItems,
      otherItems,
      threshold: 0.5,
    });

    expect(diff.summary.changed + diff.summary.unchanged).toBe(1);
    const matched = diff.changed[0] ?? diff.unchanged[0];
    expect(matched?.match_strategy).toBe("designation_plus_page_fuzzy");
  });

  it("keeps one-to-one matching in collision scenarios", () => {
    const baseItems = [
      makeItem("b-1", "prise murale simple", { source_page: 1 }),
      makeItem("b-2", "prise murale double", { source_page: 2 }),
    ];

    const otherItems = [
      makeItem("o-1", "prise mural simple", { source_page: 1 }),
      makeItem("o-2", "prise mural double", { source_page: 2 }),
    ];

    const diff = buildTakeoffDiff({
      baseItems,
      otherItems,
      threshold: 0.75,
    });

    expect(diff.summary.changed + diff.summary.unchanged).toBe(2);

    const matchedIds = [
      ...diff.changed.map((entry) => entry.other_item.id),
      ...diff.unchanged.map((entry) => entry.other_item.id),
    ];

    expect(new Set(matchedIds).size).toBe(2);
  });

  it("matches exact unique labels first and keeps page and input order for duplicates", () => {
    const diff = buildTakeoffDiff({
      baseItems: [
        makeItem("b0", "Prise double", { source_page: 1 }),
        makeItem("b1", "Prise doublé", { source_page: 2 }),
        makeItem("b2", "Prise double", { source_page: 2 }),
        makeItem("b3", "Prise doublée", { source_page: 2 }),
        makeItem("b4", "---"),
      ],
      otherItems: [
        makeItem("o0", "PRISE DOUBLEE", { quantity: 3 }),
        makeItem("o1", "Prise double", { source_page: 2 }),
        makeItem("o2", "Prise double", { source_page: 2 }),
        makeItem("o3", "Prise double", { source_page: 1 }),
        makeItem("o4", "..."),
      ],
    });

    expect(diff.unchanged.map(({ base_item, other_item }) => [base_item.id, other_item.id]))
      .toEqual([["b0", "o3"], ["b1", "o1"], ["b2", "o2"]]);
    expect(diff.changed).toMatchObject([{
      base_item: { id: "b3" }, other_item: { id: "o0" },
      match_strategy: "designation_fuzzy", match_score: 1,
    }]);
    expect(diff.removed.map(entry => entry.base_item.id)).toEqual(["b4"]);
    expect(diff.added.map(entry => entry.other_item.id)).toEqual(["o4"]);
  });

  it("keeps the exhaustive order for equal scores, page ties and missing pages", () => {
    const labels = ["Prise 100", "Prise 101", "Prise 102", "Prisé 101", "Prise", "Plafond", "Plafonds", ""];
    const pages = [null, 1, 1, 2, 4, 10, 11, 42];
    let seed = 939;
    const pick = <T>(values: T[]) => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return values[(seed >>> 16) % values.length];
    };
    const lines = (prefix: string) => Array.from({ length: 11 },
      (_, i) => makeItem(prefix + i, pick(labels), { source_page: pick(pages) }));

    for (let trial = 0; trial < 80; trial++) {
      const baseItems = lines("b");
      const otherItems = lines("o");
      const threshold = pick([0.5, 0.6, 0.8, 0.85, 0.9, 0.99]);
      const reference = new Map<string, [string, string, number]>();
      const assigned = new Set<string>();
      for (const strategy of ["designation_fuzzy", "designation_plus_page_fuzzy"]) {
        const token = (item: TakeoffJobItem) => {
          const label = normalizeCompareText(item.designation);
          if (strategy === "designation_fuzzy") return label;
          return label && item.source_page !== null ? label + " p" + item.source_page : "";
        };
        const pairs = baseItems.flatMap((base, i) => otherItems.map((other, j) => {
          const a = token(base);
          const b = token(other);
          const score = a && b ? computeTakeoffSimilarityRatio(a, b) : 0;
          const distance = base.source_page === null || other.source_page === null
            ? Number.MAX_SAFE_INTEGER : Math.abs(base.source_page - other.source_page);
          return { base, other, i, j, score, distance };
        }));
        pairs.sort((a, b) => b.score - a.score || a.distance - b.distance || a.i - b.i || a.j - b.j);
        for (const { base, other, score } of pairs) {
          if (score + 1e-9 < threshold || reference.has(base.id) || assigned.has(other.id)) continue;
          reference.set(base.id, [other.id, strategy, Number(score.toFixed(4))]);
          assigned.add(other.id);
        }
      }
      const result = buildTakeoffDiff({ baseItems, otherItems, threshold });
      const matched = [...result.changed, ...result.unchanged];
      expect(matched).toHaveLength(reference.size);
      for (const entry of matched) {
        expect([entry.other_item.id, entry.match_strategy, entry.match_score]).toEqual(reference.get(entry.base_item.id));
      }
    }
  });

  it("matches repeated fuzzy labels without reading the page of every possible pair", () => {
    let reads = 0;
    function lines(label: string) {
      return Array.from({ length: 240 }, (_, i) => ({
        ...makeItem(label + i, label),
        get source_page() { reads++; return 1 + Math.floor(i / 10); },
      }));
    }
    const baseItems = lines("Vanne de réglage");
    const result = buildTakeoffDiff({ baseItems, otherItems: lines("Vannes de réglage") });
    expect(result.summary.changed).toBe(baseItems.length);
    expect(reads).toBeLessThan(20 * baseItems.length);
  });

  it.each([
    { page: null, order: [0, 1, 2, 3, 4] },
    { page: 3, order: [2, 3, 0, 1, 4] },
  ])("ranks a shared label and page $page once across target labels and repeated pages", ({ page, order }) => {
    const title = "Vanne de réglage équilibrage local ";
    const otherItems = [5, 1, 3, 3, null].map((source_page, i) =>
      makeItem("o" + i, title + (i < 2 ? "01" : "02"), { source_page }));
    const baseItems = otherItems.map((_, i) => makeItem("b" + i, title + "XX", { source_page: page }));
    const result = buildTakeoffDiff({ baseItems, otherItems });
    expect(result.changed.map(row => row.other_item.id)).toEqual(order.map(i => "o" + i));
  });

  it.each([0, 1])("shares the page index for tied target labels with a %i-page shift", shift => {
    const title = "Vanne de réglage équilibrage local ";
    const baseItems = Array.from({ length: 64 }, (_, i) =>
      makeItem("b" + i, title + String(i).padStart(4, "0"), { source_page: 2 * i + 1 }));
    const otherItems = ["AAAA", "BBBB"].flatMap(label =>
      baseItems.map((_, i) => makeItem(label + i, title + label, { source_page: 2 * i + 1 + shift })));
    // A sort per base label would process 64 × 128 queue entries. Count
    // sorted elements instead of putting a timing threshold on a CI worker.
    const sort = vi.spyOn(Array.prototype, "sort");
    try {
      const result = buildTakeoffDiff({ baseItems, otherItems });
      const work = sort.mock.contexts.reduce<number>((sum, array) => sum + (Array.isArray(array) ? array.length : 0), 0);
      expect(work).toBeLessThan(12 * baseItems.length);
      expect(result.changed.map(row => row.other_item.id)).toEqual(baseItems.map((_, i) => "AAAA" + i));
    } finally {
      sort.mockRestore();
    }
  });

  it("keeps the first eligible page when many labels share one set of target queues", () => {
    const title = "Vanne de réglage équilibrage local ";
    const baseItems = Array.from({ length: 300 }, (_, i) =>
      makeItem("b" + i, title + String(i).padStart(3, "0"), { source_page: 2 * i + 1 }));
    const otherItems = baseItems.map((_, i) => makeItem("o" + i, title + "XXX", { source_page: 2 * i + 2 }));
    const result = buildTakeoffDiff({ baseItems, otherItems });
    expect(result.changed.map(row => row.other_item.id)).toEqual(otherItems.map(row => row.id));
  });

  it("preserves the original tolerance for very long archived designations", () => {
    const label = "a".repeat(31623);
    const diff = buildTakeoffDiff({
      baseItems: [makeItem("old", label)],
      otherItems: [
        makeItem("near", label.slice(1)),
        makeItem("far", label + "a", { source_page: 2 }),
      ],
    });
    expect(diff.changed[0].other_item.id).toBe("near");
  });

  it("finds every one-edit neighbour once in input order, including repeated letters at a shared prefix", () => {
    const names = Array.from({ length: 225 }, (_, i) => "lot aa" + String(i).padStart(3, "0"));
    const bases = new Map([...names, "lot a", "lot aa", "lot ax", "lot az"].map(token => [token, true]));
    const targets = ["lot aaa", "lot aa", "lot a", ...names.map(token => token + "s"), "lot axz", "lot aza", "lot aaaa"];
    const first = labels.commonLabelPrefix(bases, targets);
    expect(first).toBe("lot a".length);
    const near = labels.oneEditLabels(bases, targets, first);
    expect(near).toBeDefined();
    for (const token of bases.keys()) {
      const expected = targets.flatMap((other, i) => levenshteinDistance(token, other, 1) <= 1 ? [i] : []);
      expect(near?.get(token) ?? []).toEqual(expected);
    }
    expect(labels.oneEditLabels(bases, targets.map(token => "autre dossier " + token), 0)).toBeUndefined();
    expect(labels.oneEditLabels(bases, [...targets, "x".repeat(97)], 0)).toBeUndefined();
  });

  it("consumes nearby revisions before the residual pass without comparing the entire product", () => {
    const baseItems = Array.from({ length: 320 }, (_, i) => makeItem("b" + i, "Armoire A repère " + i));
    const otherItems = baseItems.map((item, i) => makeItem("c" + i, item.designation.replace(" A ", " B "))).reverse();
    baseItems.push(makeItem("other", "Sortie de câble"));
    otherItems.push(makeItem("revision", "Sorties de câbles"));
    const distance = vi.spyOn(labels, "prepareLabelDistance");
    try {
      const result = buildTakeoffDiff({ baseItems, otherItems, threshold: 0.8 });
      expect(result.summary.changed).toBe(321);
      expect(result.changed.slice(0, 320).map(pair => pair.other_item.id)).toEqual(baseItems.slice(0, 320).map((_, i) => "c" + i));
      expect(result.changed.at(-1)?.other_item.id).toBe("revision");
      expect(distance.mock.calls.length).toBeLessThan(20);
    } finally {
      distance.mockRestore();
    }
  });

  it("handles larger datasets without exploding", () => {
    const baseItems: TakeoffJobItem[] = [];
    const otherItems: TakeoffJobItem[] = [];

    for (let index = 0; index < 350; index += 1) {
      baseItems.push(
        makeItem(`b-${index}`, `ligne cable ${index}`, {
          quantity: index + 1,
          source_page: (index % 30) + 1,
        })
      );

      otherItems.push(
        makeItem(`o-${index}`, `ligne câble ${index}`, {
          quantity: index + 1,
          source_page: (index % 30) + 1,
        })
      );
    }

    const startedAt = Date.now();
    const diff = buildTakeoffDiff({
      baseItems,
      otherItems,
      threshold: 0.8,
    });
    const elapsedMs = Date.now() - startedAt;

    expect(diff.summary.total_base).toBe(350);
    expect(diff.summary.total_other).toBe(350);
    expect(diff.summary.added).toBe(0);
    expect(diff.summary.removed).toBe(0);
    expect(diff.summary.changed + diff.summary.unchanged).toBe(350);
    expect(elapsedMs).toBeLessThan(5000);
  });
});
