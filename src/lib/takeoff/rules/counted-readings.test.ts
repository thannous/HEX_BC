import { describe, expect, it } from "vitest";

import { supersededLines } from "@/lib/takeoff/rules/counted-readings";
import type { RuleLine, RulePage } from "@/lib/takeoff/rules/evaluation-types";

// Which runs a send leaves out of its controls (#1673; the whole send is played in send-reread.test.ts). It fails when a
// run is left out although no other reading shows the band in its place: the estimate counts it twice and nothing says so.
// Fictional ids only.

const page = (key: string, level: string | null): RulePage => ({ key, job_id: `job-${key}`, order: 1, level, zone: "Z1",
  scale: { status: "format", reason: null }, anchors: null,
  identity: { document: { plan_file_id: "a0000000-0000-4000-8000-000000000001", content_hash: null, logical_document_id: null, file_name: null },
    page: 1 } });
const run = (key: string, network: string | null = "EF"): RuleLine => ({ id: `run-${key}`, job_id: `job-${key}`, page_key: key, designation: "Tube",
  unit: "ml", quantity: 5, is_excluded: false, frozen: false,
  inputs: { version: 1, source: "vector", kind: "network", network, material: null, dn: null, non_observable: null, model_quantity: 5 } as RuleLine["inputs"],
  geometry: { segments_m: [[6, 1, 11, 1]], polygon_m: null, length_m: 5, area_m2: null } });

describe("supersededLines", () => {
  /** The first reading, taken out by this send unless told, beside this takeoff's own reading of the page. */
  const leftOut = (own: { level: string | null; runs: RuleLine[] }, replaced = true) => [...supersededLines([run("first"), ...own.runs],
    [page("first", "R+1"), page("own", own.level)], "job-own",
    { counts: (line) => line.job_id === "job-own", replaced: new Set(replaced ? ["run-first"] : []) })];

  it("leaves out a run this send replaces, by a run drawn again or by none", () => {
    expect(leftOut({ level: "R+1", runs: [run("own")] })).toEqual(["run-first"]);
    expect(leftOut({ level: "R+1", runs: [] })).toEqual(["run-first"]);
    expect(leftOut({ level: "R+1", runs: [] }, false)).toEqual([]);
  });

  // Review of #1677, red on edcbc12: one takeoff reads two sheets again, this one without its level. Its run is compared with
  // none, and the run it replaces was the only one to show the band counted twice.
  it.each([
    ["has no level", { level: null, runs: [run("own")] }],
    ["does not name its network", { level: "R+1", runs: [run("own", null)] }],
    ["does not draw it", { level: "R+1", runs: [{ ...run("own"), geometry: null }] }],
    ["is a line in words, without a drawing", { level: "R+1", runs: [{ ...run("own"), unit: "mètre linéaire", inputs: null, geometry: null }] }],
  ])("keeps comparing the run replaced when the new reading %s", (_name, own) => {
    expect(leftOut(own)).toEqual([]);
  });
});
