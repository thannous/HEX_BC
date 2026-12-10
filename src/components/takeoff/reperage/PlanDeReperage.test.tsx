import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { candidates, type Calage, type Reperage } from "@/lib/takeoff/reperage/model";
import { PlanDeReperage } from "./PlanDeReperage";

const actions = vi.hoisted(() => ({ loadReperage: vi.fn(), writeReperage: vi.fn(), inspectReperageSheet: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-reperage", () => actions);
vi.mock("./RepereViewer", async () => {
  const { useEffect } = await import("react");
  return {
    RepereViewer: ({ onReady }: { onReady?: (size: { width: number; height: number }) => void }) => {
      useEffect(() => {
        onReady?.({ width: 200, height: 100 });
      }, [onReady]);
      return <div>Feuille fictive</div>;
    },
  };
});
afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());
const levels = [0, 1, 2].map((rank) => ({
  id: "l" + rank,
  level: "R+" + rank,
  rank,
  building: "",
  plans: [
    {
      document_name: "Feuille " + rank,
      zone: null,
      file_id: "f" + rank,
      source_kind: "plan_file" as const,
      source_id: "s" + rank,
      content_hash: "a".repeat(64),
      page: 1,
    },
  ],
}));
const calages = levels.map((l, i): Calage => ({
  ...l.plans[0],
  id: "c" + i,
  revision: 1,
  building: "",
  role: i === 0 ? "reference" : "aligned",
  status: "validated",
  method: i === 0 ? "reference" : "two_marks",
  linked: true,
  review: false,
  page_height_pt: 100,
  page_width_pt: 200,
  a: 1,
  b: 0,
  tx: 0,
  ty: 0,
  evidence: {},
  frame_denominator: null,
}));
const base = (): Reperage => ({
  levels,
  calages,
  verticals: [{ id: "v", name: "EU.1", shaft: 1, buildings: [""], intervals: [[0, 2]] }],
  marks: [
    {
      id: "m",
      revision: 2,
      frame_id: "c0",
      x: 60,
      y: 40,
      level_id: "l0",
      vertical_id: "v",
      replace: false,
      review: false,
    },
  ],
  can_write: true,
  stack_revision: 2,
  register_revision: 3,
  resets: { "": { calages: 3, marks: 1, fingerprint: "digest" } },
});

it("exclut les niveaux hors tronçon, les positions hors feuille et les cadres périmés et demande un choix pour deux positions", () => {
  const data = base(),
    target = levels[2],
    c = calages[2];
  expect(candidates(data, target, c)).toHaveLength(1);
  data.marks.push({ ...data.marks[0], level_id: "l1", id: "m2" });
  expect(candidates(data, target, c)).toHaveLength(1);
  data.marks[1].x = 201;
  expect(candidates(data, target, c).map((v) => v.ambiguous)).toEqual([true]);
  data.marks[0].replace = true;
  expect(candidates(data, target, c)).toEqual([]);
  data.marks[0].replace = false;
  data.verticals[0].intervals = [[0, 1]];
  expect(candidates(data, target, c)).toEqual([]);
  data.verticals[0].intervals = [[2, 2]];
  expect(candidates(data, target, { ...c, status: "presumed" })).toEqual([]);
  data.calages = data.calages.filter((s) => s.id !== "c1");
  expect(candidates(data, target, c)[0].ambiguous).toBe(false);
});
it("n’écrit qu’au clic, recharge sur conflit et exige un nouveau clic", async () => {
  const user = userEvent.setup(),
    data = base();
  actions.loadReperage.mockResolvedValue({ ok: true, data });
  actions.writeReperage.mockResolvedValue({
    ok: false,
    error: { status: 409, code: "REPERAGE_CONFLICT", message: "Le repérage a changé entre-temps." },
  });
  render(<PlanDeReperage project="p" initial={data} />);
  await user.click(screen.getByRole("button", { name: /Feuille 2/ }));
  expect(actions.writeReperage).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Confirmer le repère proposé" }));
  expect(actions.writeReperage).toHaveBeenCalledWith(
    "p",
    "",
    "marks",
    [
      expect.objectContaining({
        op: "confirm",
        source: { id: "m", revision: 2 },
        calage: { id: "c2", revision: 1 },
        expect: null,
        level_id: "l2",
      }),
    ],
    2,
    3,
  );
  await waitFor(() => expect(actions.loadReperage).toHaveBeenCalledTimes(1));
  expect(await screen.findByText("Le repérage a changé entre-temps.")).toBeTruthy();
  expect(actions.writeReperage).toHaveBeenCalledTimes(1);
});
