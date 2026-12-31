import { createHash, webcrypto } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { IntakeDocumentPreview } from "./IntakeDocumentPreview";

const { read, save } = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/notes", () => ({ readAffaireNotesAction: read, saveAffaireNotesAction: save }));
const mail = [
  "Subject: Planning", "From: Lea <lea@example.invalid>", "To: lots@example.invalid", "Cc: copie@example.invalid",
  "Date: Mon, 08 Jun 2026 10:11:12 +0200", "MIME-Version: 1.0", "Content-Type: multipart/mixed; boundary=example", "",
  "--example", "Content-Type: text/html; charset=utf-8", "", "<p>Début du chantier</p><ul><li>Pose en juin</li><li>Autre passage</li></ul>",
  "<script>alert(1)</script><img src='https://invalid.invalid/pixel'>", "--example",
  'Content-Disposition: attachment; filename="planning.txt"', "Content-Type: text/plain", "", "Planning fictif", "--example--",
].join("\r\n");
const file: DossierDocument = { documentId: "mail", fileName: "Client.EML", mimeType: "application/octet-stream", uploadStatus: "uploaded",
  detectedCategory: "a_classer", confidence: 0, issues: [], extractedMetadata: createEmptyAffaireIntakeExtractedMetadata() };
const contentSha256 = createHash("sha256").update("Planning fictif").digest("hex");
const fetchFile = vi.fn();
const show = (editor?: string) => render(<IntakeDocumentPreview projectId="demo" document={file} pricingEditorId={editor} documents={[
  { ...file, documentId: "supprime", fileName: "a.txt", contentSha256, isBeingDeleted: true },
  { ...file, documentId: "autre", fileName: "planning.txt", contentSha256: "b".repeat(64) },
  { ...file, documentId: "planning", fileName: "chantier.txt", contentSha256 },
]} />);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", fetchFile.mockImplementation(async () => new Response(mail)));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("opens existing mail once with no notes, AI, external resources or imports, even when enlarged", async () => {
  show();
  expect(await screen.findByText("Planning")).toBeVisible();
  expect(screen.getByText("Lea <lea@example.invalid>")).toBeVisible();
  expect(screen.getByText("lots@example.invalid")).toBeVisible();
  expect(screen.getByText("copie@example.invalid")).toBeVisible();
  expect(screen.getByText(/juin 2026/)).toBeVisible();
  expect(screen.getByText(/Début du chantier/).textContent).toContain("- Pose en juin\n- Autre passage");
  expect(document.querySelector("iframe,img,script")).toBeNull();
  expect(screen.queryByText("Ajouter aux notes")).toBeNull();
  expect(await screen.findByRole("link", { name: /Déjà au dossier/ })).toHaveAttribute("href", "/dashboard/affaires/demo?intakeDocument=planning#intake");
  fireEvent.click(screen.getByRole("button", { name: /Consulter planning.txt/ }));
  expect(screen.getByText("Planning fictif")).toBeVisible();
  expect(screen.getByRole("link", { name: "Télécharger le courriel" })).toHaveAttribute("href", "/api/affaires/demo/intake/files/mail/preview?download=1");
  fireEvent.click(screen.getByRole("button", { name: /Agrandir/ }));
  expect(within(await screen.findByRole("dialog")).getByText("Planning")).toBeVisible();
  expect(fetchFile).toHaveBeenCalledExactlyOnceWith("/api/affaires/demo/intake/files/mail/preview", expect.objectContaining({ cache: "no-store" }));
  expect(read).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

async function selectPassage() {
  const node = (await screen.findByText(/Début du chantier/)).firstChild!;
  const start = node.textContent!.indexOf("Pose en juin");
  act(() => {
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, start + "Pose en juin".length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  fireEvent.click(screen.getByRole("button", { name: "Ajouter aux notes" }));
  return within(await screen.findByRole("dialog"));
}

it("previews only the selection, then appends to current pricing notes, preserving concurrent edits", async () => {
  show("member");
  const dialog = await selectPassage();
  expect(dialog.getByText("Pose en juin")).toBeVisible();
  expect(dialog.getByText(/Extrait du courriel Client.EML/)).toBeVisible();
  expect(dialog.queryByText(/Autre passage/)).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({ status: "ok", notes: { body: "Avant", revision: "a" } })
    .mockResolvedValueOnce({ status: "ok", notes: { body: "Avant et après", revision: "b" } });
  save.mockResolvedValueOnce({ status: "conflict" }).mockResolvedValueOnce({ status: "ok", notes: { body: "Ajout", revision: "c" } });
  const confirm = dialog.getByRole("button", { name: "Confirmer l'ajout" });
  fireEvent.click(confirm);
  expect(await dialog.findByRole("alert")).toHaveTextContent("Les notes ont changé");
  expect(save).toHaveBeenCalledTimes(1);
  fireEvent.click(confirm);
  expect(await screen.findByText("Extrait ajouté aux notes de chiffrage.")).toBeVisible();
  expect(read).toHaveBeenCalledWith({ projectId: "demo", viewerId: "member", kind: "pricing" });
  expect(save).toHaveBeenLastCalledWith({ projectId: "demo", viewerId: "member", kind: "pricing",
    revision: "b", body: expect.stringMatching(/^Avant et après\n\nExtrait du courriel Client.EML, Planning, .*\nPose en juin$/) });
});

it("cancels without reading notes and never truncates a full note", async () => {
  show("member");
  const dialog = await selectPassage();
  fireEvent.click(dialog.getByText("Annuler"));
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({ status: "ok", notes: { body: "a".repeat(20000), revision: "a" } });
  const second = await selectPassage();
  fireEvent.click(second.getByText("Confirmer l'ajout"));
  expect(await second.findByRole("alert")).toHaveTextContent("20 000");
  expect(save).not.toHaveBeenCalled();
});

it("shows a clear error with the original still available for malformed mail", async () => {
  fetchFile.mockResolvedValueOnce(new Response("invalide"));
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent("Courriel illisible");
  expect(screen.getByRole("link", { name: "Télécharger le courriel" })).toBeVisible();
});

it("opens saved findings without rerunning the analysis", async () => {
  render(<IntakeDocumentPreview projectId="demo" document={{ ...file, detectedCategory: "emails",
    extractedMetadata: { ...file.extractedMetadata, mailFindings: [{ topic: "Prestations", quote: "Pose en juin" }] } }} />);
  fireEvent.click(await screen.findByRole("button", { name: "Constats à vérifier" }));
  expect(screen.getByText("Prestations : « Pose en juin »")).toBeVisible();
  expect(fetchFile).toHaveBeenCalledOnce();
});

it("shows the accents of an attachment saved by a French Excel", async () => {
  const table = "Désignation;Qté\r\nTé cuivre;4";
  fetchFile.mockResolvedValueOnce(new Response(mail.replace("Content-Type: text/plain\r\n\r\nPlanning fictif",
    "Content-Type: text/csv\r\nContent-Transfer-Encoding: base64\r\n\r\n" + Buffer.from(table, "latin1").toString("base64"))));
  show();
  fireEvent.click(await screen.findByRole("button", { name: /Consulter planning.txt/ }));
  expect(screen.getByText(/Désignation;Qté/)).toHaveTextContent("Té cuivre;4");
});
