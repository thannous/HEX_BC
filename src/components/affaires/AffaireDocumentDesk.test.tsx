import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";
import { retryAffaireDocumentAnalysis } from "@/app/dashboard/affaires/_actions/intake";
import { AffaireDocumentDesk } from "./AffaireDocumentDesk";
import { OverviewPiecesCard } from "./AffaireOverviewCards";
import { addressOpensDocuments } from "./useAffaireDocumentsDrawer";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(location.search), useRouter: () => ({}) }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({ retryAffaireDocumentAnalysis: vi.fn() }));
vi.mock("./PlanDocumentTools", () => ({ PlanDocumentTools: () => null }));
vi.mock("./DrawingComparison", () => ({ DrawingComparison: () => null }));
vi.mock("./GoogleDriveImport", () => ({ GoogleDriveImport: () => null }));
vi.mock("./IntakeDropzone", () => ({ IntakeDropzone: () => null }));
vi.mock("./IntakeDocumentCard", () => ({ IntakeDocumentCard: () => null }));
vi.mock("./IntakeAnalysisLaunch", () => ({ IntakeAnalysisLaunch: () => null }));
vi.mock("./IntakeAiControls", () => ({
  IntakeAnalysisRetryDialog: ({ onSubmit }: { onSubmit: (choice: unknown) => void }) =>
    <button onClick={() => onSubmit({ source: "rules_only" })}>Démarrer la relance</button>,
}));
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

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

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
  const reading = Promise.withResolvers<void>();
  const onReload = vi.fn(() => reading.promise);
  vi.mocked(retryAffaireDocumentAnalysis).mockResolvedValueOnce({
    message: "Classement conservé.", failures: [], analyzedDocumentIds: ["plan"], batchId: "batch",
  });
  render(<AffaireDocumentDesk canManage projectId={projectId} projectName="Les Tilleuls"
    workspace={{ projectId, uploadId: null, documents: files, canManageDocuments: true, missingPieces: [], briefDraft: null }}
    onReload={onReload} onOverview={vi.fn()} onImportDpgf={vi.fn()} />);
  const retry = screen.getByRole("button", { name: "Relancer l’analyse de Plan.pdf" });
  fireEvent.click(retry);
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Démarrer la relance" })); });
  expect(onReload).toHaveBeenCalledOnce();
  expect(retry).toBeDisabled();
  expect(screen.queryByText("Classement conservé.")).not.toBeInTheDocument();
  await act(async () => { reading.resolve(); });
  expect(screen.getByText("Classement conservé.")).toBeInTheDocument();
  expect(retry).toBeEnabled();
  expect(onReload).toHaveBeenCalledOnce();
});
