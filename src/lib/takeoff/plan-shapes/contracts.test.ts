import { describe, expect, it } from "vitest";

import {
  PLAN_SHAPE_LIMITS,
  planShapeCommandSchema,
  planShapeEditRefusal,
  visiblePlanShapes,
} from "@/lib/takeoff/plan-shapes/contracts";

// The command a screen sends for the shapes of a plan: its bounds before the database's, the refusals the server
// recognises, and which shapes a poste's screen shows. Fictional identifiers.

const id = (n: number) => `e1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const geometry = { version: 1, view_box: [0, 0, 1190, 842], rotation: 0, user_unit: 1, width: 1190, height: 842 };
const add = (n: number, fields: Record<string, unknown> = {}) => ({ type: "add", id: id(n), kind: "circle",
  box: [0.1, 0.1, 0.2, 0.2], label: null, item_id: null, ...fields });
const command = (gestures: unknown[]) => ({
  command_version: 1, intent_key: id(8000), seen_revision: 0, gestures,
  page: { plan_logical_id: id(7000), plan_file_id: id(7001), plan_generation: "generation-fictive-1",
    plan_content_sha256: "a".repeat(64), page: 2, geometry },
});
const parse = (gestures: unknown[]) => planShapeCommandSchema.safeParse(command(gestures));

describe("the command of the shapes", () => {
  it("carries up to 50 gestures on one page", () => {
    expect(parse(Array.from({ length: PLAN_SHAPE_LIMITS.gestures }, (_, n) => add(n))).success).toBe(true);
    expect(parse(Array.from({ length: PLAN_SHAPE_LIMITS.gestures + 1 }, (_, n) => add(n))).success).toBe(false);
    expect(parse([]).success).toBe(false);
  });

  it("poses a circle, a diamond or a rectangle, linked to a poste or « à rattacher »", () => {
    expect(parse([add(1), add(2, { kind: "diamond", item_id: id(9000) }), add(3, { kind: "rectangle", label: "Zone carrelage" })]).success)
      .toBe(true);
    expect(parse([add(1, { kind: "triangle" })]).success).toBe(false);
    // The poste and the label are said, even when there is none.
    const without = (key: string) => Object.fromEntries(Object.entries(add(1)).filter(([field]) => field !== key));
    expect(parse([without("item_id")]).success).toBe(false);
    expect(parse([without("label")]).success).toBe(false);
  });

  it("refuses a box without extent or outside the page, and never a value", () => {
    const refused = parse([add(1, { box: [0.3, 0.1, 0.2, 0.2] })]);
    expect(refused.error?.issues.map(({ message }) => message)).toEqual(["Cette forme n’a pas d’étendue sur le plan."]);
    expect(parse([add(1, { box: [0.1, 0.2, 0.3, 0.2] })]).success).toBe(false);
    expect(parse([add(1, { box: [0, 0, 1.2, 0.5] })]).success).toBe(false);
    expect(parse([add(1, { box: [0.1, 0.1, 0.2] })]).success).toBe(false);
    expect(parse([add(1, { quantity: 1 })]).success).toBe(false);
  });

  it("keeps a label of one line, trimmed, up to 80 characters", () => {
    const parsed = parse([add(1, { label: "  Regard EU à créer " })]);
    expect(parsed.data?.gestures[0]).toMatchObject({ label: "Regard EU à créer" });
    expect(parse([add(1, { label: "   " })]).success).toBe(false);
    expect(parse([add(1, { label: "é".repeat(PLAN_SHAPE_LIMITS.label) })]).success).toBe(true);
    expect(parse([add(1, { label: "é".repeat(PLAN_SHAPE_LIMITS.label + 1) })]).success).toBe(false);
    for (const label of ["Regard\nEU", "Regard\r\nEU", "Regard\u2028EU"]) {
      expect(parse([add(1, { label })]).error?.issues.map(({ message }) => message))
        .toEqual(["Le libellé d’une forme tient sur une ligne."]);
    }
  });

  it("links, unlinks, relabels and removes a shape by its identity", () => {
    expect(parse([{ type: "link", id: id(1), item_id: id(9000) }, { type: "link", id: id(2), item_id: null },
      { type: "label", id: id(1), label: "Fourreau" }, { type: "label", id: id(2), label: null }, { type: "remove", id: id(3) }]).success)
      .toBe(true);
    expect(parse([{ type: "link", id: id(1) }]).success).toBe(false);
    expect(parse([{ type: "move", id: id(1), box: [0, 0, 0.1, 0.1] }]).success).toBe(false);
  });

  it("adds a shape once under its identity", () => {
    const parsed = parse([add(1), add(1, { kind: "diamond" })]);
    expect(parsed.error?.issues.map(({ message }) => message)).toEqual(["Deux formes ajoutées portent le même identifiant."]);
  });

  it("recognises the database's refusals, and nothing else", () => {
    expect(planShapeEditRefusal(" TAKEOFF_SHAPES_PLAN_SENT ")).toBe("TAKEOFF_SHAPES_PLAN_SENT");
    expect(planShapeEditRefusal("TAKEOFF_TRACES_PLAN_SENT")).toBeNull();
    expect(planShapeEditRefusal("toString")).toBeNull();
    expect(planShapeEditRefusal(null)).toBeNull();
  });
});

describe("the shapes a poste's screen shows", () => {
  const shapes = [{ id: "a", itemId: null }, { id: "b", itemId: id(9000) }, { id: "c", itemId: id(9001) }, { id: "d", itemId: id(9002) }];

  it("are those « à rattacher » and the poste's own; another poste's stays on it", () => {
    expect(visiblePlanShapes(shapes, id(9000).toUpperCase(), []).map((shape) => shape.id)).toEqual(["a", "b"]);
  });

  it("count a shape of a poste removed from the list as « à rattacher »", () => {
    expect(visiblePlanShapes(shapes, id(9000), [id(9002)]).map((shape) => shape.id)).toEqual(["a", "b", "d"]);
  });

  it("are every shape without a poste shown", () => {
    expect(visiblePlanShapes(shapes, null, []).map((shape) => shape.id)).toEqual(["a", "b", "c", "d"]);
  });
});
