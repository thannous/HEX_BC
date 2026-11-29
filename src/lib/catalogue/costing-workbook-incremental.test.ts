import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { readCostingWorkbookRows, readCostingWorkbookRowsIncrementally } from "./costing-workbook";
import { applyWorkbookFileEdits, costingWorkbookImportBody, workbookFileOriginalRows, type CostingWorkbookRows } from "./costing-workbook-file";
import {
  articleList,
  costingWorkbook,
  openWorkbook,
  random,
  randomChange,
  screenRows,
  type ScreenState,
} from "./costing-workbook-incremental.test-fixtures";

/**
 * Lot 7: after a correction the screen no longer reads the whole sheet again. Failure modes, written before the code.
 *  1. The incremental reading differs from a full reading of the same rows: a row kept from an older header context
 *     (a column pointed elsewhere, the layout changed), a row moved to another place, a reference read twice whose
 *     first row changed, a section count, an issue order, a supplier-reference occurrence.
 *  2. Sharing the rows a correction does not touch changes the rows sent: a value Excel displays (a zero-padded code,
 *     a size with its unit, a link) or a renamed header on its repeats is lost or overrides a correction, so the body
 *     posted differs from the one the screen posted before for the same corrections.
 *  3. A correction still copies every row (the readers then read them all again).
 */

type Reading = ReturnType<typeof readCostingWorkbookRows> | { refused: string };

function reading(read: (rows: CostingWorkbookRows) => ReturnType<typeof readCostingWorkbookRows>, rows: CostingWorkbookRows): Reading {
  try {
    return read(rows);
  } catch (error) {
    return { refused: String(error) };
  }
}

const sheets = [["costing", costingWorkbook], ["list", articleList]] as const;

describe("readCostingWorkbookRowsIncrementally", () => {
  for (const [layout, bytes] of sheets) {
    it(`reads exactly what a full reading reads, after every random change of a ${layout} sheet (1)`, async () => {
      for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
        const draw = random(seed * 7919);
        let state: ScreenState = await openWorkbook(bytes());
        for (let step = 0; step < 60; step += 1) {
          state = randomChange(state, draw);
          const { rows } = screenRows(state);
          const incremental = reading(readCostingWorkbookRowsIncrementally, rows);
          // A full reading of a deep copy: nothing of the incremental reading's cache can reach it.
          const full = reading(readCostingWorkbookRows, structuredClone(rows) as CostingWorkbookRows);
          expect(incremental, `seed ${seed}, step ${step}`).toEqual(full);
        }
      }
    });
  }

  it("gives the same result back for the same rows, and reads again only the rows a correction copied", async () => {
    const state = await openWorkbook(costingWorkbook());
    const { rows } = screenRows(state);
    const first = readCostingWorkbookRowsIncrementally(rows);
    expect(readCostingWorkbookRowsIncrementally(rows)).toBe(first);
    const corrected = screenRows({ ...state, edits: [{ row: 4, column: 4, value: "Tube fictif corrigé" }] }).rows;
    const next = readCostingWorkbookRowsIncrementally(corrected);
    // The drafts of the rows left as they were are the same objects: their rows were not read again.
    const unchanged = next.articles.filter((article) => article.row !== 4);
    expect(unchanged.every((article) => first.articles.includes(article))).toBe(true);
    expect(next.articles.find((article) => article.row === 4)?.designation).toMatch(/^Tube fictif corrigé/);
    expect(next).toEqual(readCostingWorkbookRows(structuredClone(corrected) as CostingWorkbookRows));
  });

  it("reads a row again where it moved, or where the same row stands twice (1)", () => {
    const header = ["ID", "Caractéristique", "Unité"];
    const first = ["A-1", "Tube fictif", "ml"];
    const second = ["a-1", "Tube fictif bis", ""];
    const third = ["B-2", "Coude fictif", "u"];
    for (const rows of [[header, first, second, third], [header, third, second, first], [header, first, first, second], [header, [], second, second]]) {
      expect(readCostingWorkbookRowsIncrementally(rows)).toEqual(readCostingWorkbookRows(structuredClone(rows)));
    }
  });
});

describe("the rows of a correction (lot 7)", () => {
  for (const [layout, bytes] of sheets) {
    it(`copies only the rows a correction touches on a ${layout} sheet, Excel's display and renamed headers included (3)`, async () => {
      const state = await openWorkbook(bytes());
      const { mapped, inspection } = screenRows(state);
      const headerRow = inspection.headerRow ?? 1;
      const edits = [...state.edits, { row: headerRow + 2, column: inspection.found[0].index, value: "Corrigé fictif" }];
      const next = applyWorkbookFileEdits(state.base, edits);
      const copied = next.flatMap((cells, index) => (cells === mapped[index] ? [] : [index + 1]));
      // The corrected row, and the header row when the file's usual headers were renamed at load.
      expect(copied).toEqual([...new Set(edits.map(({ row }) => row))].sort((left, right) => left - right));
      expect(copied).toContain(headerRow + 2);
      // The original rows of the journal are drawn once per header context.
      expect(workbookFileOriginalRows(state.base, edits, headerRow)).toBe(workbookFileOriginalRows(state.base, state.edits, headerRow));
    });

    it(`sends the same body from shared rows as from a file read again for the same changes, on a ${layout} sheet (2)`, async () => {
      for (const seed of [11, 12, 13]) {
        const draw = random(seed);
        let state: ScreenState = await openWorkbook(bytes());
        for (let step = 0; step < 25; step += 1) {
          state = randomChange(state, draw);
          // The same corrections on a file read again: nothing kept from earlier changes can reach these rows.
          const fresh = { ...state, base: (await openWorkbook(bytes())).base };
          expect(costingWorkbookImportBody(screenRows(state).rows, false), `seed ${seed}, step ${step}`)
            .toBe(costingWorkbookImportBody(screenRows(fresh).rows, false));
        }
      }
    });
  }

  it("sends, for the same corrections, the very bodies the screen sent before lot 7 (2)", async () => {
    // SHA-256 and length of the bodies of 30 random changes, recorded on origin/main 4fca14db1 before this change.
    const bodies: string[] = [];
    for (const [, bytes] of sheets) {
      const draw = random(2027);
      let state: ScreenState = await openWorkbook(bytes());
      for (let step = 0; step < 30; step += 1) {
        state = randomChange(state, draw);
        const body = costingWorkbookImportBody(screenRows(state).rows, false);
        bodies.push(`${createHash("sha256").update(body).digest("hex").slice(0, 16)}:${body.length}`);
      }
    }
    expect(bodies).toEqual(BODIES_BEFORE_LOT_7);
  });
});

const BODIES_BEFORE_LOT_7: readonly string[] = [
  "0f672710bf92297d:4682", "a28bf058329928f5:4684", "b4dba37ba8281295:4583", "a28bf058329928f5:4684", "a28bf058329928f5:4684",
  "83e71db0a4d1bca0:4683", "83e71db0a4d1bca0:4683", "3c04b85fd018f792:4686", "0f376c8d402f87c6:4689", "768f73936d5d1d6f:4690",
  "858c62403604f1b5:4694", "4743e13182d14f4b:4691", "274dae99a46b03e0:4487", "3de421ed49f5ea4c:4431", "dc39172e966a9bac:4272",
  "00c7dfdb164b5c42:4289", "70b2869d15654fd7:4290", "a806daca3e94aaa1:4292", "13579abcc204f3c2:4276", "432f6fa07d2e0d17:4136",
  "2b2e125b3272667d:4140", "e04d2f9c1a4da7ee:4155", "6990fc8cde9aa126:4144", "d36a20ea240b0911:4111", "222ccaa6a0fc7c93:4114",
  "f503c2bf4bd76f86:4121", "f503c2bf4bd76f86:4121", "08941f56d3a30ccd:4122", "db547992ec2d3881:4123", "db547992ec2d3881:4123",
  "d969757cc6cbca34:2521", "5a4e09cf6687621a:2523", "10f756febe8140fe:2453", "fdbd0c75f6e7bc49:2346", "5a4e09cf6687621a:2523",
  "0db481c5f5ddad7a:2528", "0db481c5f5ddad7a:2528", "bca97642257c0a72:2528", "3e3a0a281d5e9f0b:2508", "59eddcfa85a07d00:2501",
  "4d5a8034afad46ec:2503", "afe4c607fafc20b5:2510", "5aaa0df46964cd3c:2401", "4f6b6cd141c0cf5f:2371", "a00d414dbd19cd3b:2262",
  "3f7edddc06a410c4:2278", "0e461f58b94b4b0e:2265", "5e96efcd449e5737:2264", "29f4f414366c220f:2251", "ae2f03651ec2530a:2181",
  "67e6237c7fc66194:2185", "30aa139c58cdbac7:2206", "b655fcb46804c591:2194", "5e76c5afae5cce93:2201", "bd7275f606a444f0:2186",
  "cba040f805e19ada:2192", "cba040f805e19ada:2192", "666f730d4e8e1616:2179", "9e84bb4d9e291891:2189", "98f1dfa6942408f9:2174",
];
