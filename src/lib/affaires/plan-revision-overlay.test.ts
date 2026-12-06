import { expect, it } from "vitest";
import { alignRevision, compareRevisionInk, revisionFrame } from "./plan-revision-overlay";

it("registers translated, rotated and scaled scans and keeps the union of both sheets", () => {
  const matrix = alignRevision({ x: 0, y: 0 }, { x: 5, y: 3 }, { x: 10, y: 0 }, { x: 5, y: 23 });
  expect(matrix).toEqual([0,2,-2,0,5,3]);
  expect(revisionFrame({width: 10, height: 10}, {width: 30, height: 15}, matrix!)).toMatchObject({width: 45, height: 23});
  expect(alignRevision({x:1,y:1},{x:1,y:1},{x:1,y:1},{x:4,y:3})).toBeNull();
});
it("reports removed, added and common ink separately on white paper", () => {
  const old = Uint8ClampedArray.from([0,0,0,255,255,255,255,255,0,0,0,255]);
  const next = Uint8ClampedArray.from([255,255,255,255,0,0,0,255,0,0,0,255]);
  const out = new Uint8ClampedArray(old.length);
  expect(compareRevisionInk(old,next,out)).toEqual({additions:1,removals:1,recolored:0});
  expect(out[0]).toBeGreaterThan(out[1]); expect(out[5]).toBeGreaterThan(out[4]);
  expect(out[8]).toBe(out[9]); expect(out[9]).toBe(out[10]);
});
it("detects a change of network colour on coincident geometry", () => {
  expect(compareRevisionInk(Uint8ClampedArray.of(255,0,0,255), Uint8ClampedArray.of(0,0,255,255),
    new Uint8ClampedArray(4))).toEqual({ additions: 0, removals: 0, recolored: 1 });
});
