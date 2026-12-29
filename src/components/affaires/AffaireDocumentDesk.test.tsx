import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { categoryFromName, classificationChoice, proposedCategory, suggestedCategory, type DossierDocument } from "@/lib/affaires/document-triage";
import { createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";
import type { IntakeAiOptions } from "@/lib/affaires/intake-ai-settings";
import { setClientRequestDocument, reclassifyAffaireDocuments, deleteAffaireIntakeDocument, readAffaireIntakeAiOptions, retryAffaireDocumentAnalysis } from "@/app/dashboard/affaires/_actions/intake";
import { AffaireDocumentsDrawer } from "./AffaireDocumentsDrawer";
import { useProfileKeyCeiling } from "@/components/ai/useProfileKeyCeiling";
import { ANALYSIS_PROGRESS_WAKE_EVENT } from "@/lib/affaires/analysis-progress-wake";
import { AffaireDocumentDesk } from "./AffaireDocumentDesk";
import { OverviewPiecesCard } from "./AffaireOverviewCards";
import { DossierDeposits } from "./useAffairePieceSources";
import { addressOpensDocuments } from "./useAffaireDocumentsDrawer";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(location.search), usePathname: () => "/", useRouter: () => ({}) }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({ setClientRequestDocument: vi.fn(), reclassifyAffaireDocuments: vi.fn(), readAffaireIntakeAiOptions: vi.fn(), retryAffaireDocumentAnalysis: vi.fn(), deleteAffaireIntakeDocument: vi.fn() }));
vi.mock("@/components/ai/useProfileKeyCeiling", () => ({ useProfileKeyCeiling: vi.fn() }));
vi.mock("./PlanDocumentTools", () => ({
  PlanDocumentTools: () => null,
  PlanDocumentToolsDialog: ({ open }: { open: boolean }) => open ? <div role="dialog" aria-label="Outils des plans" /> : null,
}));
vi.mock("./DrawingComparison", () => ({ DrawingComparison: () => null }));
vi.mock("./GoogleDriveImport", () => ({ GoogleDriveImport: () => null }));
vi.mock("./IntakeDropzone", () => ({ IntakeDropzone: () => <p>Déposer ici</p> }));
vi.mock("./IntakeDocumentCard", () => ({ IntakeDocumentCard: () => null }));
vi.mock("./IntakeAnalysisLaunch", () => ({ IntakeAnalysisLaunch: () => null }));
vi.mock("./IntakeUploadFeedback", () => ({ useIntakeUploadFeedback: () => ({ files: [] }) }));
vi.mock("./useAffaireDossier", () => ({ useDossierPoll: () => {} }));
vi.mock("./IntakeDocumentTranscription", () => ({ IntakeDocumentTranscription: () => null }));
vi.mock("./IntakePdfPreview", () => ({ IntakePdfPreview: () => null }));
vi.mock("./IntakePlanRevision", () => ({ IntakePlanRevision: () => null }));
vi.mock("@/components/takeoff/PlanDossierSyncNotice", () => ({ PlanDossierSyncNotice: () => null }));

const projectId = "11111111-1111-4111-8111-111111111111";
const row = (documentId: string, fileName: string): DossierDocument => ({
  documentId, fileName, uploadStatus: "uploaded", classificationStatus: "classified",
  classificationSource: "manual", detectedCategory: "dpgf", confidence: 1, issues: [],
  extractedMetadata: createEmptyAffaireIntakeExtractedMetadata(),
});

const preset: IntakeAiOptions = {
  defaultSource: "chatgpt_plan", decisionsSelected: false,
  planConnectionId: "c".repeat(64), keyConnectionId: "test-key",
  sources: {
    chatgpt_plan: { available: true, message: "", preferences: { model: "test-plan", reasoningEffort: "high" } },
    personal_api_key: { available: true, message: "", preferences: { model: "test-api", reasoningEffort: "low" } },
  },
};

beforeEach(() => {
  vi.mocked(useProfileKeyCeiling).mockReturnValue(null);
  vi.mocked(readAffaireIntakeAiOptions).mockReset().mockResolvedValue(preset);
  vi.mocked(retryAffaireDocumentAnalysis).mockReset().mockResolvedValue({
    message: "Analyse terminée.", failures: [], analyzedDocumentIds: [], batchId: null,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

it("suggests explicit names only, leaving a manual category and mail intact", () => {
  expect(categoryFromName("Phasage des travaux V2.pptx")).toBe("planning");
  expect(categoryFromName("Mode opératoire.pdf")).toBe("methodology");
  expect(categoryFromName("Ancien devis.pdf")).toBe("reference_estimate");
  expect(categoryFromName("Devis V6.pdf")).toBeUndefined();
  expect(categoryFromName("CCTP - planning.pdf")).toBeUndefined();
  expect(categoryFromName("Planning.eml")).toBe("emails");
  expect(suggestedCategory(row("a", "Planning.pdf"))).toBeUndefined();
  const proposal = proposedCategory("annexes", "Planning / Phasage");
  expect(classificationChoice(proposal, row("a", "test.pdf"))).toEqual({ category: "annexes", documentUse: "planning" });
});

it("explains the selected role before saving it in bulk", async () => {
  const files = [row("a", "Offre A.pdf"), row("b", "Offre B.pdf")].map(doc => ({ ...doc, detectedCategory: "commercial_quote" as const }));
  vi.mocked(reclassifyAffaireDocuments).mockResolvedValue(files.map(({ documentId }) => ({ documentId, error: null })));
  render(<AffaireDocumentDesk canManage projectId={projectId} projectName="Site fictif" documentScope="intake"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: true, missingPieces: [], briefDraft: null }}
    onReload={vi.fn()} onOverview={vi.fn()} onImportDpgf={vi.fn()} />);
  const field = screen.getByLabelText("Catégorie de Offre A.pdf");
  expect(within(field).getByRole("option", { name: "Planning / Phasage" })).toBeInTheDocument();
  fireEvent.change(field, { target: { value: "methodology" } });
  expect(screen.getByText(/Vérifiez les accès/)).toBeVisible();
  fireEvent.click(screen.getByRole("checkbox", { name: "Sélectionner les documents de cette page" }));
  fireEvent.change(screen.getByLabelText("Catégorie de la sélection"), { target: { value: "reference_estimate" } });
  expect(screen.getByText(/Aucun prix, lot ou métré/)).toBeVisible();
  expect(reclassifyAffaireDocuments).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Valider la sélection" }));
  await waitFor(() => expect(reclassifyAffaireDocuments).toHaveBeenCalledWith({ projectId,
    documents: files.map(({ documentId }) => ({ documentId, category: "annexes", documentUse: "reference_estimate" })) }));
});

it("offers the download in the full list only for an explicit selection", () => {
  const files = [row("first", "Plan.pdf"), row("second", "Annexe.pdf")];
  render(<AffaireDocumentDesk canManage projectId={projectId} projectName="Les Tilleuls"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: true, missingPieces: [], briefDraft: null }}
    onReload={vi.fn()} onOverview={vi.fn()} onImportDpgf={vi.fn()} />);
  const action = { name: "Télécharger la sélection" };
  expect(screen.queryByRole("button", action)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("checkbox", { name: "Sélectionner les documents de cette page" }));
  expect(screen.getByRole("button", action)).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Désélectionner" }));
  expect(screen.queryByRole("button", action)).not.toBeInTheDocument();
});

it.each([false, true])("keeps the number of pieces in view while choices wait to be saved (dossier page: %s)", (embedded) => {
  const files = [row("first", "Piece-1.txt"), row("second", "Piece-2.txt")]
    .map((file) => ({ ...file, detectedCategory: "a_classer" as const, classificationStatus: "ambiguous" as const }));
  render(<AffaireDocumentDesk embedded={embedded} canManage documentScope="intake" projectId={projectId} projectName="Les Tilleuls"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: true, missingPieces: [], briefDraft: null }}
    onReload={vi.fn()} onOverview={vi.fn()} onImportDpgf={vi.fn()} />);
  expect(screen.getByText(/\/ 2 classements validés/)).toHaveTextContent("0 / 2 classements validés");
  if (embedded) expect(screen.getByRole("option", { name: "Tous" })).toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "Catégorie de Piece-1.txt" }), { target: { value: "cctp" } });
  expect(screen.getByText(/choix à enregistrer/)).toHaveTextContent("1 choix à enregistrer");
  if (embedded) expect(screen.getByRole("option", { name: "Tous (2)" })).toBeInTheDocument();
  else {
    expect(screen.getByText(/\/ 2 classements validés/)).toHaveTextContent("1 choix à enregistrer - 0 / 2 classements validés");
    expect(screen.getByRole("button", { name: "Tous" })).toBeVisible();
  }
});

const rowActions = (fileName: string) => screen.getByRole("button", { name: "Actions pour " + fileName });

async function choose(fileName: string, action: string) {
  await userEvent.click(rowActions(fileName));
  await userEvent.click(await screen.findByRole("menuitem", { name: action }));
}

it("opens the selected file from the actual overview link, shows sheet rows and imports only on request", async () => {
  const files = [row("first", "Autre.xlsx"), row("second", "Lot-08.xlsx")];
  const overview = render(<OverviewPiecesCard projectId={projectId} documents={files} />);
  const href = screen.getByRole("link", { name: "Lot-08.xlsx" }).getAttribute("href")!;
  history.replaceState(null, "", href);
  expect(addressOpensDocuments(new URL(location.href))).toBe(true);
  overview.unmount();
  const open = vi.fn();
  const fetch = vi.fn(async () => Response.json({ ok: true, data: {
    kind: "excel", sheets: ["Bordereau"], columns: ["A", "B"], truncated: false,
    rows: [{ number: 1, cells: { A: "Désignation", B: "Quantité" } }, { number: 2, cells: { A: "Lavabo", B: "3" } }],
  } }));
  vi.stubGlobal("fetch", fetch);
  render(<AffaireDocumentDesk canManage projectId={projectId} projectName="Les Tilleuls"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: true, missingPieces: [], briefDraft: null }}
    onReload={vi.fn()} onOverview={vi.fn()} onImportDpgf={open} />);
  const preview = within(screen.getByRole("complementary", { name: "Aperçu de la pièce sélectionnée" }));
  expect(await preview.findByRole("table", { name: "Bordereau" })).toHaveTextContent("Lavabo");
  expect(fetch).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("/second/preview?preview=office&sheet=0"), expect.anything());
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(preview.getByRole("button", { name: "Importer cette DPGF" }));
  expect(open).toHaveBeenCalledExactlyOnceWith("second");
});

it("waits for the updated dossier before offering a second analysis or announcing the details", async () => {
  const files = [{ ...row("plan", "Plan.pdf"), detectedCategory: "plans" as const, analysisLaunched: true }];
  const reading = Promise.withResolvers<boolean>();
  const onReload = vi.fn(() => reading.promise);
  vi.mocked(retryAffaireDocumentAnalysis).mockResolvedValueOnce({
    message: "Classement conservé.", failures: [], analyzedDocumentIds: ["plan"], batchId: "batch",
  });
  render(<AffaireDocumentDesk canManage projectId={projectId} projectName="Les Tilleuls"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: true, missingPieces: [], briefDraft: null }}
    onReload={onReload} onOverview={vi.fn()} onImportDpgf={vi.fn()} />);
  const retry = rowActions("Plan.pdf");
  await choose("Plan.pdf", "Relancer l'analyse");
  expect(onReload).toHaveBeenCalledOnce();
  expect(retry).toBeDisabled();
  expect(screen.queryByText("Classement conservé.")).not.toBeInTheDocument();
  await act(async () => { reading.resolve(true); });
  expect(screen.getByText("Classement conservé.")).toBeInTheDocument();
  expect(retry).toBeEnabled();
  expect(onReload).toHaveBeenCalledOnce();
});


it("keeps a failed analysis refresh across a deep link dismissal and a general drawer opening", async () => {
  const files = [{ ...row("plan", "Plan.pdf"), detectedCategory: "plans" as const, analysisLaunched: true }];
  const reading = Promise.withResolvers<boolean>();
  const onReload = vi.fn().mockReturnValueOnce(reading.promise).mockResolvedValueOnce(true);
  vi.mocked(retryAffaireDocumentAnalysis).mockClear().mockResolvedValueOnce({
    message: "Classement conservé.", failures: [], analyzedDocumentIds: ["plan"], batchId: "batch",
  });
  const drawer = (open: boolean, scope: string) => <AffaireDocumentsDrawer
    open={open} onOpenChange={vi.fn()} documentScope={scope} returnFocus={{ current: null }}
    canManage projectId={projectId} projectName="Les Tilleuls"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: true, missingPieces: [], briefDraft: null }}
    uploadFeedback={{ files: [], onUploadEvent: vi.fn(), dismissFailure: vi.fn() }} uploadRequestId={0}
    onReload={onReload} onOverview={vi.fn()} onImportDpgf={vi.fn()} />;
  history.replaceState(null, "", "/?intakeDocument=plan#intake");
  const { rerender } = render(drawer(true, "plan:"));
  const retry = () => rowActions("Plan.pdf");
  await choose("Plan.pdf", "Relancer l'analyse");
  await act(async () => { reading.resolve(false); });
  expect(retry()).toBeDisabled();
  rerender(drawer(false, "plan:"));
  history.replaceState(null, "", "/");
  rerender(drawer(true, ":"));
  expect(retry()).toBeDisabled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Actualiser le dossier" })); });
  expect(retry()).toBeEnabled();
  expect(screen.getByText("Classement conservé.")).toBeInTheDocument();
  expect(retryAffaireDocumentAnalysis).toHaveBeenCalledOnce();
  expect(onReload).toHaveBeenCalledTimes(2);
});

it("keeps the document closable and retries only the read when reconciliation fails", async () => {
  const files = [{ ...row("plan", "Plan.pdf"), detectedCategory: "plans" as const, analysisLaunched: true }];
  const reading = Promise.withResolvers<boolean>();
  const onReload = vi.fn().mockReturnValueOnce(reading.promise).mockResolvedValueOnce(true);
  vi.mocked(retryAffaireDocumentAnalysis).mockClear().mockResolvedValueOnce({
    message: "Classement conservé.", failures: [], analyzedDocumentIds: ["plan"], batchId: "batch",
  });
  render(<AffaireDocumentDesk canManage projectId={projectId} projectName="Les Tilleuls"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: true, missingPieces: [], briefDraft: null }}
    onReload={onReload} onOverview={vi.fn()} onImportDpgf={vi.fn()} />);
  const retry = rowActions("Plan.pdf");
  await choose("Plan.pdf", "Relancer l'analyse");
  fireEvent.click(screen.getByRole("button", { name: "Détails de Plan.pdf" }));
  const dialog = await screen.findByRole("dialog", { name: "Document et détails" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Fermer" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await act(async () => { reading.resolve(false); });
  expect(screen.queryByText("Classement conservé.")).not.toBeInTheDocument();
  expect(retry).toBeDisabled();
  const reload = screen.getByRole("button", { name: "Actualiser le dossier" });
  expect(reload.closest('[role="alert"]')).toHaveTextContent(/Classement non actualisé/);
  await act(async () => { fireEvent.click(reload); });
  expect(onReload).toHaveBeenCalledTimes(2);
  expect(retryAffaireDocumentAnalysis).toHaveBeenCalledOnce();
  expect(screen.getByText("Classement conservé.")).toBeInTheDocument();
  expect(retry).toBeEnabled();
});

it("keeps all eleven files, their types and the inline preview together even when some need review", async () => {
  const files = Array.from({ length: 11 }, (_, i) => ({
    ...row("doc-" + i, i === 0 ? "Prix.xlsx" : "Plan " + i + ".pdf"),
    detectedCategory: i === 0 ? "a_classer" as const : "plans" as const,
    classificationStatus: i === 0 ? "ambiguous" as const : "classified" as const,
  }));
  const read = vi.fn(async () => new Response("absent", { status: 404 }));
  vi.stubGlobal("fetch", read);
  render(<AffaireDocumentDesk embedded canManage projectId={projectId} projectName="Les Tilleuls"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: true, missingPieces: [], briefDraft: null }}
    onReload={vi.fn()} onOverview={vi.fn()} onImportDpgf={vi.fn()} />);
  const table = within(screen.getByRole("table", { name: "Documents reçus" }));
  const preview = within(screen.getByRole("complementary", { name: "Aperçu de la pièce sélectionnée" }));
  expect(table.getByRole("columnheader", { name: "Type" })).toBeVisible();
  expect(table.getAllByRole("cell", { name: "PDF" })).toHaveLength(10);
  expect(table.getByRole("cell", { name: "XLSX" })).toBeVisible();
  expect(screen.getByRole("combobox", { name: "Filtrer les pièces" })).toHaveValue("all");
  fireEvent.click(table.getByRole("checkbox", { name: "Sélectionner les pièces affichées" }));
  expect(table.getAllByRole("checkbox", { checked: true })).toHaveLength(12);
  expect(screen.getByRole("button", { name: "Télécharger la sélection" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Valider la sélection" })).toBeDisabled();
  fireEvent.click(table.getByRole("button", { name: "Plan 10.pdf" }));
  expect(preview.getByRole("heading", { name: "Plan 10.pdf" })).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "Rechercher un document" }), { target: { value: "Plan 10" } });
  expect(table.getAllByRole("row")).toHaveLength(2);
  expect(screen.getByText(/10 hors de cette page/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Retirer les pièces masquées" }));
  expect(table.getByRole("checkbox", { name: "Sélectionner Plan 10.pdf" })).toBeChecked();
  expect(screen.getByRole("button", { name: "Valider la sélection" })).toBeEnabled();
  expect(await preview.findByText(/Impossible|indisponible|disponible/i)).toBeInTheDocument();
});

function showSharedList(files: DossierDocument[], canManage = true) {
  const onReload = vi.fn().mockResolvedValue(true);
  render(<AffaireDocumentDesk embedded canManage={canManage} projectId={projectId} projectName="Les Tilleuls"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: canManage, missingPieces: [], briefDraft: null }}
    onReload={onReload} onOverview={vi.fn()} onImportDpgf={vi.fn()} />);
  return onReload;
}

it("shows the same rounded confidence as details next to review, never on a manual draft", () => {
  const doc = { ...row("a", "Notice.pdf"), classificationSource: "heuristic" as const,
    classificationStatus: "ambiguous" as const, confidence: 0.416 };
  showSharedList([doc, { ...doc, documentId: "b", fileName: "B.pdf", classificationSource: "ai",
    classificationStatus: "classified", confidence: 0.84 }]);
  const details = screen.getByRole("button", { name: "Détails de Notice.pdf" });
  expect(details).toHaveTextContent("À vérifier 42 %");
  expect(screen.getByRole("button", { name: "Valider la classification de Notice.pdf" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Détails de B.pdf" })).toHaveTextContent("À vérifier 84 %");
  fireEvent.change(screen.getByLabelText("Catégorie de Notice.pdf"), { target: { value: "plans" } });
  expect(details).toHaveTextContent("À enregistrer");
  expect(details).not.toHaveTextContent("%");
});

it("describes a piece's details by what its first page suggests, before any analysis", () => {
  const metadata = createEmptyAffaireIntakeExtractedMetadata();
  showSharedList([{ ...row("a", "Lot.pdf"), classificationSource: "heuristic", classificationStatus: "awaiting_launch",
    detectedCategory: "a_classer", extractedMetadata: { ...metadata, coverHint: "nomenclature" } }]);
  expect(screen.getByRole("button", { name: "Détails de Lot.pdf" })).toHaveAccessibleDescription(/Nomenclature p. 1/);
});

it("keeps a manually confirmed CCTP editable in the dossier until its next explicit save", async () => {
  const reload = showSharedList([{ ...row("a", "Cahier.pdf"), detectedCategory: "cctp" }]);
  const category = await screen.findByRole("combobox", { name: "Catégorie de Cahier.pdf" });
  expect(category).toHaveValue("cctp");
  expect(screen.getByRole("button", { name: "Détails de Cahier.pdf" })).toHaveTextContent("Classé à la main");
  fireEvent.change(category, { target: { value: "annexes" } });
  expect(screen.getByRole("button", { name: "Enregistrer la classification de Cahier.pdf" })).toBeEnabled();
  expect(reload).not.toHaveBeenCalled();
});

it("requires explicit confirmation for the exact row, regardless of the checked selection", async () => {
  const remove = vi.mocked(deleteAffaireIntakeDocument);
  remove.mockClear();
  const reload = showSharedList([row("a", "A.pdf"), row("b", "B.pdf")]);
  const check = screen.getByRole("checkbox", { name: "Sélectionner A.pdf" });
  fireEvent.click(check);
  await choose("B.pdf", "Supprimer la copie de l'affaire");
  expect(await screen.findByRole("alertdialog")).toHaveTextContent("B.pdf");
  fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
  expect(remove).not.toHaveBeenCalled();
  expect(check).toBeChecked();
  await choose("B.pdf", "Supprimer la copie de l'affaire");
  fireEvent.click(await screen.findByRole("button", { name: "Confirmer la suppression" }));
  await waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(remove).toHaveBeenCalledExactlyOnceWith({ projectId, documentId: "b" });
  expect(check).toBeChecked();
});

it("keeps Drive removal distinct and prevents removal while processing", async () => {
  showSharedList([{ ...row("a", "A.pdf"), driveSource: { provider: "google_drive", fileId: "f",
    sourceName: "A.pdf", sourceUrl: "https://example.org", folderId: null, folderName: null,
    revision: null, linkedAt: "2026-01-01", connectionAvailable: true } },
    { ...row("b", "B.pdf"), classificationStatus: "processing" }]);
  await userEvent.click(rowActions("B.pdf"));
  expect(await screen.findByRole("menuitem", { name: "Supprimer la copie de l'affaire" })).toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
  await choose("A.pdf", "Retirer le lien de l'affaire");
  expect(await screen.findByRole("alertdialog")).toHaveTextContent("Le fichier reste dans Google Drive.");
  fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
});

it("keeps the waiting count without dropping overall progress in the dossier", async () => {
  showSharedList(["A", "B"].map(id => ({
    ...row(id, id + ".pdf"), classificationStatus: "awaiting_launch" as const,
    classificationSource: "heuristic" as const, detectedCategory: "a_classer" as const, confidence: 0,
  })));
  expect(await screen.findByText("2 pièces à classer")).toBeVisible();
  expect(screen.getByLabelText("Documents validés")).toHaveAttribute("max", "2");
});

it("opens local upload and Google Drive directly from the dossier", async () => {
  showSharedList([row("a", "A.pdf")]);
  fireEvent.click(screen.getByRole("button", { name: "Ajouter des pièces" }));
  const dialog = await screen.findByRole("dialog", { name: "Ajouter des documents" });
  expect(within(dialog).getByRole("heading", { name: "Fichiers locaux" })).toBeVisible();
  expect(within(dialog).getByRole("button", { name: "Google Drive" })).toBeEnabled();
});

it("offers a folder, a ZIP and the estimate's references from the dossier's own actions", async () => {
  const deposits = { open: vi.fn(), drop: vi.fn(), referencesVersion: 4, openReferences: vi.fn() };
  render(<DossierDeposits.Provider value={deposits}>
    <AffaireDocumentDesk embedded canManage projectId={projectId} projectName="Les Tilleuls"
      workspace={{ projectId, uploadId: null, documents: [row("a", "A.pdf")], canManageDocuments: true, missingPieces: [], briefDraft: null }}
      onReload={vi.fn()} onOverview={vi.fn()} onImportDpgf={vi.fn()} />
  </DossierDeposits.Provider>);
  await userEvent.click(screen.getByRole("button", { name: /^Plus/ }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Références du devis V4" }));
  expect(deposits.openReferences).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("button", { name: "Ajouter des pièces" }));
  const dialog = await screen.findByRole("dialog", { name: "Ajouter des documents" });
  await userEvent.click(within(dialog).getByRole("button", { name: "Dossier ou ZIP" }));
  await waitFor(() => expect(deposits.open).toHaveBeenCalledOnce());

  // Dropped in the same window, a ZIP goes whole to the deposit.
  fireEvent.click(screen.getByRole("button", { name: "Ajouter des pièces" }));
  const again = await screen.findByRole("dialog", { name: "Ajouter des documents" });
  const dataTransfer = { files: [new File(["zip"], "Dossier.zip")], items: [] };
  fireEvent.drop(within(again).getByText("Déposer ici"), { dataTransfer });
  expect(deposits.drop).toHaveBeenCalledOnce();
});

it("keeps details available without a trash action in read-only mode", async () => {
  showSharedList([row("a", "A.pdf")], false);
  expect(screen.queryByRole("button", { name: "Actions pour A.pdf" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Détails de A.pdf" }));
  expect(await screen.findByRole("dialog", { name: "Document et détails" })).toBeVisible();
});

it("keeps the plans, their tools and the scales of a plan in the dossier's menus", async () => {
  const plan: DossierDocument = { ...row("plan", "Plan RDC.pdf"), detectedCategory: "plans", sizeBytes: 2048 };
  render(<AffaireDocumentDesk embedded canManage projectId={projectId} projectName="Les Tilleuls" plansHref="/plans"
    workspace={{ projectId, uploadId: null, documents: [row("dpgf", "DPGF.xlsx"), plan], canManageDocuments: true, missingPieces: [], briefDraft: null }}
    onReload={vi.fn()} onOverview={vi.fn()} onImportDpgf={vi.fn()} />);
  const more = screen.getByRole("button", { name: "Plus - Autres actions du dossier" });
  await userEvent.click(more);
  expect(await screen.findByRole("menuitem", { name: "Plans" })).toHaveAttribute("href", "/plans");
  await userEvent.click(screen.getByRole("menuitem", { name: "Outils des plans" }));
  expect(await screen.findByRole("dialog", { name: "Outils des plans" })).toBeVisible();

  const preview = within(screen.getByRole("complementary", { name: "Aperçu de la pièce sélectionnée" }));
  fireEvent.click(screen.getByRole("button", { name: "DPGF.xlsx" }));
  expect(preview.getByRole("heading", { name: "DPGF.xlsx" })).toBeVisible();
  await choose("Plan RDC.pdf", "Voir les échelles");
  expect(preview.getByRole("heading", { name: "Plan RDC.pdf" })).toBeVisible();
});

const retryFile = (id: string) => ({ ...row(id, id + ".pdf"), analysisLaunched: true });

it.each([2_000, 8_000])("wakes the idle progress feed during a %i ms selection and cancels pending wakes", async duration => {
  const request = Promise.withResolvers<Awaited<ReturnType<typeof retryAffaireDocumentAnalysis>>>();
  vi.mocked(retryAffaireDocumentAnalysis).mockReturnValueOnce(request.promise);
  showSharedList([retryFile("a"), retryFile("b")]);
  for (const id of ["a", "b"]) fireEvent.click(screen.getByRole("checkbox", { name: "Sélectionner " + id + ".pdf" }));
  const wake = vi.fn();
  window.addEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wake);
  vi.useFakeTimers();
  try {
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Réanalyser" })); });
    expect(wake).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(duration); });
    const intermediate = duration === 2_000 ? 1 : 2;
    expect(wake).toHaveBeenCalledTimes(intermediate);
    await act(async () => {
      request.resolve({ message: "Terminé.", failures: [], analyzedDocumentIds: ["a", "b"], batchId: null });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(wake).toHaveBeenCalledTimes(intermediate + 1);
  } finally {
    vi.useRealTimers();
    window.removeEventListener(ANALYSIS_PROGRESS_WAKE_EVENT, wake);
  }
});

it.each(["personal_api_key", "chatgpt_plan"] as const)("retries checked files in one click with the current %s preset", async source => {
  if (source === "personal_api_key") {
    vi.mocked(useProfileKeyCeiling).mockReturnValue({ offerId: "test-key", notice: "Plafond affiché." });
  }
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValue({ ...preset, defaultSource: source });
  showSharedList([retryFile("a"), retryFile("b"), retryFile("c")]);
  for (const id of ["a", "c"]) fireEvent.click(screen.getByRole("checkbox", { name: "Sélectionner " + id + ".pdf" }));
  expect(retryAffaireDocumentAnalysis).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Réanalyser" })); });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(readAffaireIntakeAiOptions).toHaveBeenCalledExactlyOnceWith(projectId);
  expect(retryAffaireDocumentAnalysis).toHaveBeenCalledExactlyOnceWith({
    projectId, documentIds: ["a", "c"], firstAnalysisIds: [],
    choice: source === "personal_api_key"
      ? { source, model: "test-api", effort: "low", expectedConnectionId: "test-key" }
      : { source, model: "test-plan", effort: "high", expectedConnectionId: preset.planConnectionId },
  });
});

it.each([null, { offerId: "stale", notice: "Plafond précédent." }])("requires the current paid offer before a retry (%j)", async previous => {
  vi.mocked(useProfileKeyCeiling).mockReturnValue(previous);
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValue({ ...preset, defaultSource: "personal_api_key" });
  showSharedList([retryFile("a")]);
  await choose("a.pdf", "Relancer l'analyse");
  expect(retryAffaireDocumentAnalysis).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText(/Plafond de .*Cliquez à nouveau/)).toBeVisible();
  await choose("a.pdf", "Relancer l'analyse");
  expect(retryAffaireDocumentAnalysis).toHaveBeenCalledOnce();
});

it("retries through configured Decisions without a personal grant", async () => {
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValueOnce({
    ...preset, defaultSource: null, decisionsSelected: true, planConnectionId: null, keyConnectionId: null,
    sources: {
      chatgpt_plan: { available: false, message: "Forfait déconnecté." },
      personal_api_key: { available: false, message: "Clé absente." },
    },
  });
  showSharedList([retryFile("a")]);
  await choose("a.pdf", "Relancer l'analyse");
  expect(retryAffaireDocumentAnalysis).toHaveBeenCalledExactlyOnceWith({
    projectId, choice: { source: "rules_only" }, documentIds: ["a"], firstAnalysisIds: [],
  });
});

it("never switches to a paid key on a disconnected plan, and reads the profile again on retry", async () => {
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValueOnce({ ...preset, sources: {
    ...preset.sources, chatgpt_plan: { available: false, message: "Forfait déconnecté." },
  } });
  const reload = showSharedList([retryFile("a")]);
  await choose("a.pdf", "Relancer l'analyse");
  expect(screen.getByText("Forfait déconnecté.")).toHaveAttribute("role", "alert");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(retryAffaireDocumentAnalysis).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
  await choose("a.pdf", "Relancer l'analyse");
  expect(screen.queryByText("Forfait déconnecté.")).toBeNull();
  expect(retryAffaireDocumentAnalysis).toHaveBeenCalledOnce();
});

it("holds a single retry during the profile read and aborts without a connection identifier", async () => {
  const pending = Promise.withResolvers<IntakeAiOptions>();
  vi.mocked(readAffaireIntakeAiOptions).mockReturnValueOnce(pending.promise);
  showSharedList([retryFile("a")]);
  const retry = rowActions("a.pdf");
  await choose("a.pdf", "Relancer l'analyse");
  expect(retry).toBeDisabled();
  fireEvent.click(retry);
  expect(screen.queryByRole("menuitem")).toBeNull();
  await act(async () => { pending.resolve({ ...preset, planConnectionId: null }); });
  expect(readAffaireIntakeAiOptions).toHaveBeenCalledOnce();
  expect(retryAffaireDocumentAnalysis).not.toHaveBeenCalled();
  expect(retry).toBeEnabled();
});

it("keeps initial analysis confirmation for a file never analysed", async () => {
  showSharedList([row("a", "a.pdf")]);
  await choose("a.pdf", "Analyser");
  expect(await screen.findByRole("dialog", { name: "Analyser les pièces" })).toBeVisible();
  expect(retryAffaireDocumentAnalysis).not.toHaveBeenCalled();
});

it("distinguishes a filed mail from a read request and separates replacement from analysis", async () => {
  vi.mocked(setClientRequestDocument).mockResolvedValue({ ok: true });
  const reload = showSharedList([{ ...row("a", "CCTP.pdf"), clientRequest: true },
    { ...row("b", "Demande.eml"), detectedCategory: "emails" }]);
  expect(screen.getAllByText("Non analysée")).toHaveLength(2);
  expect(screen.getByTitle("Document principal de la demande client")).toBeVisible();
  await choose("Demande.eml", "Remplacer le document principal de la demande client");
  expect(setClientRequestDocument).toHaveBeenCalledWith({ projectId, expectedId: "a", documentId: "b" });
  await waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(retryAffaireDocumentAnalysis).not.toHaveBeenCalled();
  await choose("Demande.eml", "Analyser");
  expect(await screen.findByText(/Seul le message est analysé/)).toBeVisible();
  expect(retryAffaireDocumentAnalysis).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Lancer l'analyse" }));
  expect(retryAffaireDocumentAnalysis).toHaveBeenCalledWith({ projectId, documentIds: ["b"], firstAnalysisIds: [], choice: { source: "rules_only" } });
});
