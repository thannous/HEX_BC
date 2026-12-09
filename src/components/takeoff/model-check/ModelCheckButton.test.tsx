import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_MEMBER } from "@/lib/takeoff/item-table.test-fixtures";

import { ModelCheckButton } from "./ModelCheckButton";

const PROJECT_ID = "7c1e0000-0000-4000-8000-000000000020";
const accepted = { kind: "accepted" as const, revision: 1, actorId: FIXTURE_MEMBER, at: "2026-11-22T09:00:00.000Z" };

/** A fictional table of postes: one EUH stack measured and accepted on the RDC plan (« A · RDC »). */
function table() {
  const answer = fixtureAnswer("measured", 12);
  const metres = { ...answer, quantity: { quantity: 12, unit: "ml" }, observations: answer.observations.map((observation) => ({
    ...observation, unit: "ml", row: { quantity: 12, unit: "ml", isVerified: true, isExcluded: false } })) };
  const response = fixtureItemTable({ items: [fixturePoste(1, "Chute EUH PVC Ø100", { expectedUnit: "ml" })],
    readings: [fixtureReading(1, "plan-rdc", metres, accepted)] });
  return { ...response, facets: { ...response.facets, locations: [{ value: "A|RDC", label: "A · RDC", count: 1 }] } };
}

const MODEL_CSV = "﻿niveau;perimetre;categorie_ou_reseau;diametre_ou_epaisseur_mm;nombre;longueur_etage_m\r\n"
  + "RDC;oui;Tube EUH;100;8;10\r\nRDC;oui;Tube SPK;50;3;40\r\n";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ModelCheckButton", () => {
  it("compares the model read in the browser with the retained takeoff, out of the agent's reach, sending nothing of the file", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ ok: true, data: table() }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ModelCheckButton projectId={PROJECT_ID} />);

    fireEvent.click(screen.getByRole("button", { name: /Comparer à la maquette/ }));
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

  it("names a file that is not a model export", async () => {
    vi.stubGlobal("fetch", vi.fn());
    render(<ModelCheckButton projectId={PROJECT_ID} />);
    fireEvent.click(screen.getByRole("button", { name: /Comparer à la maquette/ }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.change(dialog.querySelector("input[type=file]")!, { target: { files: [new File(["designation;quantite\nTube;3\n"], "autre.csv")] } });

    expect((await within(dialog).findByRole("alert")).textContent).toMatch(/Colonnes introuvables/);
  });

  // Every model line in every poste's list would be postes × lines options at once: one poste's list is mounted at a time.
  it("mounts a poste's list of model lines only when the estimator changes it", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ ok: true, data: table() }), { status: 200, headers: { "Content-Type": "application/json" } })));
    render(<ModelCheckButton projectId={PROJECT_ID} />);
    fireEvent.click(screen.getByRole("button", { name: /Comparer à la maquette/ }));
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
