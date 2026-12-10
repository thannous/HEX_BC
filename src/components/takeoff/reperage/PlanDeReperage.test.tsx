import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ComponentProps } from "react";
import type { RepereViewer } from "./RepereViewer";
import { candidates, type Calage, type Reperage } from "@/lib/takeoff/reperage/model";
import { PlanDeReperage } from "./PlanDeReperage";

const actions = vi.hoisted(() => ({ loadReperage: vi.fn(), writeReperage: vi.fn(), inspectReperageSheet: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-reperage", () => actions);
vi.mock("./RepereViewer", async () => {
  const { useEffect } = await import("react");
  return {
    RepereViewer: ({ onReady, manual, onPick, plan }: ComponentProps<typeof RepereViewer>) => {
      useEffect(() => {
        onReady?.({ width: 200, height: 100 });
      }, [onReady]);
      return (
        <svg
          aria-label={plan.document_name}
          onPointerUp={() => {
            if (manual)
              onPick({
                point: [
                  { x: 0.1, y: 0.2 },
                  { x: 0.6, y: 0.2 },
                  { x: 0.2, y: 0.7 },
                ][manual.length],
              });
          }}
        />
      );
    },
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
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

it("choisit la référence sur les dimensions affichées quand les vecteurs manquent", async () => {
  const data = { ...base(), calages: [] };
  actions.inspectReperageSheet.mockResolvedValue({ ok: false, error: { code: "VECTOR_UNAVAILABLE" } });
  actions.writeReperage.mockResolvedValue({ ok: true, data: base() });
  render(<PlanDeReperage project="affaire" initial={data} />);
  await userEvent.click(screen.getByRole("button", { name: "Choisir comme référence" }));
  expect(actions.writeReperage).toHaveBeenCalledWith(
    "affaire",
    "",
    "calages",
    [
      expect.objectContaining({
        op: "choose_reference",
        width: 200,
        height: 100,
        denominator: null,
        seal: null,
      }),
    ],
    2,
    3,
  );
});
it.each(["TIMEOUT", "VECTOR_UNAVAILABLE"])(
  "permet de valider les deux points après %s sans relire les PDF",
  async (code) => {
    const data = { ...base(), calages: [calages[0]] };
    actions.writeReperage.mockResolvedValue({ ok: true, data: base() });
    const reference = { width: 200, height: 100, denominator: 50, scale_source: "format", seal: null };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        json: async () => ({
          error: {
            code,
            message: "Pointez deux repères à la main.",
            details: { readings: { reference, page: null } },
          },
        }),
      }),
    );
    render(<PlanDeReperage project="affaire" initial={data} />);
    await userEvent.click(screen.getByRole("button", { name: /Feuille 1/ }));
    await userEvent.click(screen.getByRole("button", { name: "Proposer le calage" }));
    for (const name of ["Feuille 1", "Feuille 0"])
      for (let i = 0; i < 3; i++) fireEvent.pointerUp(screen.getByLabelText(name, { selector: "svg" }));
    expect(actions.inspectReperageSheet).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Valider le calage" }));
    expect(actions.writeReperage).toHaveBeenCalledWith(
      "affaire",
      "",
      "calages",
      [
        expect.objectContaining({
          op: "validate_two_marks",
          width: 200,
          height: 100,
          denominator: null,
          seal: null,
          support: { id: "c0", revision: 1 },
        }),
      ],
      2,
      3,
    );
  },
);
