import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ProfileExport } from "@/app/dashboard/profile/ProfileExport";
import { downloadBlob } from "@/lib/browser-download";
import { docxMime, type Sheet } from "@/lib/profile-export/document/contents";

vi.mock("@/lib/browser-download", () => ({ downloadBlob: vi.fn() }));

const owner = { tenantId: "company", role: "engineer", userId: "person", takeoffEnabled: true } as const;

const entry = (id: string, title: string, chapter: Sheet["chapter"]): Sheet =>
  ({ id, title, chapter, detail: "Démo", blocks: [{ label: "Texte", text: "Contenu " + title }] });
const sheets = [entry("1", "Préchiffrage", "clients"), entry("2", "Devis", "clients"), entry("3", "Classique", "orders")];
const draft = entry("4", "Les Ormes · Valmont", "drafts");
const button = (name: string) => screen.getByRole("button", { name });

// jsdom does not implement native modal methods. Keep the shim local to these tests.
beforeEach(() => {
  const prototype = HTMLDialogElement.prototype;
  const original = Object.getOwnPropertyDescriptors(prototype);
  prototype.showModal = function () { this.open = true; };
  prototype.close = function () { this.open = false; this.dispatchEvent(new Event("close")); };
  return () => {
    Reflect.deleteProperty(prototype, "showModal");
    Reflect.deleteProperty(prototype, "close");
    Object.defineProperties(prototype, original);
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function open(drafts: Sheet[] = [draft]) {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ sheets }))
    .mockResolvedValueOnce(Response.json({ sheets: drafts }));
  vi.stubGlobal("fetch", fetch);
  const user = userEvent.setup();
  const view = render(<ProfileExport {...owner} />);
  await user.click(button("Métier"));
  expect(fetch).not.toHaveBeenCalled();
  await user.click(button("Exporter en Word (.docx)"));
  await screen.findByRole("checkbox", { name: "Devis" });
  expect(fetch).toHaveBeenCalledTimes(1);
  return { fetch, user, view };
}

it("keeps the active ZIP preset while previewing, changing and downloading just a single template", async () => {
  const { fetch, user } = await open();
  await user.click(button("Tout sélectionner"));
  expect(await screen.findByText(/dont 1 brouillon/)).toBeVisible();
  await user.click(button("Réinitialiser"));
  expect(screen.getByRole("checkbox", { name: "Brouillons par affaire" })).not.toBeChecked();
  await user.click(button("Ce volet seul · Communications clients"));
  await user.click(button("Voir Devis"));
  expect(screen.getByText("Contenu Devis")).toBeVisible();
  await user.click(button("Retour au sommaire"));
  await user.click(screen.getByRole("checkbox", { name: "Préchiffrage" }));
  expect(screen.getByRole("checkbox", { name: "Communications clients" })).toBePartiallyChecked();
  expect(screen.queryByText("Sommaire")).toBeNull();
  fetch.mockResolvedValueOnce(new Response("document", { headers: { "Content-Type": docxMime } }));
  await user.click(button("Télécharger le document"));
  await waitFor(() => expect(downloadBlob).toHaveBeenCalledTimes(1));
  expect(downloadBlob).toHaveBeenCalledWith(expect.anything(), expect.stringMatching(/^MG1_.*Trames-Clients_.+\.docx$/));
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(Array(3).fill("/dashboard/profile/document"));
  expect(fetch.mock.calls.map(([, options]) => JSON.parse(options.body).mode)).toEqual(["models", "drafts", "download"]);
  expect(JSON.parse(fetch.mock.calls[2][1].body).ids).toEqual(["2"]);
  await user.click(button("Fermer"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(button("Métier")).toHaveAttribute("aria-pressed", "true");
  expect(button("Télécharger le ZIP")).toBeEnabled();
});

it("clears the selection when isolating an empty group and recovers after a failed download", async () => {
  const { user, fetch } = await open([]);
  await user.click(button("Ce volet seul · Brouillons par affaire"));
  expect(await screen.findByText("Aucun brouillon disponible")).toBeVisible();
  expect(button("Télécharger le document")).toBeDisabled();
  await user.click(button("Ce volet seul · Bons de commande"));
  fetch.mockResolvedValueOnce(Response.json({ error: "Sélection modifiée" }, { status: 409 }));
  await user.click(button("Télécharger le document"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Sélection modifiée");
  expect(downloadBlob).not.toHaveBeenCalled();
  await user.click(button("Tout désélectionner"));
  expect(button("Télécharger le document")).toBeDisabled();
});

it("cancels the DOCX request and drops a late response when switching profile", async () => {
  const { user, fetch, view } = await open();
  await user.click(button("Tout sélectionner"));
  await screen.findByText(/dont 1 brouillon/);
  let finish!: (value: Response) => void;
  fetch.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Télécharger le document" }));
  view.rerender(<ProfileExport key="different" {...owner} userId="different" />);
  expect(fetch.mock.calls[2][1].signal.aborted).toBe(true);
  finish(new Response("late", { headers: { "Content-Type": docxMime } }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(downloadBlob).not.toHaveBeenCalled();
});
