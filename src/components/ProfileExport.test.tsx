import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { ProfileExport } from "@/app/dashboard/profile/ProfileExport";
import { downloadBlob } from "@/lib/browser-download";
import { INCOMPLETE_QUOTES_HEADER } from "@/lib/profile-export/selection";

vi.mock("@/lib/browser-download", () => ({ downloadBlob: vi.fn() }));

const owner = { tenantId: "company", role: "engineer", userId: "person", takeoffEnabled: true } as const;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("keeps changes local, distinguishes partial groups and allows an empty selection", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<ProfileExport {...owner} />);
  expect(screen.getByRole("button", { name: "Métier + devis" })).toHaveAttribute("aria-pressed", "true");
  await user.click(screen.getByRole("button", { name: "Tout" }));
  expect(screen.getByText("12 rubriques")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Métier" }));
  const edit = screen.getByRole("button", { name: "Personnaliser Bibliothèque métier" });
  await user.click(edit);
  await user.click(screen.getByRole("checkbox", { name: "Articles" }));
  await user.click(screen.getByRole("button", { name: "Annuler" }));
  expect(screen.getByText("3 rubriques")).toBeVisible();
  await user.click(edit);
  await user.click(screen.getByRole("checkbox", { name: "Tarifs fournisseurs" }));
  await user.click(screen.getByRole("button", { name: "Confirmer" }));
  const checkbox = screen.getByRole("checkbox", { name: "Bibliothèque métier" });
  expect(checkbox).toBePartiallyChecked();
  await user.click(checkbox);
  expect(checkbox).toBeChecked();
  await user.click(checkbox);
  expect(screen.getByRole("button", { name: "Télécharger le ZIP" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Voir les fichiers" })).toBeDisabled();
  expect(fetch).not.toHaveBeenCalled();
});

it("lists and previews real file names before requesting the selected ZIP", async () => {
  const file = { name: "Bibliotheque/Articles.xlsx", detail: "Références" };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ files: [file, { name: "Inventaire.txt", detail: "Contenu" }], notes: [], quotes: [] }))
    .mockResolvedValueOnce(Response.json({ sheets: [{ name: "Articles", rows: [["Tube démo"]] }] }))
    .mockResolvedValueOnce(new Response("zip", { headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="MG1_Bibliotheque-metier_2026-03-26_10h20m00_9f12bc1571e452a2.zip"',
    } }));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<ProfileExport {...owner} />);
  await user.click(screen.getByRole("button", { name: "Métier" }));
  await user.click(screen.getByRole("button", { name: "Voir les fichiers" }));
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(dialog.getByRole("button", { name: /Articles.xlsx/ }));
  expect(await dialog.findByText("Tube démo")).toBeVisible();
  await user.click(dialog.getByRole("button", { name: "Retour aux fichiers" }));
  await user.click(dialog.getByRole("button", { name: "Télécharger le ZIP" }));
  await waitFor(() => expect(downloadBlob).toHaveBeenCalledWith(
    expect.anything(), "MG1_Bibliotheque-metier_2026-03-26_10h20m00_9f12bc1571e452a2.zip",
  ));
  const requests = fetch.mock.calls.map(([, options]) => JSON.parse(options.body));
  expect(requests.map(r => r.mode)).toEqual(["inventory", "preview", "archive"]);
  expect(requests[1].file).toBe(file.name);
  expect(requests[2]).toMatchObject({ items: ["articles", "assemblies", "prices"], userId: "person", tenantId: "company" });
});

it.each([
  ["2", "2 devis sont incomplets dans l'archive : voir Inventaire.txt."],
  ["1", "1 devis est incomplet dans l'archive : voir Inventaire.txt."],
  ["0", null],
])("says beside the download how many quotes it holds only in part (%s)", async (count, told) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("zip", { headers: {
    "Content-Type": "application/zip", [INCOMPLETE_QUOTES_HEADER]: count,
  } })));
  const user = userEvent.setup();
  render(<ProfileExport {...owner} />);
  await user.click(screen.getByRole("button", { name: "Télécharger le ZIP" }));
  expect(await screen.findByText("Téléchargement lancé")).toBeVisible();
  if (told) expect(screen.getByText(told)).toBeVisible();
  else expect(screen.queryByText(/dans l'archive/)).toBeNull();
  // Another selection is another archive.
  await user.click(screen.getByRole("button", { name: "Métier" }));
  expect(screen.queryByText(/dans l'archive/)).toBeNull();
});

it("keeps the summary global while narrowing details to one quote and at least one format", async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ quotes: [{ id: "v2", label: "Bureau · V2" }] }))
    .mockResolvedValueOnce(Response.json({ error: "Devis indisponible." }, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  render(<ProfileExport {...owner} />);
  await user.click(screen.getByRole("button", { name: "Personnaliser Devis et affaires" }));
  await user.click(screen.getByRole("button", { name: "Choisir un seul devis" }));
  await user.selectOptions(await screen.findByRole("combobox", { name: "Devis à inclure" }), "v2");
  await user.click(screen.getByRole("checkbox", { name: /Copies PDF/ }));
  expect(screen.getByRole("checkbox", { name: /Excel avec/ })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Confirmer" }));
  expect(screen.getByText("Récapitulatif de toutes les affaires · 1 devis détaillé")).toBeVisible();
  expect(screen.getByRole("button", { name: "Métier + devis" })).toHaveAttribute("aria-pressed", "false");
  await user.click(screen.getByRole("button", { name: "Voir les fichiers" }));
  expect(await screen.findByText("Devis indisponible.")).toBeVisible();
  const selection = JSON.parse(fetch.mock.calls[1][1].body);
  expect(selection.quoteId).toBe("v2");
  expect(selection.extras).not.toContain("pdf");
  expect(selection.items).toContain("summary");
});

it("does not offer restricted sections and discards a late download on a profile change", async () => {
  let complete!: (response: Response) => void;
  const fetch = vi.fn().mockReturnValue(new Promise<Response>(resolve => { complete = resolve; }));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  const view = render(<ProfileExport key="first" {...owner} />);
  await user.click(screen.getByRole("button", { name: "Télécharger le ZIP" }));
  view.rerender(<ProfileExport key="next" {...owner} role="viewer" takeoffEnabled={false} />);
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  complete(new Response("zip", { headers: { "Content-Type": "application/zip" } }));
  expect(screen.queryByRole("button", { name: "Métier + devis" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: "Devis et affaires" })).toBeNull();
  await user.click(screen.getByRole("button", { name: /Personnaliser Modèles/ }));
  expect(screen.queryByRole("checkbox", { name: "Gabarits de postes" })).toBeNull();
  expect(downloadBlob).not.toHaveBeenCalled();
});
