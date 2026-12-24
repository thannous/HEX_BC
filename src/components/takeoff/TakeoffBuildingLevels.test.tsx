import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LevelReadingOutcome, LevelSheetReading, StoredLevel, StoredLevelStack } from "@/lib/takeoff/level-stack";
import { proposeLevelStack } from "@/lib/takeoff/level-stack";

import { TakeoffBuildingLevels } from "./TakeoffBuildingLevels";

const actions = vi.hoisted(() => ({ load: vi.fn(), read: vi.fn(), save: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-level-stack", () => ({
  loadTakeoffLevelStackAction: actions.load,
  readTakeoffLevelsAction: actions.read,
  saveTakeoffLevelStackAction: actions.save,
}));

afterEach(cleanup);
beforeEach(() => {
  for (const action of Object.values(actions)) action.mockReset();
});

const PROJECT = "00000000-0000-4000-8000-000000000020";
const hash = (n: number) => n.toString(16).padStart(64, "0");
const sheet = (n: number, level: string, zone: string | null = null): LevelSheetReading["sheet"] => ({
  source_kind: "plan_file", source_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, content_hash: hash(n), page: 1,
  document_name: `PLB-${level}${zone ? `-${zone}` : ""}.pdf`, plan_revision: "B", plan_file_id: `file-${n}`, zone, sheet_level: level,
});
const line = (level: string, altitude: number, nature: "fini" | "brut" = "fini") =>
  ({ level, altitude_m: altitude, altitude_nature: nature, altitude_datum: "NGF", text: `Niveau ${nature} NGF ${level} : ${altitude}` });
/** A fictional two-zone set with an étage courant: SS1 brut, RDC, R+1 on two zones, R+7 standing for R+2 to R+6. */
const readings: LevelSheetReading[] = [
  { sheet: sheet(1, "SS1"), candidates: [line("SS1", 28.40, "brut")] },
  { sheet: sheet(2, "RDC"), candidates: [line("RDC", 31.2)] },
  { sheet: sheet(3, "R+1", "Z1"), candidates: [line("R+1", 34.35)] },
  { sheet: sheet(4, "R+1", "Z2"), candidates: [line("R+1", 34.35)] },
  { sheet: sheet(5, "R+7"), candidates: [line("R+7", 52.95)] },
];
const outcome = (): LevelReadingOutcome => ({ proposal_id: "11111111-1111-4111-8111-111111111111", expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  levels: proposeLevelStack(readings), sheets: 5, sheets_with_altitude: 5, unread: [] });
const empty = { ok: true as const, data: { revision: 0, levels: [], can_write: true } };

async function open(user: ReturnType<typeof userEvent.setup>) {
  render(<TakeoffBuildingLevels projectId={PROJECT} />);
  await user.click(screen.getByText("Niveaux du bâtiment", { selector: "summary" }));
  await screen.findByRole("button", { name: "Lire les niveaux du dossier" });
}

describe("Niveaux du bâtiment", () => {
  it("shows the stored stack when opened, without reading the plans", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue({ ok: true, data: { revision: 2, can_write: true, levels: [
      { id: "id-r1", building: "", level: "R+1", rank: 1, altitude_m: 34.35, altitude_nature: "fini", altitude_datum: "NGF", altitude_source: "value",
        proof_source_kind: null, proof_source_id: null, proof_content_hash: null, proof_page: null, proof_text: null, proof_document_name: "Coupe AA", plans: [] },
      { id: "id-rdc", building: "", level: "RDC", rank: 0, altitude_m: 31.2, altitude_nature: "fini", altitude_datum: "NGF", altitude_source: "value",
        proof_source_kind: null, proof_source_id: null, proof_content_hash: null, proof_page: null, proof_text: null, proof_document_name: null, plans: [] },
    ] } satisfies StoredLevelStack & { can_write: boolean } });
    await open(user);
    expect(actions.read).not.toHaveBeenCalled();
    expect(screen.getAllByRole("textbox", { name: /^Nom du niveau/ }).map((input) => (input as HTMLInputElement).value)).toEqual(["R+1", "RDC"]);
    expect(screen.getByText("Hauteur de RDC à R+1 : 3,15 m")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Enregistrer les niveaux" })).toHaveProperty("disabled", true);
  });

  it("says what to do next when no level is stored", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(empty);
    await open(user);
    expect(screen.getByText("Aucun niveau enregistré.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Lire les niveaux du dossier" })).toHaveProperty("disabled", false);
  });

  it("reads the levels from the top down, lets the member correct one, add the étage courant in one gesture and save", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(empty);
    actions.read.mockResolvedValue({ ok: true, data: outcome() });
    actions.save.mockImplementation(async (input: { levels: Array<{ level: string; rank: number; altitude_m: number | null }> }) => ({
      ok: true, data: { revision: 1, levels: input.levels.map((level, index) => ({ ...level, id: `id-${index}`, proof_source_kind: null, proof_source_id: null,
        proof_content_hash: null, proof_page: null, proof_text: null, proof_document_name: null, plans: [] })) },
    }));
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText(/5 feuilles lues, 5 avec une altitude/);
    const names = () => screen.getAllByRole("textbox", { name: /^Nom du niveau/ }).map((input) => (input as HTMLInputElement).value);
    expect(names()).toEqual(["R+7", "R+1", "RDC", "SS1"]);
    expect(screen.getByText("Hauteur de SS1 à RDC : 2,80 m — natures différentes (fini au-dessus, brut au-dessous)")).toBeTruthy();
    expect(screen.getByText(/PLB-R\+1-Z1\.pdf · p\. 1 · ind\. B · Z1/)).toBeTruthy();

    // A corrected altitude becomes a typed value.
    const altitude = screen.getByRole("textbox", { name: "Altitude du niveau RDC" });
    await user.clear(altitude);
    await user.type(altitude, "31,25");
    expect(within(altitude.closest("tr") as HTMLElement).getByText("Valeur saisie")).toBeTruthy();

    // The R+7 sheet stands for R+2 to R+6: one gesture.
    await user.click(within(screen.getByRole("textbox", { name: "Nom du niveau R+7" }).closest("tr") as HTMLElement).getByRole("button", { name: "Étage courant… depuis la feuille du niveau R+7" }));
    await user.type(screen.getByRole("textbox", { name: "De" }), "R+2");
    await user.type(screen.getByRole("textbox", { name: "À" }), "R+6");
    await user.click(screen.getByRole("button", { name: "Ajouter les niveaux" }));
    expect(names()).toEqual(["R+7", "R+6", "R+5", "R+4", "R+3", "R+2", "R+1", "RDC", "SS1"]);
    expect(within(screen.getByRole("textbox", { name: "Nom du niveau R+4" }).closest("tr") as HTMLElement).getByText(/Vaut pour : PLB-R\+7\.pdf/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    await screen.findByText("Niveaux enregistrés.");
    const sent = actions.save.mock.calls[0][0];
    expect(sent).toMatchObject({ projectId: PROJECT, expectedRevision: 0, proposalId: "11111111-1111-4111-8111-111111111111" });
    expect(sent.levels.map((level: { level: string; rank: number }) => [level.level, level.rank])).toEqual([
      ["R+7", 8], ["R+6", 7], ["R+5", 6], ["R+4", 5], ["R+3", 4], ["R+2", 3], ["R+1", 2], ["RDC", 1], ["SS1", 0]]);
    expect(sent.levels.find((level: { level: string }) => level.level === "RDC")).toMatchObject({ altitude_m: 31.25, altitude_source: "value",
      proof: { source_kind: "plan_file", page: 1, document_name: "PLB-RDC.pdf" } });
    expect(sent.levels.find((level: { level: string }) => level.level === "R+4")).toMatchObject({ altitude_m: null, altitude_source: "unknown",
      plans: [expect.objectContaining({ basis: "stands_for" })] });
  });

  it("keeps the member's edits on a revision conflict and offers to reload", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(empty);
    actions.read.mockResolvedValue({ ok: true, data: outcome() });
    actions.save.mockResolvedValue({ ok: false, error: { status: 409, code: "CONFLICT", retryable: false,
      message: "La pile des niveaux a été modifiée entre-temps, dans un autre onglet ou par un autre membre. Vos modifications restent affichées : rechargez la pile enregistrée pour les comparer." } });
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText(/5 feuilles lues/);
    const altitude = screen.getByRole("textbox", { name: "Altitude du niveau R+7" });
    await user.clear(altitude);
    await user.type(altitude, "53,05");
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    expect((await screen.findByRole("alert")).textContent).toContain("modifiée entre-temps");
    expect((screen.getByRole("textbox", { name: "Altitude du niveau R+7" }) as HTMLInputElement).value).toBe("53,05");
    actions.load.mockResolvedValue({ ok: true, data: { revision: 1, levels: [], can_write: true } });
    await user.click(screen.getByRole("button", { name: "Abandonner mes modifications et recharger" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Altitude du niveau R+7" })).toBeNull());
  });

  it("does not save two altitudes read for one level until the member chooses", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(empty);
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), levels: proposeLevelStack([
      { sheet: sheet(3, "R+1", "Z1"), candidates: [line("R+1", 34.35)] }, { sheet: sheet(4, "R+1", "Z2"), candidates: [line("R+1", 34.40)] },
    ]) } });
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText("Altitudes différentes lues : choisissez.");
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Choisissez l’altitude de R+1");
    expect(actions.save).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: /^Retenir 34,40 m/ }));
    expect((screen.getByRole("textbox", { name: "Altitude du niveau R+1" }) as HTMLInputElement).value).toBe("34,40");
  });

  it("shows the altitude of the variant chosen after a typed one", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(empty);
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), levels: proposeLevelStack([
      { sheet: sheet(3, "R+1", "Z1"), candidates: [line("R+1", 34.35)] }, { sheet: sheet(4, "R+1", "Z2"), candidates: [line("R+1", 34.40)] },
    ]) } });
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText("Altitudes différentes lues : choisissez.");
    const altitude = screen.getByRole("textbox", { name: "Altitude du niveau R+1" });
    await user.type(altitude, "34,50");
    await user.click(screen.getByRole("button", { name: /^Retenir 34,40 m/ }));
    expect((screen.getByRole("textbox", { name: "Altitude du niveau R+1" }) as HTMLInputElement).value).toBe("34,40");
  });

  it("locks the levels while they are being saved", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(empty);
    actions.read.mockResolvedValue({ ok: true, data: outcome() });
    let finish: (value: unknown) => void = () => undefined;
    actions.save.mockReturnValue(new Promise((done) => { finish = done; }));
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText(/5 feuilles lues/);
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    await screen.findByText("Enregistrement des niveaux…");
    for (const control of [screen.getByRole("textbox", { name: "Altitude du niveau RDC" }), screen.getByRole("textbox", { name: "Nom du niveau RDC" }),
      screen.getByRole("combobox", { name: "Nature de l’altitude du niveau RDC" }), screen.getByRole("button", { name: "Supprimer le niveau RDC" }),
      screen.getByRole("button", { name: "Monter le niveau RDC" }), screen.getByRole("button", { name: "Étage courant… depuis la feuille du niveau RDC" }),
      screen.getByRole("button", { name: "Ajouter le niveau" }), screen.getByRole("checkbox", { name: "Plusieurs bâtiments" })]) {
      expect(control).toHaveProperty("disabled", true);
    }
    finish({ ok: true, data: { revision: 1, levels: [] } });
    await screen.findByText("Niveaux enregistrés.");
  });

  it("lists the sheets that could not be read", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(empty);
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), levels: [], sheets: 0, sheets_with_altitude: 0,
      unread: [{ document_name: "PLB-R+3.pdf", page: 2, reason: "page illisible" }] } });
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Aucune feuille n’a pu être lue");
    expect(screen.getByText("PLB-R+3.pdf · p. 2 — page illisible")).toBeTruthy();
  });

  it("names the level on the étage courant button and says which altitude read is retained", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(empty);
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), levels: proposeLevelStack([
      { sheet: sheet(3, "R+1", "Z1"), candidates: [line("R+1", 34.35)] }, { sheet: sheet(4, "R+1", "Z2"), candidates: [line("R+1", 34.40)] },
    ]) } });
    await open(user);
    expect(screen.getByRole("status")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText("Altitudes différentes lues : choisissez.");
    expect(screen.getByRole("status").textContent).toMatch(/feuilles? lues?/);
    expect(screen.getByRole("button", { name: "Étage courant… depuis la feuille du niveau R+1" })).toBeTruthy();
    const second = screen.getByRole("button", { name: /^Retenir 34,40 m · fini · NGF \(1 feuille\) pour le niveau R\+1$/ });
    expect(second.getAttribute("aria-pressed")).toBe("false");
    await user.click(second);
    expect(screen.getByRole("button", { name: /^Retenir 34,40 m/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /^Retenir 34,35 m/ }).getAttribute("aria-pressed")).toBe("false");
  });
});

/** A level the server stored from an earlier reading (fictional values). */
function storedReading(id: string, level: string, rank: number, altitude: number, n: number): StoredLevel {
  const page = sheet(n, level);
  return { id, building: "", level, rank, altitude_m: altitude, altitude_nature: "fini", altitude_datum: "NGF", altitude_source: "reading",
    proof_source_kind: "plan_file", proof_source_id: page.source_id, proof_content_hash: page.content_hash, proof_page: 1,
    proof_text: `Niveau fini NGF ${level} : ${altitude}`, proof_document_name: page.document_name,
    plans: [{ source_kind: "plan_file", source_id: page.source_id, content_hash: page.content_hash, page: 1, document_name: page.document_name,
      plan_revision: "B", zone: null, basis: "printed" }] };
}
const storedStack = (revision = 1) => ({ ok: true as const, data: { revision, can_write: true, levels: [
  storedReading("00000000-0000-4000-8000-0000000000a1", "R+1", 1, 34.35, 3), storedReading("00000000-0000-4000-8000-0000000000a0", "RDC", 0, 31.2, 2),
] } });
const savedAs = (revision: number) => async (input: { levels: Array<Record<string, unknown>> }) => ({ ok: true, data: { revision,
  levels: storedStack().data.levels.map((level) => ({ ...level, altitude_m: (input.levels.find((sent) => sent.id === level.id)?.altitude_m ?? level.altitude_m) as number })) } });

describe("Niveaux du bâtiment: the reading's proposal", () => {
  it("saves the stored readings again without naming a proposal", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(storedStack());
    actions.save.mockImplementation(savedAs(2));
    await open(user);
    await user.click(screen.getByRole("button", { name: "Ajouter le niveau" }).closest("fieldset")!.querySelector("input")!);
    await user.keyboard("R+2");
    await user.click(screen.getByRole("button", { name: "Ajouter le niveau" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    await screen.findByText("Niveaux enregistrés.");
    expect(actions.save.mock.calls[0][0]).toMatchObject({ expectedRevision: 1, proposalId: null });
    expect(actions.save.mock.calls[0][0].levels.filter((level: { altitude_source: string }) => level.altitude_source === "reading")).toHaveLength(2);
  });

  it("forgets the proposal once the stack is saved", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(empty);
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), unread: [{ document_name: "PLB-R+3.pdf", page: 2, reason: "page illisible" }] } });
    actions.save.mockImplementationOnce(async (input: { levels: Array<Record<string, unknown>> }) => ({ ok: true, data: { revision: 1,
      levels: input.levels.map((level, index) => ({ ...level, id: `00000000-0000-4000-8000-00000000000${index}`, proof_source_kind: null, proof_source_id: null,
        proof_content_hash: null, proof_page: null, proof_text: null, proof_document_name: null, altitude_source: "value", plans: [] })) } }))
      .mockImplementationOnce(async () => ({ ok: true, data: { revision: 2, levels: [] } }));
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText("Feuilles non lues");
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    await screen.findByText("Niveaux enregistrés.");
    expect(actions.save.mock.calls[0][0].proposalId).toBe("11111111-1111-4111-8111-111111111111");
    expect(screen.queryByText("Feuilles non lues")).toBeNull();
    const altitude = screen.getByRole("textbox", { name: "Altitude du niveau RDC" });
    await user.clear(altitude);
    await user.type(altitude, "31,30");
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    await waitFor(() => expect(actions.save).toHaveBeenCalledTimes(2));
    expect(actions.save.mock.calls[1][0]).toMatchObject({ expectedRevision: 1, proposalId: null });
  });

  it("offers to read again or keep the altitudes as typed values once the reading has expired", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(storedStack());
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), levels: proposeLevelStack([{ sheet: sheet(3, "R+1"), candidates: [line("R+1", 34.40)] }]) } });
    actions.save.mockResolvedValueOnce({ ok: false, error: { status: 409, code: "TAKEOFF_LEVEL_READING_EXPIRED", retryable: false,
      message: "La lecture des niveaux a expiré (elle vaut deux heures). Relisez les plans du dossier, ou gardez ces altitudes comme valeurs saisies." } })
      .mockImplementationOnce(savedAs(2));
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText(/feuilles? lues?/);
    expect((screen.getByRole("textbox", { name: "Altitude du niveau R+1" }) as HTMLInputElement).value).toBe("34,40");
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    expect((await screen.findByRole("alert")).textContent).toContain("a expiré");
    expect(screen.getByRole("button", { name: "Relire les plans du dossier" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Garder ces altitudes comme valeurs saisies" }));
    expect(within(screen.getByRole("textbox", { name: "Altitude du niveau R+1" }).closest("tr") as HTMLElement).getByText("Valeur saisie")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    await screen.findByText("Niveaux enregistrés.");
    expect(actions.save.mock.calls[1][0]).toMatchObject({ proposalId: null });
    expect(actions.save.mock.calls[1][0].levels.find((level: { level: string }) => level.level === "R+1")).toMatchObject({ altitude_m: 34.40, altitude_source: "value" });
  });

  it("says so before sending when the reading expired on the screen", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(storedStack());
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), expires_at: new Date(Date.now() - 1000).toISOString(),
      levels: proposeLevelStack([{ sheet: sheet(3, "R+1"), candidates: [line("R+1", 34.40)] }]) } });
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText(/feuilles? lues?/);
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    expect((await screen.findByRole("alert")).textContent).toContain("a expiré");
    expect(actions.save).not.toHaveBeenCalled();
  });

  it("names the live proposal for a typed altitude on a level whose sheet the stored stack does not link", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(storedStack());
    // The R+2 sheet prints no altitude: the level comes with its plan and no altitude.
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), levels: proposeLevelStack([{ sheet: sheet(6, "R+2"), candidates: [] }]) } });
    actions.save.mockImplementation(async () => ({ ok: true, data: { revision: 2, levels: storedStack().data.levels } }));
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText(/feuilles? lues?/);
    const altitude = screen.getByRole("textbox", { name: "Altitude du niveau R+2" });
    await user.type(altitude, "37,50");
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    await screen.findByText("Niveaux enregistrés.");
    expect(actions.save.mock.calls[0][0]).toMatchObject({ proposalId: "11111111-1111-4111-8111-111111111111" });
    expect(actions.save.mock.calls[0][0].levels.find((level: { level: string }) => level.level === "R+2")).toMatchObject({ altitude_m: 37.5,
      altitude_source: "value", plans: [expect.objectContaining({ page: 1, basis: "printed" })] });
  });

  it("asks to read again or keep the values when that typed altitude's reading has expired", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(storedStack());
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), expires_at: new Date(Date.now() - 1000).toISOString(),
      levels: proposeLevelStack([{ sheet: sheet(6, "R+2"), candidates: [] }]) } });
    actions.save.mockImplementation(async () => ({ ok: true, data: { revision: 2, levels: storedStack().data.levels } }));
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    await screen.findByText(/feuilles? lues?/);
    await user.type(screen.getByRole("textbox", { name: "Altitude du niveau R+2" }), "37,50");
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    expect((await screen.findByRole("alert")).textContent).toContain("a expiré");
    expect(actions.save).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Relire les plans du dossier" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Garder ces altitudes comme valeurs saisies" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer les niveaux" }));
    await screen.findByText("Niveaux enregistrés.");
    expect(actions.save.mock.calls[0][0]).toMatchObject({ proposalId: null });
    expect(actions.save.mock.calls[0][0].levels.find((level: { level: string }) => level.level === "R+2")).toMatchObject({ altitude_m: 37.5,
      altitude_source: "value", proof: null, plans: [] });
  });

  it("turns a reading into a typed value when the member renames its level", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue(storedStack());
    await open(user);
    const name = screen.getByRole("textbox", { name: "Nom du niveau R+1" });
    await user.clear(name);
    await user.type(name, "R+2");
    expect(within(name.closest("tr") as HTMLElement).getByText("Valeur saisie")).toBeTruthy();
  });

  it("says which readings it could not attribute to one of several buildings", async () => {
    const user = userEvent.setup();
    actions.load.mockResolvedValue({ ok: true, data: { revision: 1, can_write: true, levels: [
      { ...storedReading("00000000-0000-4000-8000-0000000000b1", "R+1", 0, 34.35, 3), building: "A" },
      { ...storedReading("00000000-0000-4000-8000-0000000000b2", "R+1", 0, 34.8, 4), building: "B" },
    ] } });
    actions.read.mockResolvedValue({ ok: true, data: { ...outcome(), levels: proposeLevelStack([{ sheet: sheet(3, "R+1"), candidates: [line("R+1", 34.40)] }]) } });
    await open(user);
    await user.click(screen.getByRole("button", { name: "Lire les niveaux du dossier" }));
    expect(await screen.findByText(/Altitudes lues non attribuées : R\+1/)).toBeTruthy();
  });
});
