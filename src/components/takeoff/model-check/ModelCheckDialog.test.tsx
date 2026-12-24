import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_MEMBER } from "@/lib/takeoff/item-table.test-fixtures";
import * as comparison from "@/lib/takeoff/model-check/model-comparison";
import { REGISTERED_AXES_HEADINGS } from "@/lib/takeoff/model-check/registered-axes";
import { rectangleOutline } from "@/lib/takeoff/shared-bands/geometry";

import { TakeoffMoreActions } from "../TakeoffMoreActions";
import { ModelCheckTable } from "./ModelCheckTable";

const PROJECT_ID = "7c1e0000-0000-4000-8000-000000000020";
const accepted = { kind: "accepted" as const, revision: 1, actorId: FIXTURE_MEMBER, at: "2026-11-22T09:00:00.000Z" };

/** A fictional table of postes: one EUH stack measured and accepted on the RDC plan (« A · RDC »). */
function table() {
  const answer = fixtureAnswer("measured", 12);
  const metres = { ...answer, quantity: { quantity: 12, unit: "ml" }, observations: answer.observations.map((observation) => ({
    ...observation, unit: "ml", row: { quantity: 12, unit: "ml", isVerified: true, isExcluded: false } })) };
  const response = fixtureItemTable({ items: [fixturePoste(1, "Chute EUH PVC Ø100", { expectedUnit: "ml" })],
    readings: [fixtureReading(1, "plan-rdc", metres, accepted)] });
  return { ...response, projectId: PROJECT_ID, facets: { ...response.facets, locations: [{ value: "A|RDC", label: "A · RDC", count: 1 }] } };
}

const MODEL_CSV = "﻿niveau;perimetre;categorie_ou_reseau;diametre_ou_epaisseur_mm;nombre;longueur_etage_m\r\n"
  + "RDC;oui;Tube EUH;100;8;10\r\nRDC;oui;Tube SPK;50;3;40\r\n";

/** « Plus », then « Comparer à la maquette ». */
async function openComparison() {
  await userEvent.click(screen.getByRole("button", { name: /^Plus/ }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Comparer à la maquette" }));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps all quantities, a focused note and the last partial group in a large comparison", async () => {
  const observed: HTMLTableSectionElement[] = [];
  const disconnect = vi.fn();
  let deliver!: (groups: { target: HTMLTableSectionElement; borderBoxSize: { blockSize: number }[] }[]) => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: typeof deliver) { deliver = callback; }
    observe(group: HTMLTableSectionElement) { observed.push(group); }
    disconnect = disconnect;
  });
  const rows = Array.from({ length: 257 }, (_, index): comparison.ModelCheckRow => ({
    id: String(index), levelKey: index < 128 ? "a" : "b", levelLabel: index < 128 ? "RDC" : "R+1",
    label: `Tube ${index}`, measure: "length", unit: "m", takeoff: 1, model: 1, gap: 0, gapPercent: 0,
    status: "ok", postes: [], partial: false, modelMissing: 0,
  }));
  const onNoteChange = vi.fn();
  const view = render(<ModelCheckTable rows={rows} notes={{}} onNoteChange={onNoteChange} />);
  const element = view.container.querySelector("table")!;
  expect(observed).toHaveLength(3);
  expect(observed.map((group) => group.rows.length)).toEqual([32, 32, 32]);
  deliver(observed.map((target, index) => ({ target, borderBoxSize: [{ blockSize: index === 1 ? 6400 : 960 }] })));
  await waitFor(() => expect(element.style.getPropertyValue("--observed-row-size")).toBe("30px"));
  const input = screen.getByRole("textbox", { name: "Note du niveau R+1" });
  input.focus();
  fireEvent.input(input, { target: { value: "Vérifier" } });
  expect(onNoteChange).toHaveBeenCalledWith("b", "Vérifier");
  view.rerender(<ModelCheckTable rows={rows} notes={{ b: "Vérifier" }} onNoteChange={onNoteChange} />);
  expect(input).toHaveFocus();
  expect(input).toHaveValue("Vérifier");
  expect(disconnect).not.toHaveBeenCalled();
  expect(Array.from(element.querySelectorAll("tr[data-status]"), (row) => row.firstElementChild?.textContent))
    .toEqual(rows.map((row) => row.label));
  expect(element.tBodies[element.tBodies.length - 1].rows).toHaveLength(1);
  // Three single-line levels are data groups too, even if a large level follows.
  const scattered = rows.map((row, i) => ({ ...row, levelKey: i < 3 ? String(i) : "all" }));
  view.rerender(<ModelCheckTable rows={scattered} notes={{}} onNoteChange={onNoteChange} />);
  expect(disconnect).toHaveBeenCalledOnce();
  expect(observed.slice(3).map((group) => group.rows.length)).toEqual([1, 1, 1]);
  expect(observed.slice(3).every((group) => group.rows[0].hasAttribute("data-status"))).toBe(true);
  // Keep the last screen ready even if the table ends with several tiny levels.
  const shortTail = rows.map((row, i) => ({ ...row, levelKey: i < 254 ? "all" : String(i) }));
  view.rerender(<ModelCheckTable rows={shortTail} notes={{}} onNoteChange={onNoteChange} />);
  const atEnd = element.querySelectorAll("tbody[data-table-end] tr[data-status]");
  expect(atEnd.length).toBeGreaterThanOrEqual(64);
  expect(atEnd.length).toBeLessThan(96);
  expect(atEnd[atEnd.length - 1].textContent).toContain("Tube 256");
  view.rerender(<ModelCheckTable rows={rows.slice(0, 3)} notes={{}} onNoteChange={onNoteChange} />);
  expect(disconnect).toHaveBeenCalledTimes(3);
  expect(element.style.getPropertyValue("--observed-row-size")).toBe("");
  expect(element.tBodies).toHaveLength(1);
});

describe("ModelCheckDialog", () => {
  it("shows aggregate exports as gross and compares clipped axes only after the scopes are verified", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ ok: true, data: table() }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const hash = "a".repeat(64);
    const load = async () => ({ ok: true as const, data: { confirmed: true, areas: [{
      id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: "plan-rdc", source_sha256: hash, page: 1,
      label: "Local fictif", mode: "exclude" as const, outline: rectangleOutline({ x: 0.4, y: 0.1 }, { x: 0.6, y: 0.9 }),
    }], sheets: [{ hash, pages: [1], count: 1 }] } });
    render(<TakeoffMoreActions links={[]} projectId={PROJECT_ID} loadComparisonAreas={load} />);
    await openComparison();
    const dialog = await screen.findByRole("dialog");
    const input = dialog.querySelector<HTMLInputElement>("input[type=file]")!;
    fireEvent.change(input, { target: { files: [new File([MODEL_CSV], "totaux.csv")] } });
    expect(await within(dialog).findByText(/Longueurs brutes de l’export/)).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Exporter en CSV" })).toBeNull();

    const axes = `${REGISTERED_AXES_HEADINGS}\naxe-1;${hash};1;RDC;EUH;100;10;0;0,5;1;0,5`;
    fireEvent.change(input, { target: { files: [new File([axes], "axes-recalés.csv")] } });
    const verified = await within(dialog).findByRole("checkbox", { name: /J’ai vérifié le recalage/ });
    expect(within(dialog).queryByRole("button", { name: "Exporter en CSV" })).toBeNull();
    fireEvent.click(verified);
    const row = (await within(dialog).findAllByText("Tube EUH · Ø 100")).find((element) => element.tagName === "TD")!;
    expect(within(row.closest("tr")!).getAllByRole("cell").slice(1, 5).map((cell) => cell.textContent))
      .toEqual(["12 m", "8 m", "+4 m", "+50 %"]);
  });

  it("compares the model read in the browser with the retained takeoff, out of the agent's reach, sending nothing of the file", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ ok: true, data: table() }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    render(<TakeoffMoreActions links={[]} projectId={PROJECT_ID} />);

    await openComparison();
    const dialog = await screen.findByRole("dialog");
    expect(dialog.hasAttribute("data-agent-hidden")).toBe(true);
    expect(dialog.hasAttribute("data-agent-secret")).toBe(true);

    const input = dialog.querySelector<HTMLInputElement>("input[type=file]")!;
    fireEvent.change(input, { target: { files: [new File([MODEL_CSV], "maquette-fictive.csv", { type: "text/csv" })] } });

    // The correspondences' select names the line too: the comparison's own cell is the one compared.
    const row = (await within(dialog).findAllByText("Tube EUH · Ø 100")).find((element) => element.tagName === "TD")!;
    const cells = within(row.closest("tr")!).getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells.slice(1, 6)).toEqual(["12 m", "10 m", "+2 m", "+20 %", "Écart au-delà du seuil"]);
    // The sprinkler is excluded by default: no row, its box ticked.
    expect(within(dialog).queryAllByText("Tube SPK · Ø 50").filter((element) => element.tagName === "TD")).toEqual([]);
    expect(within(dialog).getByRole("checkbox", { name: /SPK/ })).toHaveProperty("checked", true);

    // Only the table of postes was read; nothing of the model left the browser.
    expect(fetchMock).toHaveBeenCalled();
    for (const [url, init] of fetchMock.mock.calls) {
      expect(String(url)).toContain(`/api/affaires/${PROJECT_ID}/takeoff/items?`);
      expect(init?.method ?? "GET").toBe("GET");
      expect(init?.body ?? null).toBeNull();
    }

    fireEvent.input(within(dialog).getByRole("textbox", { name: /Seuil d’écart/ }), { target: { value: "25" } });
    await waitFor(() => expect(within(row.closest("tr")!).getByText("Dans le seuil")).toBeTruthy());
  });

  it("reuses the matched postes across edits, and keeps notes when the flagged row is hidden", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ ok: true, data: table() }), { status: 200, headers: { "Content-Type": "application/json" } })));
    render(<TakeoffMoreActions links={[]} projectId={PROJECT_ID} />);
    await openComparison();
    const element = await screen.findByRole("dialog");
    const dialog = within(element);
    fireEvent.change(element.querySelector("input[type=file]")!, { target: { files: [new File([MODEL_CSV], "mesure.csv")] } });
    const row = () => dialog.queryAllByText("Tube EUH · Ø 100").find((el) => el.tagName === "TD")?.closest("tr");
    await waitFor(() => expect(row()?.dataset.status).toBe("gap"));
    const build = vi.spyOn(comparison, "buildModelCheck");
    try {
      const threshold = dialog.getByRole("textbox", { name: /Seuil d’écart/ });
      const note = () => dialog.getByRole("textbox", { name: /Note du niveau/ });
      fireEvent.input(note(), { target: { value: "Tube à confirmer" } });
      fireEvent.input(threshold, { target: { value: "20" } });
      expect(row()?.dataset.status).toBe("ok");
      fireEvent.click(dialog.getByRole("checkbox", { name: /Seulement les lignes/ }));
      expect(row()).toBeUndefined();
      fireEvent.input(threshold, { target: { value: "19,99" } });
      expect(row()?.dataset.status).toBe("gap");
      expect(note()).toHaveProperty("value", "Tube à confirmer");
      fireEvent.input(threshold, { target: { value: "" } });
      expect(threshold.getAttribute("aria-invalid")).toBe("true");
      expect(row()?.dataset.status).toBe("gap");
      expect(build).not.toHaveBeenCalled();
      fireEvent.click(dialog.getByRole("checkbox", { name: /SPK/ }));
      expect(build).toHaveBeenCalled();
      expect(dialog.getByText("Tube SPK · Ø 50", { selector: "td" })).toBeTruthy();
    } finally {
      build.mockRestore();
    }
  });

  it("reads the accents of an export saved in Windows-1252", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ ok: true, data: table() }), { status: 200, headers: { "Content-Type": "application/json" } })));
    render(<TakeoffMoreActions links={[]} projectId={PROJECT_ID} />);
    await openComparison();
    const dialog = await screen.findByRole("dialog");
    const text = "niveau;categorie_ou_reseau;diametre;nombre\nRDC;Té coudé;100;2\n";
    const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0));

    fireEvent.change(dialog.querySelector("input[type=file]")!, { target: { files: [new File([bytes], "maquette-fictive.csv")] } });

    expect((await within(dialog).findAllByText("Té coudé · Ø 100")).length).toBeGreaterThan(0);
  });

  it("names a file that is not a model export", async () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<TakeoffMoreActions links={[]} projectId={PROJECT_ID} />);
    await openComparison();
    const dialog = await screen.findByRole("dialog");

    fireEvent.change(dialog.querySelector("input[type=file]")!, { target: { files: [new File(["designation;quantite\nTube;3\n"], "autre.csv")] } });

    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/Colonnes introuvables/);
  });

  // Every model line in every poste's list would be postes × lines options at once: one poste's list is mounted at a time.
  it("mounts a poste's list of model lines only when the estimator changes it", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ ok: true, data: table() }), { status: 200, headers: { "Content-Type": "application/json" } })));
    render(<TakeoffMoreActions links={[]} projectId={PROJECT_ID} />);
    await openComparison();
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(dialog.querySelector("input[type=file]")!, {
      target: { files: [new File([MODEL_CSV], "maquette-fictive.csv", { type: "text/csv" })] } });

    fireEvent.click(await within(dialog).findByRole("button", { name: /^Correspondances/ }));
    const change = await within(dialog).findByRole("button", { name: /^Ligne de la maquette pour Chute EUH PVC Ø100 : Automatique : Tube EUH · Ø 100\. Changer$/ });
    expect(within(dialog).queryByRole("combobox", { name: /^Ligne de la maquette pour/ })).toBeNull();
    fireEvent.click(change);
    const list = within(dialog).getByRole("combobox", { name: "Ligne de la maquette pour Chute EUH PVC Ø100" });
    expect(list).toHaveFocus();
    fireEvent.change(list, { target: { value: "__none" } });
    expect(within(dialog).queryByRole("combobox", { name: /^Ligne de la maquette pour/ })).toBeNull();
    expect(within(dialog).getByRole("button", { name: /^Ligne de la maquette pour Chute EUH PVC Ø100 : Non rapproché\. Changer$/ })).toBeTruthy();

    // Another file: the correspondence chosen for the file replaced goes, the poste is matched afresh.
    fireEvent.change(dialog.querySelector("input[type=file]")!, {
      target: { files: [new File([MODEL_CSV.replace("Tube EUH", "Tuyau EUH")], "maquette-fictive-2.csv", { type: "text/csv" })] } });
    expect(await within(dialog).findByRole("button",
      { name: /^Ligne de la maquette pour Chute EUH PVC Ø100 : Automatique : Tuyau EUH · Ø 100\. Changer$/ })).toBeTruthy();
  });
});
