// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { sharedBandSheetKey, type SharedBand } from "./bands";
import { rectangleOutline } from "./geometry";
import { readSharedBands, subscribeSharedBands, writeSharedBands } from "./store";

// Fictional plan digests.
const Z1 = sharedBandSheetKey("a".repeat(64), 1);
const Z2 = sharedBandSheetKey("b".repeat(64), 1);

const band = (): SharedBand => ({
  id: "6f1c1c55-4b7a-4a43-9a3c-2d3c3d4e5f60",
  sides: [{ name: "Z2", key: Z2, outline: rectangleOutline({ x: 0.4, y: 0 }, { x: 0.6, y: 1 }) }, { name: "Z1", key: null, outline: null }],
  counted: 1,
  createdAt: "2026-12-09T10:00:00.000Z",
});

describe("the browser's store", () => {
  const PROJECT = "11111111-2222-4333-8444-555555555555";
  afterEach(() => window.localStorage.clear());

  it("keeps the affaire's bands and tells who listens", () => {
    let told = 0;
    const stop = subscribeSharedBands(() => { told += 1; });
    expect(readSharedBands(PROJECT).bands).toEqual([]);
    expect(writeSharedBands(PROJECT, (state) => ({ ...state, bands: [band()], sheetNames: { [Z2]: "Z2", [Z1]: "Z1" } }))).toBe(true);
    expect(readSharedBands(PROJECT).bands).toHaveLength(1);
    expect(readSharedBands(PROJECT)).toBe(readSharedBands(PROJECT));
    expect(told).toBe(1);
    stop();
  });

  it("refuses a band that names the same sheet twice, and reads an unreadable entry as none", () => {
    const same = band();
    expect(writeSharedBands(PROJECT, (state) => ({ ...state, bands: [{ ...same, sides: [same.sides[0], { ...same.sides[0], name: "Z1" }] }] }))).toBe(false);
    window.localStorage.setItem(`mergeone.bandes-communes.v1.${PROJECT}`, "{pas du json");
    expect(readSharedBands(PROJECT).bands).toEqual([]);
  });
});
