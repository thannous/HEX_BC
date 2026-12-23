import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
const register = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff-reperage", () => actions);
vi.mock("@/app/dashboard/affaires/_actions/takeoff-vertical-register", () => ({
  loadTakeoffVerticalRegisterAction: register,
}));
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

it.each([
  ["vector", "aucun passage détecté"],
  ["scan", "plan scanné : détection impossible, repérez à la main"],
  ["drawn_letters", "texte non sélectionnable : étiquettes non lues, repérez à la main"],
])(
  "poursuit après une feuille illisible et signale une dernière feuille %s sans candidat",
  async (status, notice) => {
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
    expect(screen.getByText(/R\+1 · page 1 · lecture impossible/u)).toHaveTextContent(new RegExp(`R\\+2 · page 1 · ${notice}$`, "u"));
    expect(read).toHaveBeenCalledTimes(3);
    expect(actions.confirmDetectedVerticals).not.toHaveBeenCalled();
  },
);

/** One circle per tag (« ud »: above and below), 70 cm apart, « EV ud » being of that network; EU.1 of the rubric goes from R+0 to `top`. */
function riserSheets(data: Reperage, tags: string[][], top = "l2") {
  data.calages.forEach((c) => (c.frame_denominator = 50));
  const answers = tags.map((sheet, rank) => {
    const c = data.calages[rank], frame = data.calages[0];
    return Response.json({
      data: {
        status: "vector",
        calage: { id: c.id, revision: c.revision },
        frame: { id: frame.id, revision: frame.revision },
        register_revision: data.register_revision,
        stack_revision: data.stack_revision,
        candidates: sheet.flatMap((tag, i) =>
          tag && {
            kind: "circle", up: tag.includes("u"), down: tag.includes("d"), point: { x: 20 + 40 * i, y: 80 }, framePoint: { x: 20 + 40 * i, y: 80 },
            label: null, nature: tag.startsWith("EV") ? "EV" : "EU", number: null, diameter: "DN 100", material: "FONTE", warning: null,
          } || [],
        ),
      },
    });
  });
  const read = vi.fn();
  for (const answer of answers) read.mockResolvedValueOnce(answer);
  vi.stubGlobal("fetch", read);
  register.mockResolvedValue({
    ok: true,
    data: {
      revision: data.register_revision, stack_revision: data.stack_revision, shafts: [], can_write: true,
      verticals: [{
        id: "v", nature: "EU", number: "1", shaft_id: null, rank: 0, note: null, set_by: "", set_at: "",
        runs: [{
          id: "r", position: 0, bottom_level_id: "l0", bottom_level_label: "R+0", top_level_id: top, top_level_label: null, crosses_top_slab: true,
          typed_height_m: null, extra_length_m: 0, extra_note: null, material: "FONTE", diameter: "DN 100",
        }],
      }],
      levels: data.levels.map(({ id, building, level, rank }) => ({
        id, building, level, rank, altitude_m: 100 + 3 * rank, altitude_nature: "fini", altitude_datum: "NGF",
      })),
    },
  });
}

it("propose les colonnes avec leurs mètres et leur provenance, laisse les douteuses à cocher et les étiquettes seules à part", async () => {
  const data = detectionFixture(), user = userEvent.setup();
  // EU.1 is marked too far to be one of these.
  data.marks[0].x = 400;
  // Three columns: complete from R+0 to the last level; a tag missing at R+1, which R+0 proves; one tag alone.
  riserSheets(data, [["ud", "u", ""], ["ud", "u", ""], ["ud", "", "d"]]);
  render(<PlanDeReperage project="affaire" initial={data} />);
  await user.selectOptions(screen.getByLabelText("Portée de la détection"), "all");
  await user.click(screen.getByRole("button", { name: "Détecter les verticales" }));
  const sure = await screen.findByRole("checkbox", { name: "Sélectionner EU.2" });
  const row = (name: string) => screen.getByRole("checkbox", { name: "Sélectionner " + name }).closest("li")!;
  expect(row("EU.2")).toHaveTextContent("9,50 mR+0 → R+2 inclus · FONTE DN 100Hauteur : altitudes et 3,50 m par défaut");
  expect(row("EU.3")).toHaveTextContent("3,00 mR+1 → R+2 · FONTE DN 100Hauteur : altitudes des niveauxÀ vérifier : étiquette manquante au R+1");
  expect(screen.getByText("2 propositions · 12,50 m · dont 3,00 m à vérifier")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Tout cocher" }));
  expect(sure).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Sélectionner EU.3" })).not.toBeChecked();

  expect(screen.queryByRole("checkbox", { name: "Sélectionner EU" })).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: /2 cercles à une seule étiquette, non comptés/u }));
  expect(screen.getAllByRole("checkbox", { name: "Sélectionner EU" })).toHaveLength(2);

  // Refused whole: the rows stay ticked, to be sent again.
  const failed = { ok: false, error: { status: 500, code: "X", message: "Impossible d’enregistrer le repérage." } };
  actions.confirmDetectedVerticals.mockResolvedValue(failed);
  actions.loadReperage.mockResolvedValueOnce({ ok: true, data: { ...data } });
  await user.click(screen.getByRole("button", { name: "Ajouter la sélection (1)" }));
  expect(await screen.findByText("Impossible d’enregistrer le repérage.")).toBeVisible();
  // Written, its answer lost: the rubric has moved on, and nothing can be added a second time.
  actions.loadReperage.mockResolvedValue({ ok: true, data: { ...data, register_revision: data.register_revision + 2 } });
  await user.click(screen.getByRole("button", { name: "Ajouter la sélection (1)" }));
  expect(await screen.findByText("La rubrique a changé : relancez la détection.")).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: "Sélectionner EU.2" })).toBeNull();
  const [, ops, heights] = actions.confirmDetectedVerticals.mock.calls[0];
  expect(ops).toMatchObject({ fingerprint: "digest", register_revision: data.register_revision, stack_revision: data.stack_revision });
  expect(ops.verticals).toMatchObject([{ nature: "EU", number: "2", diameter: "DN 100", offset_count: 0, marks: [{ level_id: "l0" }, { level_id: "l1" }, { level_id: "l2" }] }]);
  expect(heights).toMatchObject([{ number: "2", runs: [{ bottom: "l0", top: "l2", typed_height_m: null }, { bottom: "l2", top: null, typed_height_m: 3.5 }] }]);
});

it("reconnaît la colonne repérée à la main à quelques centimètres et ne la propose pas une seconde fois", async () => {
  const data = detectionFixture(), user = userEvent.setup();
  // Fifteen centimetres beside the circle: a hand's click.
  data.marks[0] = { ...data.marks[0], x: 28.5, y: 80 };
  riserSheets(data, [["ud"]]);
  render(<PlanDeReperage project="affaire" initial={data} />);
  await user.click(screen.getByRole("button", { name: "Détecter les verticales" }));
  expect(await screen.findByRole("checkbox", { name: "Sélectionner EU.1" })).toBeDisabled();
  expect(screen.getByText("Déjà repérée", { exact: true })).toBeVisible();
  expect(screen.queryByText(/ m$/u)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Tout cocher" }));
  expect(screen.getByRole("button", { name: "Ajouter la sélection (0)" })).toBeDisabled();
});

it("demande si une liaison saisie sans repère est cette colonne, n’en compte plus rien sous son numéro et garde les autres propositions", async () => {
  const data = detectionFixture(), user = userEvent.setup();
  data.marks = [];
  riserSheets(data, [["ud", "EV ud"]], "l1");
  render(<PlanDeReperage project="affaire" initial={data} />);
  await user.click(screen.getByRole("button", { name: "Détecter les verticales" }));
  const row = (await screen.findByRole("checkbox", { name: "Sélectionner EU.2" })).closest("li")!;
  expect(row).toHaveTextContent("3,00 mR+0 → R+1 · FONTE DN 100Hauteur : altitudes des niveauxEU.1 peut déjà compter ces niveaux. Si c’est elle, donnez son numéro.");
  await user.click(screen.getByRole("button", { name: "Tout cocher" }));
  expect(screen.getByRole("checkbox", { name: "Sélectionner EU.2" })).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Sélectionner EV.1" })).toBeChecked();

  await user.clear(screen.getByRole("textbox", { name: "Numéro de EU.2, R+0 → R+1" }));
  expect(row).toHaveTextContent("Donnez-lui un numéro.");
  expect(within(row).getByRole("checkbox")).toBeDisabled();
  await user.type(within(row).getByRole("textbox"), "1");
  expect(row).toHaveTextContent("R+0 → R+1 · FONTE DN 100Déjà dans la rubrique : ajoute les repères de EU.1");
  await user.click(screen.getByRole("checkbox", { name: "Sélectionner EU.1" }));
  await user.click(screen.getByRole("checkbox", { name: "Sélectionner EV.1" }));
  actions.confirmDetectedVerticals.mockResolvedValue({ ok: true, data: undefined });
  const [mark] = base().marks, { data: rubric } = await register();
  actions.loadReperage.mockResolvedValue({ ok: true, data: { ...data, register_revision: 4, marks: [{ ...mark, frame_id: data.calages[0].id, x: 20, y: 80 }] } });
  register.mockResolvedValue({ ok: true, data: { ...rubric, revision: 4 } });
  await user.click(screen.getByRole("button", { name: "Ajouter la sélection (1)" }));
  await waitFor(() => expect(actions.confirmDetectedVerticals).toHaveBeenCalledOnce());
  const [, ops, heights] = actions.confirmDetectedVerticals.mock.calls[0];
  expect(ops.verticals).toMatchObject([{ nature: "EU", number: "1", vertical: { id: "v" }, marks: [{ level_id: "l0" }] }]);
  expect(heights).toEqual([]);
  // The other network stays proposed beside the rubric as it is now.
  expect(await screen.findByText("Confirmation enregistrée.")).toBeVisible();
  expect(screen.queryByRole("checkbox", { name: "Sélectionner EU.1" })).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: "Sélectionner EV.1" }));
  // Its tronçon and its mark, in one confirmation: the rubric moves on by both, and by nobody else.
  const { data: before } = await actions.loadReperage();
  actions.loadReperage.mockResolvedValue({ ok: true, data: { ...before, register_revision: 6, marks: [...before.marks, { ...mark, id: "m2", vertical_id: "v2" }] } });
  register.mockResolvedValue({ ok: true, data: { ...rubric, revision: 6 } });
  await user.click(screen.getByRole("button", { name: "Ajouter la sélection (1)" }));
  await waitFor(() => expect(screen.queryByRole("checkbox", { name: "Sélectionner EV.1" })).toBeNull());
  expect(actions.confirmDetectedVerticals.mock.calls[1][2]).toMatchObject([{ nature: "EV", number: "1", runs: [{ bottom: "l0", top: "l1", typed_height_m: null }] }]);
  expect(screen.getByText("Confirmation enregistrée.")).toBeVisible();
});

it("ne coche qu’une fois le passage qu’une feuille montre en cercle et l’autre en symbole numéroté", async () => {
  const data = detectionFixture(), user = userEvent.setup();
  data.verticals = [];
  data.marks = [];
  riserSheets(data, [["ud"]]);
  const { data: rubric } = await register();
  register.mockResolvedValue({ ok: true, data: { ...rubric, verticals: [] } });
  const sheet = vi.mocked(fetch), answer = await (await fetch("")).json(), [circle] = answer.data.candidates;
  answer.data.candidates.push({ ...circle, kind: "arrow", up: undefined, down: undefined, label: "EU.7", number: "7", diameter: null, material: null });
  sheet.mockResolvedValue(Response.json(answer));
  render(<PlanDeReperage project="affaire" initial={data} />);
  await user.click(screen.getByRole("button", { name: "Détecter les verticales" }));
  await screen.findByRole("checkbox", { name: "Sélectionner EU.7" });
  expect(screen.getByText("Au même endroit que EU.8 : une seule des deux.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Tout cocher" }));
  expect(screen.getByRole("checkbox", { name: "Sélectionner EU.8" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Sélectionner EU.7" })).not.toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "Sélectionner EU.7" }));
  expect(screen.getByText("EU.8 et EU.7 sont au même endroit. Gardez-en une.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Ajouter la sélection (2)" })).toBeDisabled();
});

it("renumérote la colonne dont le numéro proposé vient d’être pris, jamais celle dont le numéro a été saisi", async () => {
  const data = detectionFixture(), user = userEvent.setup();
  data.verticals = [];
  data.marks = [];
  riserSheets(data, [["ud", "ud", "u"]]);
  const { data: rubric } = await register();
  register.mockResolvedValue({ ok: true, data: { ...rubric, verticals: [] } });
  render(<PlanDeReperage project="affaire" initial={data} />);
  await user.click(screen.getByRole("button", { name: "Détecter les verticales" }));
  const typed = await screen.findByRole("textbox", { name: "Numéro de EU.2, R+0 → R+1" });
  await user.clear(typed);
  await user.type(typed, "1");
  await user.click(screen.getByRole("checkbox", { name: /à une seule étiquette/u }));
  await user.click(screen.getByRole("checkbox", { name: "Sélectionner EU" }));
  // The circle without a number takes EU.1 in the rubric.
  const alone = { ...rubric.verticals[0], runs: [] }, mark = { ...base().marks[0], frame_id: data.calages[0].id, x: 100, y: 80 };
  actions.confirmDetectedVerticals.mockResolvedValue({ ok: true, data: undefined });
  actions.loadReperage.mockResolvedValue({ ok: true, data: { ...data, register_revision: 4, verticals: [{ id: "v", name: "EU.1", shaft: null, buildings: [], intervals: [] }], marks: [mark] } });
  register.mockResolvedValue({ ok: true, data: { ...rubric, revision: 4, verticals: [alone] } });
  await user.click(screen.getByRole("button", { name: "Ajouter la sélection (1)" }));
  expect(await screen.findByText("Confirmation enregistrée.")).toBeVisible();
  const rows = screen.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toEqual([
    "EU.3,00 mR+0 → R+1 · FONTE DN 100Hauteur : altitudes des niveaux",
    expect.stringContaining("EU.1 est repérée à 0,71 m de ce cercle au R+0"),
  ]);
  expect(screen.getByRole("textbox", { name: "Numéro de EU.2, R+0 → R+1" })).toHaveValue("2");
});
