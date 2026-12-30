import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import { createEmptyAffaireIntakeExtractedMetadata, type AffaireIntakeBriefDraft } from "@/lib/affaires/intake";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { BriefDocuments } from "./BriefDocuments";

function file(id: string, name: string, category: DossierDocument["detectedCategory"], lots: string[] = []): DossierDocument {
  return {
    documentId: id, fileName: name, detectedCategory: category, uploadStatus: "uploaded",
    confidence: 1, issues: [], extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), detectedLots: lots },
  };
}

function brief(files: DossierDocument[]): AffaireIntakeBriefDraft {
  return {
    status: "a_confirmer", summary: "Dossier fictif", projectObject: "Atelier", lots: ["Ventilation (VMC)"],
    scope: [], assumptions: [], vigilancePoints: [], missingElements: [],
    uploadId: null, confirmedAt: null, lastGeneratedAt: null,
    receivedPieces: files.map(doc => doc.fileName),
    sources: files.map((doc, entryIndex) => ({
      entryIndex, blockKey: "received_pieces", sourceDocumentId: doc.documentId,
      sourceFileName: doc.fileName, rationale: null,
    })),
  };
}

it("groups contextual pieces outside current lots, including after reclassification", () => {
  const historical = file("1", "Archive.pdf", "annexes", ["VMC", "Autre lot"]);
  historical.extractedMetadata.documentUse = "reference_estimate";
  const draft = brief([historical]);
  draft.sources.push({ ...draft.sources[0], blockKey: "lots" });
  render(<BriefDocuments projectId="demo" draft={draft} documents={[historical]} />);
  const context = within(screen.getByRole("list", { name: "Contexte et références" }));
  expect(context.getByRole("link", { name: "Archive.pdf" })).toHaveAttribute("href",
    "/dashboard/affaires/demo?intakeDocument=1&briefBlock=received_pieces&briefEntry=0#intake");
  expect(context.getByText("Comparaison des prix historiques")).toBeVisible();
  expect(screen.queryByText("Autre lot")).toBeNull();
  expect(screen.queryByText("Sans lot identifié")).toBeNull();
});

it("shows shared files in each lot with their own sources but counts them once", async () => {
  const user = userEvent.setup();
  const files = [
    file("1", "CCTP.pdf", "cctp", ["VMC", "Électricité"]),
    file("2", "Annexe.pdf", "a_classer"),
    file("3", "Coupe.pdf", "plans", ["Serrurerie"]),
  ];
  const draft = brief(files);
  draft.lots.push("Électricité", "Ventilation (VMC).");
  draft.sources.push({ ...draft.sources[0], blockKey: "lots", entryIndex: 2 },
    { ...draft.sources[0], blockKey: "lots", entryIndex: 1 });
  render(<BriefDocuments projectId="demo" draft={draft} documents={[...files, file("4", "Hors brief.pdf", "plans")]} />);
  const ventilation = screen.getByRole("list", { name: "Ventilation (VMC)" });
  const electricity = screen.getByRole("list", { name: "Électricité" });
  expect(screen.getByText("1 pièce rattachée - 1 sans lot - 1 hors lots retenus")).toBeVisible();
  expect(within(ventilation).getByRole("link", { name: "CCTP.pdf" })).toHaveAttribute("href",
    "/dashboard/affaires/demo?intakeDocument=1&briefBlock=lots&briefEntry=2#intake");
  expect(within(electricity).getByRole("link", { name: "CCTP.pdf" })).toHaveAttribute("href",
    "/dashboard/affaires/demo?intakeDocument=1&briefBlock=lots&briefEntry=1#intake");
  expect(within(ventilation).getByText("Prescriptions techniques")).toBeVisible();
  expect(screen.queryByText("Hors brief.pdf")).toBeNull();
  const unassigned = within(screen.getByRole("list", { name: "Sans lot identifié" }));
  expect(unassigned.getByRole("link", { name: "Annexe.pdf" })).toHaveAttribute("href",
    "/dashboard/affaires/demo?intakeDocument=2&briefBlock=received_pieces&briefEntry=1#intake");
  expect(within(screen.getByRole("list", { name: "Hors lots retenus" })).getByText("Coupe.pdf")).toBeVisible();
  await user.click(screen.getByText("Ventilation (VMC)"));
  expect(screen.getByRole("button", { name: "Ventilation (VMC) 1 pièce" })).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("button", { name: "Électricité 1 pièce" })).toHaveAttribute("aria-expanded", "true");
});

it("retains a source cited only by the previous summary without inventing a lot", () => {
  const draft = brief([file("1", "Archive.pdf", "annexes")]);
  draft.sources[0].blockKey = "summary";
  render(<BriefDocuments projectId="demo" draft={draft} />);
  expect(screen.getByText("Aucune pièce associée à ce lot.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Archive.pdf" })).toHaveAttribute("href",
    "/dashboard/affaires/demo?intakeDocument=1&briefBlock=summary&briefEntry=0#intake");
});

it("expands the remaining files inside a lot and identifies unavailable files", async () => {
  const files = Array.from({ length: 13 }, (_, i) => file(String(i), "Annexe " + i, "annexes", ["VMC"]));
  const draft = brief(files);
  draft.sources.push({ ...draft.sources[0], blockKey: "lots" });
  render(<BriefDocuments projectId="demo" draft={draft} documents={files.slice(1)} />);
  expect(screen.getByText("Annexe 0 - indisponible")).toBeVisible();
  expect(screen.queryByText("Annexe 12")).toBeNull();
  await userEvent.setup().click(screen.getByRole("button", { name: "Afficher la suite (12 sur 13)" }));
  expect(screen.getByRole("link", { name: "Annexe 12" })).toBeVisible();
});

it("shows the explicit evidence surviving a historic deletion without changing a selection", async () => {
  const files = [
    file("1", "Plan de niveau.pdf", "plans"),
    file("2", "Local.pdf", "plans"),
    file("3", "Schéma.pdf", "plans"),
    file("4", "Complément.pdf", "annexes"),
  ];
  files[1].extractedMetadata.drawingView = { kind: "implantation", manual: true };
  files[2].extractedMetadata.drawingView = { kind: "synoptique" };
  files[2].extractedMetadata.drawingPartial = true;
  const draft = brief(files);
  draft.scope = ["Lot VMC — Local technique", "Lot VMC — Branchement", "Concerne peut-être le lot VMC"];
  draft.sources.push({ ...draft.sources[0], blockKey: "lots" });
  for (const [index, source] of draft.sources.slice(1, 4).entries()) {
    draft.sources.push({ ...source, blockKey: "scope", entryIndex: index });
  }
  const before = structuredClone(draft);
  render(<BriefDocuments projectId="demo" draft={draft} documents={files} />);
  expect(within(screen.getByRole("list", { name: "Ventilation (VMC)" })).getAllByRole("listitem")).toHaveLength(3);
  const origins = screen.getAllByRole("button", { name: /^Origine du rattachement/ });
  expect(origins).toHaveLength(2);
  expect(screen.getByText("Recoupement sans cumul - lecture partielle")).toBeVisible();
  expect(screen.getByRole("link", { name: "Local.pdf" })).toHaveAttribute("href",
    "/dashboard/affaires/demo?intakeDocument=2&briefBlock=scope&briefEntry=0#intake");
  expect(screen.getByText("Sans lot identifié")).toBeVisible();
  await userEvent.setup().click(origins[0]);
  expect(await screen.findByText("Ce lot est cité dans un constat associé à la pièce.")).toBeVisible();
  expect(draft).toEqual(before);
});

it("distinguishes namesakes and respects manual and mixed drawing roles", () => {
  const files = [file("1", "Synoptique.pdf", "plans"), file("2", "Synoptique.pdf", "plans")];
  files[0].extractedMetadata.drawingView = { kind: "coupe", manual: true };
  files[1].extractedMetadata.drawingView = { kind: "implantation", pages: [{ page: 2, kind: "synoptique" }] };
  render(<BriefDocuments projectId="demo" draft={brief(files)} documents={files} />);
  expect(screen.getByRole("link", { name: "Synoptique.pdf - copie 1" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Synoptique.pdf - copie 2" })).toBeVisible();
  expect(screen.getByText("Contrôle des hauteurs")).toBeVisible();
  expect(screen.getByText("Rôles à préciser par vue")).toBeVisible();
});

it("does not mistake summary or inventory links for findings, even when the principal mail has no lot", () => {
  const request = { ...file("mail", "Demande.eml", "emails"), clientRequest: true, classificationSource: "manual" as const };
  const draft = brief([request]);
  draft.sources.push({ ...draft.sources[0], blockKey: "summary" });
  const view = render(<BriefDocuments projectId="demo" draft={draft} documents={[request]} />);
  expect(screen.getByText(/Ouvrez la pièce et lancez son analyse/)).toBeVisible();
  expect(screen.getByText("Aucun constat cité")).toBeVisible();
  const read = { ...request, extractedMetadata: { ...request.extractedMetadata, mailFindings: [] } };
  view.rerender(<BriefDocuments projectId="demo" documents={[read]} draft={{ ...draft, vigilancePoints: ["Pose à vérifier"],
    sources: [...draft.sources, { ...draft.sources[0], blockKey: "vigilance_points" }] }} />);
  expect(within(screen.getByRole("list", { name: "Sans lot identifié" })).getByText("Source de constats")).toBeVisible();
  expect(screen.queryByText(/Ouvrez la pièce et lancez son analyse/)).toBeNull();
});
