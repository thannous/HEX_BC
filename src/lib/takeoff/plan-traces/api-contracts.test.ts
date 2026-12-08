import { describe, expect, it } from "vitest";

import { PLAN_TRACE_COMMAND_GESTURES, planTraceCommandSchema, planTraceEditRefusal } from "@/lib/takeoff/plan-traces/api-contracts";

// The command a screen sends: its bounds before the database's, and the refusals the server recognises.
// Fictional identifiers.

const id = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const geometry = { version: 1, view_box: [0, 0, 1190, 842], rotation: 0, user_unit: 1, width: 1190, height: 842 };
const add = (n: number) => ({ type: "add", id: id(n), item_id: id(9000), kind: "length", origin: "hand",
  points: [{ x: 0.1, y: 0.1 }, { x: 0.5, y: 0.1 }] });
const command = (gestures: unknown[], page: Record<string, unknown> = {}) => ({
  command_version: 1, intent_key: id(8000), seen_revision: 0, gestures,
  page: { plan_logical_id: id(7000), plan_file_id: id(7001), plan_generation: "generation-fictive-1",
    plan_content_sha256: "a".repeat(64), page: 2, geometry, ...page },
});

describe("the command of the tracés", () => {
  it("carries up to 50 gestures on one page", () => {
    expect(planTraceCommandSchema.safeParse(command(Array.from({ length: PLAN_TRACE_COMMAND_GESTURES }, (_, n) => add(n)))).success).toBe(true);
    expect(planTraceCommandSchema.safeParse(command(Array.from({ length: PLAN_TRACE_COMMAND_GESTURES + 1 }, (_, n) => add(n)))).success).toBe(false);
    expect(planTraceCommandSchema.safeParse(command([])).success).toBe(false);
  });

  it("adds a tracé once under its identity", () => {
    const parsed = planTraceCommandSchema.safeParse(command([add(1), { ...add(1), item_id: id(9001) }]));
    expect(parsed.error?.issues.map(({ message }) => message)).toEqual(["Deux tracés ajoutés portent le même identifiant."]);
  });

  it("stores lengths and surfaces only, and never a value", () => {
    expect(planTraceCommandSchema.safeParse(command([{ ...add(1), kind: "ink" }])).success).toBe(false);
    expect(planTraceCommandSchema.safeParse(command([{ ...add(1), metres: 12 }])).success).toBe(false);
    expect(planTraceCommandSchema.safeParse({ ...command([add(1)]), total_m: 12 }).success).toBe(false);
  });

  it("names its page by the copy's identity and digest, as the counted marks' page", () => {
    expect(planTraceCommandSchema.safeParse(command([add(1)], { plan_generation: null })).success).toBe(true);
    expect(planTraceCommandSchema.safeParse(command([add(1)], { plan_content_sha256: "A".repeat(64) })).success).toBe(false);
    expect(planTraceCommandSchema.safeParse(command([add(1)], { geometry: { ...geometry, rotation: 45 } })).success).toBe(false);
    expect(planTraceCommandSchema.safeParse(command([add(1)], { page: 0 })).success).toBe(false);
  });

  it("removes, poses and clears a hand scale", () => {
    expect(planTraceCommandSchema.safeParse(command([{ type: "remove", id: id(1) },
      { type: "set_scale", from: { x: 0.1, y: 0.9 }, to: { x: 0.3, y: 0.9 }, length: 5, unit: "m" }, { type: "clear_scale" }])).success)
      .toBe(true);
  });
});

describe("a refusal of the database", () => {
  it("is recognised by its code only", () => {
    expect(planTraceEditRefusal(" TAKEOFF_TRACES_PLAN_SENT ")).toBe("TAKEOFF_TRACES_PLAN_SENT");
    expect(planTraceEditRefusal("TAKEOFF_MARKS_PLAN_SENT")).toBeNull();
    expect(planTraceEditRefusal("permission denied for table takeoff_plan_traces")).toBeNull();
  });
});
