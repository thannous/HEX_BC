import { cleanup, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StoredVerticalRegister, VerticalLevel } from "@/lib/takeoff/vertical-register";

import { TakeoffVerticalRegister } from "./TakeoffVerticalRegister";

const actions = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-vertical-register", () => ({
  loadTakeoffVerticalRegisterAction: actions.load,
  saveTakeoffVerticalRegisterAction: actions.save,
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(), usePathname: () => "/dashboard/affaires/x/takeoff/liaisons-verticales" }));

afterEach(cleanup);
beforeEach(() => {
  for (const action of Object.values(actions)) action.mockReset();
});

const PROJECT = "00000000-0000-4000-8000-000000000020";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** A fictional stack: RDC, R+1 and R+2 in NGF. */
const levels: VerticalLevel[] = [
  { id: id(1), building: "", level: "RDC", rank: 0, altitude_m: 31.2, altitude_nature: "fini", altitude_datum: "NGF" },
  { id: id(2), building: "", level: "R+1", rank: 1, altitude_m: 34.35, altitude_nature: "fini", altitude_datum: "NGF" },
  { id: id(3), building: "", level: "R+2", rank: 2, altitude_m: 37.5, altitude_nature: "fini", altitude_datum: "NGF" },
];
const storedRun = (n: number, bottom: number, top: number, extra = 0) => ({ id: id(n), position: 0, bottom_level_id: id(bottom),
  bottom_level_label: levels[bottom - 1].level, top_level_id: id(top), top_level_label: levels[top - 1].level, crosses_top_slab: true,
  typed_height_m: null, extra_length_m: extra, extra_note: extra ? "Raccordement" : null, material: "PVC", diameter: "100" });
const stored: StoredVerticalRegister & { can_write: boolean } = {
  revision: 3, stack_revision: 2, levels, can_write: true,
  shafts: [{ id: id(10), number: 1, label: "Noyau" }],
  verticals: [
    { id: id(20), nature: "EU", number: "1", shaft_id: id(10), rank: 0, note: null, set_by: id(9), set_at: "2026-12-01T00:00:00Z", runs: [storedRun(30, 1, 3, 0.5)] },
    { id: id(21), nature: "EU", number: "2", shaft_id: id(10), rank: 1, note: null, set_by: id(9), set_at: "2026-12-01T00:00:00Z", runs: [storedRun(31, 1, 2)] },
  ],
};

/** One entry of a vertical's « … » menu. */
async function choose(user: ReturnType<typeof userEvent.setup>, vertical: string, action: string) {
  await user.click(screen.getByRole("button", { name: `Actions pour ${vertical}` }));
  await user.click(await screen.findByRole("menuitem", { name: action }));
}

describe("Liaisons verticales", () => {
  it("shows each tronçon's calculation, the subtotal under its gaine and the affaire's totals", () => {
    render(<TakeoffVerticalRegister projectId={PROJECT} initial={stored} />);
    expect(screen.getByText("R+2 (37,50) − RDC (31,20) = 6,30 + 0,50 (Raccordement) = 6,80 m")).toBeTruthy();
    expect(screen.getByText("R+1 (34,35) − RDC (31,20) = 3,15 m")).toBeTruthy();
    const subtotal = screen.getByRole("table", { name: "Sous-total GT 1" });
    expect(within(subtotal).getAllByRole("row")[1].textContent).toBe("EUPVC10029,953aucun");
    expect(within(screen.getByRole("table", { name: /^Totaux de l’affaire/ })).getAllByRole("row")[1].textContent).toBe("EUPVC10029,953aucun");
    expect(screen.getByRole("button", { name: "Enregistrer les liaisons verticales" })).toHaveProperty("disabled", true);
  });

  it("explains on demand where the heights come from and how a total reaches a poste", async () => {
    const user = userEvent.setup();
    render(<TakeoffVerticalRegister projectId={PROJECT} initial={stored} />);
    await user.click(screen.getByRole("button", { name: "D’où viennent les hauteurs" }));
    expect(await screen.findByText("Les totaux s’ajoutent à un poste depuis son détail.")).toBeVisible();
  });

  it("adds a series in a new gaine, announced before, with the proposed tronçon, and saves it", async () => {
    const user = userEvent.setup();
    actions.save.mockResolvedValue({ ok: true, data: { ...stored, revision: 4 } });
    render(<TakeoffVerticalRegister projectId={PROJECT} initial={{ ...stored, shafts: [], verticals: [] }} />);
    await user.clear(screen.getByRole("textbox", { name: "Nombre" }));
    await user.type(screen.getByRole("textbox", { name: "Nombre" }), "3");
    await user.selectOptions(screen.getByRole("combobox", { name: "Gaine" }), "new");
    expect(screen.getByText(/^Ajoutera EU\.1 à EU\.3/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Ajouter 3 liaisons" }));
    expect(screen.getAllByRole("article").map((article) => article.getAttribute("aria-label"))).toEqual(["Liaison EU.1", "Liaison EU.2", "Liaison EU.3"]);
    expect(screen.getAllByText("R+2 (37,50) − RDC (31,20) = 6,30 m")).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Enregistrer les liaisons verticales" }));
    const sent = actions.save.mock.calls[0][0];
    expect(sent).toMatchObject({ projectId: PROJECT, expectedRevision: 3, expectedStackRevision: 2, shafts: [{ id: null, number: 1, label: null }] });
    expect(sent.verticals.map((vertical: { number: string; shaft: number; runs: unknown[] }) => [vertical.number, vertical.shaft, vertical.runs]))
      .toEqual(["1", "2", "3"].map((number) => [number, 1, [expect.objectContaining({ bottom_level_id: id(1), top_level_id: id(3) })]]));
  });

  it("asks before removing a vertical, naming what goes with it", async () => {
    const user = userEvent.setup();
    render(<TakeoffVerticalRegister projectId={PROJECT} initial={stored} />);
    await choose(user, "EU.1", "Supprimer la liaison");
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Supprimer la liaison EU.1 ?");
    expect(dialog.textContent).toContain("Son tronçon est supprimé avec elle.");
    await user.click(within(dialog).getByRole("button", { name: "Garder" }));
    expect(screen.getAllByRole("article")).toHaveLength(2);
    await choose(user, "EU.1", "Supprimer la liaison");
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Supprimer la liaison" }));
    expect(screen.getAllByRole("article").map((article) => article.getAttribute("aria-label"))).toEqual(["Liaison EU.2"]);
  });

  it("forgets an invalid height typed in a tronçon removed since, and saves", async () => {
    const user = userEvent.setup();
    actions.save.mockResolvedValue({ ok: true, data: { ...stored, revision: 4, verticals: [stored.verticals[1]] } });
    render(<TakeoffVerticalRegister projectId={PROJECT} initial={stored} />);
    await user.type(screen.getByRole("textbox", { name: "Hauteur saisie du tronçon 1 de EU.1" }), "2,805");
    await user.type(screen.getByRole("textbox", { name: "Complément du tronçon 1 de EU.1" }), "x");
    await choose(user, "EU.1", "Supprimer la liaison");
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Supprimer la liaison" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer les liaisons verticales" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(actions.save).toHaveBeenCalledTimes(1);
    expect(actions.save.mock.calls[0][0].verticals.map((vertical: { number: string }) => vertical.number)).toEqual(["2"]);
  });

  it("refuses to copy the table while a height shown is invalid, then copies once corrected", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    render(<TakeoffVerticalRegister projectId={PROJECT} initial={stored} />);
    const height = screen.getByRole("textbox", { name: "Hauteur saisie du tronçon 1 de EU.1" });
    await user.type(height, "2,805");
    await user.click(screen.getByRole("button", { name: "Copier le tableau" }));
    expect(screen.getByRole("alert").textContent).toContain("corrigez-le avant de copier le tableau");
    expect(writeText).not.toHaveBeenCalled();
    await user.clear(height);
    await user.type(height, "2,80");
    await user.click(screen.getByRole("button", { name: "Copier le tableau" }));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText.mock.calls[0][0]).toContain("\t2,80\tsaisie\t");
    writeText.mockRestore();
  });

  it("names a changed invalid route next to its vertical before sending, and saves an unchanged one back", async () => {
    const user = userEvent.setup();
    const moved = { ...stored, verticals: [...stored.verticals,
      { id: id(22), nature: "EU", number: "3", shaft_id: id(10), rank: 2, note: null, set_by: id(9), set_at: "2026-12-01T00:00:00Z", runs: [storedRun(32, 3, 1)] }] };
    actions.save.mockResolvedValue({ ok: true, data: { ...moved, revision: 4 } });
    render(<TakeoffVerticalRegister projectId={PROJECT} initial={moved} />);
    expect(within(screen.getByRole("article", { name: "Liaison EU.3" })).getByText(/^Tracé invalide \(tronçon descendant\)/)).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: "Note de EU.3" }), "Inversée au cadrage");
    await user.click(screen.getByRole("button", { name: "Enregistrer les liaisons verticales" }));
    expect(actions.save).toHaveBeenCalledTimes(1);

    await user.selectOptions(screen.getByRole("combobox", { name: "Niveau bas du tronçon 1 de EU.2" }), id(3));
    expect(within(screen.getByRole("article", { name: "Liaison EU.2" })).getByText(/^Tracé à corriger avant d’enregistrer \(tronçon descendant\)/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Enregistrer les liaisons verticales" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Tracé à corriger : EU.2 (tronçon descendant).");
    expect(actions.save).toHaveBeenCalledTimes(1);
  });

  it("duplicates a vertical with the next free number and offers to reload on a conflict", async () => {
    const user = userEvent.setup();
    actions.save.mockResolvedValue({ ok: false, error: { status: 409, code: "CONFLICT", retryable: false,
      message: "Les liaisons verticales ou les niveaux du bâtiment ont été modifiés entre-temps." } });
    render(<TakeoffVerticalRegister projectId={PROJECT} initial={stored} />);
    await choose(user, "EU.1", "Dupliquer");
    expect(screen.getAllByRole("article").map((article) => article.getAttribute("aria-label"))).toEqual(["Liaison EU.1", "Liaison EU.3", "Liaison EU.2"]);
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Niveau bas du tronçon 1 de EU.3"));
    await user.click(screen.getByRole("button", { name: "Enregistrer les liaisons verticales" }));
    expect((await screen.findByRole("alert")).textContent).toContain("modifiés entre-temps");
    expect(screen.getByRole("button", { name: "Abandonner mes modifications et recharger" })).toBeTruthy();
  });

  it("is read only for a member who may not save, and says where the levels come from when there are none", () => {
    render(<TakeoffVerticalRegister projectId={PROJECT} initial={{ ...stored, levels: [], can_write: false }} />);
    expect(screen.queryByRole("button", { name: "Enregistrer les liaisons verticales" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Ajouter une liaison verticale" })).toBeNull();
    expect(screen.getByText(/Lecture seule/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Ouvrir la préparation du métré" }).getAttribute("href")).toContain("metreOptions=1");
  });
});
