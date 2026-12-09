import { describe, expect, it, vi } from "vitest";

import {
  addLevel, addLevelRun, boundLevelReadings, chooseLevelVariant, cleanLevelText, correctLevelAltitude, keepReadingsAsValues, levelHeight, levelStackIssues,
  mergeProposalIntoStack, moveLevel, needsLevelProposal, parseLevelAltitude, proposeLevelStack, readingsNeedingProposal, renameLevel, setLevelBuilding,
  storedLevelStack, toLevelStackPayload, type EditableLevel, type LevelSheetReading, type StoredLevel, type StoredLevelStack,
} from "@/lib/takeoff/level-stack";

const hash = (n: number) => n.toString(16).padStart(64, "0");
function sheet(n: number, options: { zone?: string | null; level?: string | null; page?: number } = {}): LevelSheetReading["sheet"] {
  return {
    source_kind: "plan_file", source_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, content_hash: hash(n),
    page: options.page ?? 1, document_name: `PLB-${n}.pdf`, plan_revision: "B", plan_file_id: `file-${n}`,
    zone: options.zone ?? null, sheet_level: options.level ?? null,
  };
}
const line = (level: string, altitude: number, nature: "fini" | "brut" = "fini", datum: string | null = "NGF") =>
  ({ level, altitude_m: altitude, altitude_nature: nature, altitude_datum: datum, text: `Niveau ${nature} ${datum ?? ""} ${level} : ${altitude}` });

/** A fictional two-zone set: SS1 brut, R+1 on zones 1 and 2, R+7 standing for the étage courant, and the roof. */
const readings: LevelSheetReading[] = [
  { sheet: sheet(1, { level: "SS1" }), candidates: [line("SS1", 28.40, "brut"), line("SS2-bis", 24.85, "fini", null)] },
  { sheet: sheet(2, { zone: "Z1", level: "R+1" }), candidates: [line("R+1", 34.35)] },
  { sheet: sheet(3, { zone: "Z2", level: "R+1" }), candidates: [line("R+1", 34.35)] },
  { sheet: sheet(4, { level: "R+7" }), candidates: [line("R+7", 52.95)] },
  { sheet: sheet(5, { level: "TOITURE" }), candidates: [] },
];

describe("proposeLevelStack", () => {
  it("merges a level printed on several sheets into one row, from the top level down", () => {
    const levels = proposeLevelStack(readings);
    expect(levels.map((level) => level.level)).toEqual(["TOITURE", "R+7", "R+1", "SS1", "SS2-bis"]);
    const first = levels.find((level) => level.level === "R+1") as EditableLevel;
    expect(first).toMatchObject({ altitude_m: 34.35, altitude_source: "reading", conflict: false });
    expect(first.plans.map((plan) => [plan.zone, plan.basis])).toEqual([["Z1", "printed"], ["Z2", "printed"]]);
  });

  it("flags a second level printed on another level's sheet, without making the sheet its own", () => {
    const half = proposeLevelStack(readings).find((level) => level.level === "SS2-bis") as EditableLevel;
    expect(half).toMatchObject({ altitude_m: 24.85, read_on: "SS1", plans: [] });
  });

  it("keeps a sheet's own level with no printed altitude as a level to complete", () => {
    expect(proposeLevelStack(readings)[0]).toMatchObject({ level: "TOITURE", altitude_m: null, altitude_source: "unknown", plans: [expect.objectContaining({ basis: "printed" })] });
  });

  it("never resolves two altitudes read for one level and nature", () => {
    const [level] = proposeLevelStack([
      { sheet: sheet(2, { zone: "Z1", level: "R+1" }), candidates: [line("R+1", 34.35)] },
      { sheet: sheet(3, { zone: "Z2", level: "R+1" }), candidates: [line("R+1", 34.40)] },
    ]);
    expect(level).toMatchObject({ conflict: true, altitude_m: null, altitude_source: "unknown" });
    expect(level.variants.map((variant) => variant.altitude_m).sort()).toEqual([34.35, 34.40]);
    expect(levelStackIssues([level])).toEqual([expect.stringContaining("R+1")]);
    const chosen = chooseLevelVariant(level, 1);
    expect(chosen).toMatchObject({ conflict: false, altitude_source: "reading" });
    expect(levelStackIssues([chosen])).toEqual([]);
  });

  it("keeps the other nature read for the same level as an alternative, not a conflict", () => {
    const [level] = proposeLevelStack([
      { sheet: sheet(2, { level: "R+1" }), candidates: [line("R+1", 34.35, "fini"), line("R+1", 34.05, "brut")] },
    ]);
    expect(level).toMatchObject({ conflict: false, altitude_m: 34.35, altitude_nature: "fini" });
    expect(level.variants).toHaveLength(2);
  });
});

describe("levelHeight", () => {
  const level = (altitude: number | null, nature: "fini" | "brut" | "unknown" = "fini", datum: string | null = "NGF") =>
    ({ altitude_m: altitude, altitude_nature: nature, altitude_datum: datum }) as EditableLevel;
  it("is the difference of two known altitudes of one datum", () => {
    expect(levelHeight(level(37.50), level(34.35))).toEqual({ value: 3.15, note: null });
  });
  it("says when the natures differ", () => {
    expect(levelHeight(level(31.2, "fini"), level(28.40, "brut"))).toEqual({ value: 2.8, note: "natures différentes (fini au-dessus, brut au-dessous)" });
  });
  it("is not shown with an unknown altitude or another datum", () => {
    expect(levelHeight(level(null), level(34.35))).toBeNull();
    expect(levelHeight(level(37.50, "fini", "IGN69"), level(34.35))).toBeNull();
  });
});

describe("editing the stack", () => {
  it("adds a run of intermediate levels the R+7 sheet stands for, in one gesture, with unknown altitudes", () => {
    const levels = proposeLevelStack(readings);
    const r7 = levels.find((level) => level.level === "R+7") as EditableLevel;
    const added = addLevelRun(levels, { building: "", from: "R+2", to: "R+6", standsFor: r7.key });
    expect(added.map((level) => level.level)).toEqual(["TOITURE", "R+7", "R+6", "R+5", "R+4", "R+3", "R+2", "R+1", "SS1", "SS2-bis"]);
    const r4 = added.find((level) => level.level === "R+4") as EditableLevel;
    expect(r4).toMatchObject({ altitude_m: null, altitude_source: "unknown" });
    expect(r4.plans).toEqual([expect.objectContaining({ basis: "stands_for", source_id: r7.plans[0].source_id })]);
    expect(() => addLevelRun(levels, { building: "", from: "R+2", to: "Mezzanine" })).toThrow();
  });

  it("turns a corrected reading into a typed value that keeps its sheet as reference", () => {
    const r1 = proposeLevelStack(readings).find((level) => level.level === "R+1") as EditableLevel;
    const corrected = correctLevelAltitude(r1, "34,40");
    expect(corrected).toMatchObject({ altitude_m: 34.40, altitude_source: "value", proof: null,
      reference: { source_kind: "plan_file", source_id: r1.proof?.source_id, page: 1, document_name: "PLB-2.pdf" } });
    expect(parseLevelAltitude("34.3512")).toBeNull();
    expect(parseLevelAltitude("-3,4")).toBe(-3.4);
  });

  it("saves ranks from the lowest level up and keeps stored ids", () => {
    const stored: StoredLevelStack = { revision: 3, levels: [
      { id: "id-r1", building: "", level: "R+1", rank: 1, altitude_m: 34.35, altitude_nature: "fini", altitude_datum: "NGF", altitude_source: "value",
        proof_source_kind: null, proof_source_id: null, proof_content_hash: null, proof_page: null, proof_text: null, proof_document_name: null, plans: [] },
      { id: "id-rdc", building: "", level: "RDC", rank: 0, altitude_m: 31.2, altitude_nature: "fini", altitude_datum: "NGF", altitude_source: "value",
        proof_source_kind: null, proof_source_id: null, proof_content_hash: null, proof_page: null, proof_text: null, proof_document_name: null, plans: [] },
    ] };
    const levels = storedLevelStack(stored);
    expect(levels.map((level) => level.level)).toEqual(["R+1", "RDC"]);
    const moved = moveLevel(levels, levels[1].key, "up");
    expect(toLevelStackPayload(moved).map((level) => [level.id, level.level, level.rank])).toEqual([["id-rdc", "RDC", 1], ["id-r1", "R+1", 0]]);
    // A new reading merges into the stored level of the same label: its id stays.
    const merged = mergeProposalIntoStack(levels, proposeLevelStack(readings)).levels;
    expect(merged.find((level) => level.level === "R+1")).toMatchObject({ id: "id-r1", altitude_m: 34.35 });
    expect(merged.find((level) => level.level === "RDC")).toMatchObject({ id: "id-rdc" });
  });

  it("refuses the affaire's only building mixed with named buildings", () => {
    const levels = proposeLevelStack(readings);
    expect(levelStackIssues([{ ...levels[0], building: "A" }, ...levels.slice(1)])).toEqual([expect.stringContaining("bâtiment")]);
  });
});

describe("editor keys", () => {
  it("never gives a level added in the browser the key of a level the server proposed", async () => {
    vi.resetModules();
    const server = await import("@/lib/takeoff/level-stack");
    vi.resetModules();
    const browser = await import("@/lib/takeoff/level-stack");
    const proposed = server.proposeLevelStack([
      { sheet: sheet(1), candidates: [line("RDC", 31.2)] }, { sheet: sheet(2), candidates: [line("R+7", 52.95)] }]);
    const added = browser.addLevelRun(proposed, { building: "", from: "R+2", to: "R+6" });
    expect(new Set(added.map((level) => level.key)).size).toBe(added.length);
  });
});

/** A stored level read on sheet n (fictional values). */
function storedReading(id: string, level: string, rank: number, altitude: number, n: number, building = ""): StoredLevel {
  return { id, building, level, rank, altitude_m: altitude, altitude_nature: "fini", altitude_datum: "NGF", altitude_source: "reading",
    proof_source_kind: "plan_file", proof_source_id: sheet(n).source_id, proof_content_hash: hash(n), proof_page: 1,
    proof_text: `Niveau fini NGF ${level} : ${altitude}`, proof_document_name: `PLB-${n}.pdf`,
    plans: [{ source_kind: "plan_file", source_id: sheet(n).source_id, content_hash: hash(n), page: 1, document_name: `PLB-${n}.pdf`,
      plan_revision: "B", zone: null, basis: "printed" }] };
}

describe("review round 1", () => {
  it("makes two altitudes of one level a conflict when a datum or a nature is absent on one of them", () => {
    const [level] = proposeLevelStack([
      { sheet: sheet(2, { level: "R+1" }), candidates: [line("R+1", 50, "fini", null)] },
      { sheet: sheet(3, { level: "R+1" }), candidates: [line("R+1", 50.3, "fini", "NGF")] },
    ]);
    expect(level).toMatchObject({ conflict: true, altitude_source: "unknown" });
    expect(level.variants.map((variant) => variant.altitude_m).sort()).toEqual([50, 50.3]);
    const [unknown] = proposeLevelStack([
      { sheet: sheet(2, { level: "R+1" }), candidates: [{ ...line("R+1", 34.35), altitude_nature: "unknown" }] },
      { sheet: sheet(3, { level: "R+1" }), candidates: [line("R+1", 34.40)] },
    ]);
    expect(unknown).toMatchObject({ conflict: true });
    // The same altitude printed with and without its datum is no conflict.
    const [same] = proposeLevelStack([
      { sheet: sheet(2, { level: "R+1" }), candidates: [line("R+1", 34.35, "fini", null)] },
      { sheet: sheet(3, { level: "R+1" }), candidates: [line("R+1", 34.35, "fini", "NGF")] },
    ]);
    expect(same).toMatchObject({ conflict: false, altitude_m: 34.35 });
  });

  it("keeps the validated order on a new reading and only places the levels it adds", () => {
    const stored = storedLevelStack({ revision: 2, levels: [
      storedReading("id-r1", "R+1", 2, 34.35, 2), storedReading("id-mezz", "Mezzanine", 1, 32.8, 6), storedReading("id-ss1", "SS1", 0, 28.40, 1),
    ] });
    // The member placed « Mezzanine » between R+1 and SS1; the label has no rank of its own.
    const { levels, unattributed } = mergeProposalIntoStack(stored, proposeLevelStack(readings));
    expect(levels.map((level) => level.level)).toEqual(["TOITURE", "R+7", "R+1", "Mezzanine", "SS1", "SS2-bis"]);
    expect(unattributed).toEqual([]);
  });

  it("does not merge a reading into one of several buildings that share its level", () => {
    const stored = storedLevelStack({ revision: 1, levels: [
      storedReading("id-a", "R+1", 0, 34.35, 2, "A"), storedReading("id-b", "R+1", 0, 34.8, 3, "B"),
    ] });
    const { levels, unattributed } = mergeProposalIntoStack(stored, proposeLevelStack([
      { sheet: sheet(2, { level: "R+1" }), candidates: [line("R+1", 34.40)] },
    ]));
    expect(levels.map((level) => [level.building, level.level, level.altitude_m])).toEqual([["A", "R+1", 34.35], ["B", "R+1", 34.8]]);
    expect(unattributed).toEqual(["R+1"]);
  });

  it("turns a reading into a typed value when its level is renamed or moved to another building", () => {
    const [r1] = storedLevelStack({ revision: 1, levels: [storedReading("id-r1", "R+1", 0, 34.35, 2)] });
    expect(renameLevel(r1, "R+1")).toBe(r1);
    expect(renameLevel(r1, "R+2")).toMatchObject({ level: "R+2", altitude_m: 34.35, altitude_source: "value", proof: null,
      reference: { source_id: sheet(2).source_id, page: 1 } });
    expect(setLevelBuilding(r1, "B")).toMatchObject({ building: "B", altitude_m: 34.35, altitude_source: "value", proof: null });
  });

  it("asks for a proposal only for a reading the stored stack does not hold on that level", () => {
    const stored = storedLevelStack({ revision: 1, levels: [storedReading("id-r1", "R+1", 1, 34.35, 2), storedReading("id-rdc", "RDC", 0, 31.2, 7)] });
    expect(readingsNeedingProposal(stored, stored)).toEqual([]);
    const [r1, rdc] = stored;
    // The stored proof copied onto a new row needs the proposal again.
    const copy = { ...r1, key: "new-copy", id: null, level: "R+2" };
    expect(readingsNeedingProposal([copy, r1, rdc], stored).map((level) => level.key)).toEqual(["new-copy"]);
    const reread = mergeProposalIntoStack(stored, proposeLevelStack([{ sheet: sheet(2, { level: "R+1" }), candidates: [line("R+1", 34.40)] }])).levels;
    expect(readingsNeedingProposal(reread, stored).map((level) => level.level)).toEqual(["R+1"]);
    // Kept as typed values: the reading becomes a value, plan pages the stack does not hold leave, its own stay.
    const kept = keepReadingsAsValues([...reread, { ...rdc, key: "x", id: null, level: "R+3", plans: [{ ...rdc.plans[0], basis: "stands_for" }] }], stored);
    expect(readingsNeedingProposal(kept, stored)).toEqual([]);
    expect(kept.find((level) => level.level === "R+1")).toMatchObject({ altitude_m: 34.40, altitude_source: "value" });
    expect(kept.find((level) => level.level === "R+3")?.plans).toHaveLength(1);
  });

  it("needs the proposal for a new plan page or a typed value naming a sheet the stored stack does not link", () => {
    const stored = storedLevelStack({ revision: 1, levels: [storedReading("id-r1", "R+1", 1, 34.35, 2), storedReading("id-rdc", "RDC", 0, 31.2, 7)] });
    expect(needsLevelProposal(stored, stored)).toBe(false);
    // A level read from a sheet that prints no altitude, its altitude typed by the member.
    const [r2] = proposeLevelStack([{ sheet: sheet(6, { level: "R+2" }), candidates: [] }]);
    const typed = correctLevelAltitude(r2, "37,50");
    expect(readingsNeedingProposal([typed, ...stored], stored)).toEqual([]);
    expect(needsLevelProposal([typed, ...stored], stored)).toBe(true);
    // A typed value whose reference names an unlinked sheet, with no plan link.
    const named = { ...typed, plans: [], reference: { source_kind: "plan_file" as const, source_id: sheet(6).source_id, page: 1, document_name: "PLB-6.pdf" } };
    expect(needsLevelProposal([named, ...stored], stored)).toBe(true);
    // The same reference to a sheet the stack already links needs nothing.
    const linked = { ...named, reference: { ...named.reference, source_id: sheet(2).source_id } };
    expect(needsLevelProposal([linked, ...stored], stored)).toBe(false);
    // Kept as typed values: the unlinked page and the unlinked reference leave, the altitude stays.
    const kept = keepReadingsAsValues([typed, named, ...stored], stored);
    expect(needsLevelProposal(kept, stored)).toBe(false);
    expect(kept.slice(0, 2).map((level) => [level.altitude_m, level.plans.length, level.reference?.source_kind])).toEqual([[37.5, 0, undefined], [37.5, 0, undefined]]);
  });

  it("refuses one line read as the proof of two levels", () => {
    const [r1] = storedLevelStack({ revision: 1, levels: [storedReading("id-r1", "R+1", 0, 34.35, 2)] });
    expect(levelStackIssues([r1, { ...r1, key: "k2", id: null, level: "R+2" }])).toEqual([expect.stringContaining("R+2")]);
  });

  it("treats R+0 as the ground floor without renaming it", () => {
    const stored = storedLevelStack({ revision: 1, levels: [{ ...storedReading("id-r0", "R+0", 0, 31.2, 7), altitude_source: "value" as const }] });
    const merged = mergeProposalIntoStack(stored, proposeLevelStack([{ sheet: sheet(7, { level: "RDC" }), candidates: [line("RDC", 31.2)] }])).levels;
    expect(merged.map((level) => [level.id, level.level])).toEqual([["id-r0", "R+0"]]);
    expect(addLevel(stored, "", "R+1").map((level) => level.level)).toEqual(["R+1", "R+0"]);
    expect(() => addLevel(stored, "", "RDC")).toThrow(RangeError);
    expect(addLevelRun(stored, { building: "", from: "R+0", to: "R+2" }).map((level) => level.level)).toEqual(["R+2", "R+1", "R+0"]);
  });

  it("cleans the labels the way the writer checks them", () => {
    expect(cleanLevelText(" R+1\t bis\u0007 ", 40)).toBe("R+1 bis");
    const [level] = proposeLevelStack([{ sheet: sheet(2, { level: "R+1" }), candidates: [line("R+1", 34.35)] }]);
    const [payload] = toLevelStackPayload([{ ...level, level: " R+1\u0001", building: "", altitude_datum: "NGF\tIGN69" }]);
    expect(payload).toMatchObject({ level: "R+1", altitude_datum: "NGF IGN69" });
  });
});

describe("the proposal's bound", () => {
  it("keeps the first lines up to the bound and lists the sheets whose lines it leaves out", () => {
    const { readings: kept, unread } = boundLevelReadings(readings, 3);
    expect(kept.flatMap((reading) => reading.candidates.map((candidate) => candidate.level))).toEqual(["SS1", "SS2-bis", "R+1"]);
    expect(kept).toHaveLength(readings.length);
    expect(unread).toEqual([
      { document_name: "PLB-3.pdf", page: 1, reason: "1 ligne(s) de niveau au-delà du plafond de lecture" },
      { document_name: "PLB-4.pdf", page: 1, reason: "1 ligne(s) de niveau au-delà du plafond de lecture" },
    ]);
    // What the screen proposes is what the proposal holds.
    expect(proposeLevelStack(kept).find((level) => level.level === "R+7")).toMatchObject({ altitude_source: "unknown", plans: [expect.anything()] });
  });
});

