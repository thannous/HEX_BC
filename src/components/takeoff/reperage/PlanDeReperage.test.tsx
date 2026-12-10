import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type ComponentProps } from "react";
import type { RepereViewer } from "./RepereViewer";
import { candidates, type Calage, type Reperage } from "@/lib/takeoff/reperage/model";
import { PlanDeReperage } from "./PlanDeReperage";

const actions = vi.hoisted(() => ({
  confirmDetectedVerticals: vi.fn(),
  loadReperage: vi.fn(),
  writeReperage: vi.fn(),
  inspectReperageSheet: vi.fn(),
}));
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
    error: {
      status: 409,
      code: "REPERAGE_CONFLICT",
      message: "Le repérage a changé entre-temps.",
    },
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
  actions.inspectReperageSheet.mockResolvedValue({
    ok: false,
    error: { code: "VECTOR_UNAVAILABLE" },
  });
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
    const reference = {
      width: 200,
      height: 100,
      denominator: 50,
      scale_source: "format",
      seal: null,
    };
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
it("la détection est éphémère, rien ne s’enregistre en cochant tout ou en rechargeant", async () => {
  const data = structuredClone(base()),
    user = userEvent.setup();
  const c = data.calages[0];
  c.id = "8ef0c521-7aca-4bf8-94b6-ae6d53634da6";
  const f = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        data: {
          status: "vector",
          calage: { id: c.id, revision: c.revision },
          frame: { id: c.id, revision: c.revision },
          register_revision: data.register_revision,
          stack_revision: data.stack_revision,
          candidates: [
            {
              point: { x: 10, y: 15 },
              framePoint: { x: 10, y: 15 },
              kind: "arrow",
              label: "EP.2",
              nature: "EP",
              number: "2",
              diameter: null,
              material: null,
              warning: null,
            },
          ],
        },
      }),
    ),
  );
  try {
    const view = render(<PlanDeReperage project="affaire" initial={data} />);
    await user.click(screen.getByRole("button", { name: "Détecter les verticales" }));
    const box = await screen.findByRole("checkbox", {
      name: "Sélectionner EP.2",
    });
    expect(box).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Tout cocher" }));
    expect(box).toBeChecked();
    view.unmount();
    render(<PlanDeReperage project="affaire" initial={data} />);
    expect(screen.queryByRole("checkbox", { name: "Sélectionner EP.2" })).toBeNull();
    expect(actions.confirmDetectedVerticals).not.toHaveBeenCalled();
  } finally {
    f.mockRestore();
  }
});

function detectionFixture() {
  const data = structuredClone(base());
  data.calages.forEach((c, i) => {
    c.id = "8ef0c521-7aca-4bf8-94b6-ae6d53634da" + i;
  });
  data.calages[0].frame_denominator = 50;
  data.marks[0].frame_id = data.calages[0].id;
  return data;
}

function sheetAnswer(data: Reperage, sheet: number, nature?: string, status = "vector") {
  const c = data.calages[sheet],
    frame = data.calages[0];
  return Response.json({
    data: {
      status,
      calage: { id: c.id, revision: c.revision },
      frame: { id: frame.id, revision: frame.revision },
      register_revision: data.register_revision,
      stack_revision: data.stack_revision,
      candidates: nature
        ? [
            {
              point: { x: 65, y: 40 },
              framePoint: { x: 65, y: 40 },
              kind: "arrow",
              label: nature + ".1",
              nature,
              number: "1",
              diameter: null,
              material: null,
              warning: null,
            },
          ]
        : [],
    },
  });
}

it.each(["EU", "EP"])("distingue la verticale %s du repère manuel voisin sans précocher", async (nature) => {
  const data = detectionFixture(),
    user = userEvent.setup();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sheetAnswer(data, 0, nature)));
  render(<PlanDeReperage project="affaire" initial={data} />);
  await user.click(screen.getByRole("button", { name: "Détecter les verticales" }));
  const box = await screen.findByRole("checkbox", {
    name: "Sélectionner " + nature + ".1",
  });
  expect(box).not.toBeChecked();
  if (nature === "EU") {
    expect(box).toBeDisabled();
    expect(screen.getByText("Déjà repérée", { exact: true })).toBeVisible();
  } else {
    expect(screen.getByText(/déjà repérée par EU\.1/u)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Tout cocher" }));
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(box).toBeChecked();
    actions.confirmDetectedVerticals.mockResolvedValue({
      ok: false,
      error: { code: "REPERAGE_CONFLICT" },
    });
    actions.loadReperage.mockResolvedValue({ ok: true, data });
    await user.click(screen.getByRole("button", { name: "Ajouter la sélection (1)" }));
    expect(await screen.findByText("La rubrique a changé : relancez la détection.")).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: "Sélectionner EP.1" })).toBeNull();
  }
});

it.each(["vector", "scan"])(
  "poursuit après une feuille illisible et signale une dernière feuille %s sans candidat",
  async (status) => {
    const data = detectionFixture(),
      user = userEvent.setup();
    const read = vi
      .fn()
      .mockResolvedValueOnce(sheetAnswer(data, 0, "EP"))
      .mockResolvedValueOnce(Response.json({ error: { code: "VECTOR_UNAVAILABLE" } }, { status: 422 }))
      .mockResolvedValueOnce(sheetAnswer(data, 2, undefined, status));
    vi.stubGlobal("fetch", read);
    render(<PlanDeReperage project="affaire" initial={data} />);
    await user.selectOptions(screen.getByLabelText("Portée de la détection"), "all");
    await user.click(screen.getByRole("button", { name: "Détecter les verticales" }));
    expect(await screen.findByRole("checkbox", { name: "Sélectionner EP.1" })).not.toBeChecked();
    expect(screen.getByText(/R\+1 · page 1 · lecture impossible/u)).toHaveTextContent(
      status === "scan" ? "R+2 · page 1 · plan scanné" : "R+2 · page 1 · aucun passage détecté",
    );
    expect(read).toHaveBeenCalledTimes(3);
    expect(actions.confirmDetectedVerticals).not.toHaveBeenCalled();
  },
);
