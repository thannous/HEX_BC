import { act, render, screen, waitFor, within } from "@testing-library/react";
import { Activity, type ReactNode } from "react";
import { DossierDownloadButton } from "./DossierDownloadButton";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { downloadDossierSelection } from "@/lib/affaires/download-dossier-selection";
vi.mock("@/lib/affaires/download-dossier-selection", () => ({ downloadDossierSelection: vi.fn() }));

import { CLASSIFICATION_BATCH_SIZE } from "@/lib/affaires/document-triage";
import { saveDocumentClassifications } from "./saveDocumentClassifications";
import { AffaireDossierOverview, canShowSharedDesk } from "@/components/affaires/AffaireDossierOverview";
import { affaireSectionFromLocation, type AffaireWorkbenchSection } from "@/components/affaires/AffaireWorkbench";
import { affaireOverviewTabFromParam, affaireSectionShowsPanel } from "@/lib/affaires/hub-panels";
import { affairePageNavigation, AffaireSectionsUnderHead } from "@/components/affaires/affaire-page-navigation";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import type { AffaireIntakeBriefDraft } from "@/lib/affaires/intake";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";

const { reclassify, refresh, followed } = vi.hoisted(() => ({ reclassify: vi.fn(), refresh: vi.fn(), followed: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }), usePathname: () => "/" }));
// A plain click runs the link's onNavigate, as Next's link does; a click it does not prevent is a navigation.
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, onNavigate, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean; onNavigate?: (event: { preventDefault: () => void }) => void }) => (
    <a data-prefetch={String(prefetch)} {...props} onClick={(event) => {
      event.preventDefault();
      let prevented = false;
      onNavigate?.({ preventDefault: () => { prevented = true; } });
      if (!prevented) followed(props.href);
    }} />
  ),
}));

const PROJECT = "0b9f3c2e-6a51-4d8e-9f7a-2c1d4e5f6a7b";
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({ reclassifyAffaireDocuments: reclassify }));

function document(id: string, overrides: Partial<DossierDocument> = {}): DossierDocument {
  return {
    documentId: id, fileName: `${id}.pdf`, uploadStatus: "uploaded",
    detectedCategory: "plans", classificationStatus: "classified", classificationSource: "ai",
    confidence: 0.99, issues: [],
    extractedMetadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
    ...overrides,
  };
}

function show(documents: DossierDocument[], isReadOnly = false, briefDraft: AffaireIntakeBriefDraft | null = null, onReviewBrief = vi.fn(), briefPreparation?: ReactNode, onOpenDocument = vi.fn(), sharedDesk?: ReactNode) {
  const workspace: AffaireIntakeWorkspace = {
    projectId: "project", uploadId: null, canManageDocuments: true,
    documents, missingPieces: [], briefDraft,
  };
  return render(<AffaireDossierOverview workspace={workspace} sharedDesk={sharedDesk} clientName={null} registerSummary={null}
    registerEntries={[]} isReadOnly={isReadOnly} briefPreparation={briefPreparation} onOpenDocuments={vi.fn()} onAddDocuments={vi.fn()}
    onOpenDocument={onOpenDocument} onReviewBrief={onReviewBrief} onOpenRegister={vi.fn()} />);
}

it("can retry a download after hiding the desk, even when the previous abort resolves late", async () => {
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const download = vi.mocked(downloadDossierSelection).mockReset()
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const user = userEvent.setup();
  const view = (mode: "visible" | "hidden") => <Activity mode={mode}>
    <DossierDownloadButton projectId="project" pieces={[document("plan")]} disabled={false} />
  </Activity>;
  const page = render(view("visible"));
  const button = screen.getByRole("button", { name: "Télécharger la sélection" });
  await user.click(button);
  expect(button).toBeDisabled();
  page.rerender(view("hidden"));
  expect(download.mock.calls[0][2].aborted).toBe(true);
  page.rerender(view("visible"));
  const retry = await screen.findByRole("button", { name: "Télécharger la sélection" });
  expect(retry).toBeEnabled();
  await user.click(retry);
  expect(download).toHaveBeenCalledTimes(2);
  await act(async () => { first.resolve(); });
  expect(retry).toBeDisabled();
  await act(async () => { second.resolve(); });
  expect(retry).toBeEnabled();
  download.mockReset();
});

it("offers one document list and keeps the register accessible in the expandable brief", async () => {
  const files = Array.from({ length: 11 }, (_, i) => document(String(i)));
  show(files, true, null, vi.fn(), undefined, vi.fn(), <div>Les pièces et leur aperçu</div>);
  expect(screen.getByText("Les pièces et leur aperçu")).toBeVisible();
  expect(screen.queryByText(/Voir les 11 pièces/)).toBeNull();
  const brief = screen.getByRole("button", { name: /Brief de l’affaire/ });
  expect(brief).toHaveAttribute("aria-expanded", "false");
  await userEvent.click(brief);
  expect(screen.getByRole("button", { name: /Ouvrir le registre/ })).toBeVisible();
  expect(screen.getByText("Les pièces et leur aperçu")).toBeVisible();
});

it("keeps ordinary mail eligible for the shared preview and recognises only supplier requests", () => {
  const ordinary = document("client", { fileName: "Brouillon - Client - Réunion.eml" });
  const supplier = document("request", { fileName: "Demande de prix vannes.EML" });
  expect(canShowSharedDesk([])).toBe(false);
  expect(canShowSharedDesk([ordinary, document("plan")])).toBe(true);
  expect(canShowSharedDesk([ordinary, supplier])).toBe(false);
});

it("names an exported consultation register and keeps mixed documents distinct", () => {
  const mail = document("mail", { fileName: "Brouillon - Fournisseur exemple - Robinets.eml" });
  const view = show([mail, document("offer", { fileName: "Demande de prix vannes.EML" }),
    document("water", { fileName: "Brouillon - Exemple - Traitement d’eau.eml" })]);
  expect(screen.getByRole("heading", { name: "Consultations fournisseurs" })).toBeVisible();
  expect(screen.getByRole("table", { name: "Courriels de consultation" })).toBeVisible();
  view.unmount();
  show([mail, document("other", { fileName: "Brouillon - Client - Réunion.eml" }), document("plan")]);
  expect(screen.getByRole("heading", { name: "Pièces du dossier" })).toBeVisible();
  expect(screen.getByText("Consultation fournisseur")).toBeVisible();
});

it("opens a workbook from the file name without classifying it or opening the import", async () => {
  const open = vi.fn();
  const file = document("classeur", { fileName: "04-DPGF-Tilleuls.xlsx", detectedCategory: "dpgf" });
  show([file], true, null, vi.fn(), undefined, open);
  await userEvent.click(screen.getByRole("button", { name: file.fileName }));
  expect(open).toHaveBeenCalledExactlyOnceWith("classeur");
});

it("keeps the actual preparation action as the only brief action when there is no draft", async () => {
  const prepareBrief = vi.fn();
  const reviewBrief = vi.fn();
  show([document("plan")], false, null, reviewBrief, <button type="button" onClick={prepareBrief}>Préparer le brief</button>);
  await userEvent.click(screen.getByRole("button", { name: "Préparer le brief" }));
  expect(prepareBrief).toHaveBeenCalledOnce();
  expect(reviewBrief).not.toHaveBeenCalled();
});

it.each([
  ["a_confirmer", "Vérifier le brief"],
  ["confirme", "Consulter le brief"],
] as const)("shows the dossier action for brief status %s", async (status, label) => {
  const onReviewBrief = vi.fn();
  const briefDraft: AffaireIntakeBriefDraft = {
    status, summary: "Dossier fictif", projectObject: "Réseaux fictifs", scope: [], lots: [], receivedPieces: [],
    assumptions: [], vigilancePoints: [], missingElements: [], sources: [], uploadId: null, lastGeneratedAt: null,
    updatedAt: "2026-12-03T09:00:00.000Z", confirmedAt: status === "confirme" ? "2026-12-03T09:00:00.000Z" : null,
  };
  show([document("plan")], false, briefDraft, onReviewBrief);
  await userEvent.click(screen.getByRole("button", { name: label }));
  expect(onReviewBrief).toHaveBeenCalledOnce();
});

describe("dossier selection validation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reclassify.mockReset().mockImplementation(async ({ documents }: { documents: DossierDocument[] }) =>
      documents.map(({ documentId }) => ({ documentId, error: null })));
  });

  it("treats the RC as an administrative annex and keeps all four suggestions pending until a manual save", async () => {
    const user = userEvent.setup();
    const files = ["01-RC-Tilleuls.pdf", "02-CCTP-Lot08.pdf", "03-Plan-PLB-01-RDC-A.pdf", "04-DPGF-Tilleuls.xlsx"];
    show(files.map((fileName, index) => document(String(index), { fileName, classificationStatus: "awaiting_launch", detectedCategory: "a_classer" })));
    for (const [index, name] of files.entries()) {
      expect(screen.getByRole("combobox", { name: "Catégorie de " + name })).toHaveValue(["reglement", "cctp", "plans", "dpgf"][index]);
    }
    expect(reclassify).not.toHaveBeenCalled();
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner les pièces affichées" }));
    await user.click(screen.getByRole("button", { name: "Valider la sélection" }));
    expect(reclassify).toHaveBeenCalledWith({ projectId: "project", documents: [
      { documentId: "0", category: "annexes", consultationRules: true }, { documentId: "1", category: "cctp" },
      { documentId: "2", category: "plans" }, { documentId: "3", category: "dpgf" },
    ] });
  });

  it("lets a reviewer keep, clear or correct a PDF proposal in the first table", async () => {
    const user = userEvent.setup();
    const proposal = document("lot", { classificationStatus: "awaiting_launch", detectedCategory: "a_classer" });
    proposal.extractedMetadata.coverHint = "nomenclature";
    const second = document("titre", { classificationStatus: "awaiting_launch", detectedCategory: "a_classer" });
    second.extractedMetadata.coverHint = "cctp";
    show([proposal, second]);
    const field = screen.getByRole("combobox", { name: "Catégorie de lot.pdf" });
    expect(field).toHaveValue("annexes");
    expect(field).toHaveAccessibleDescription(/Nomenclature p. 1/);
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner les pièces affichées" }));
    const validate = screen.getByRole("button", { name: "Valider la sélection" });
    expect(validate).toBeEnabled();
    await user.selectOptions(field, "a_classer");
    expect(validate).toBeDisabled();
    expect(field).not.toHaveAttribute("aria-describedby");
    await user.selectOptions(field, "plans");
    expect(reclassify).not.toHaveBeenCalled();
    await user.click(validate);
    await waitFor(() => expect(reclassify).toHaveBeenCalledExactlyOnceWith({ projectId: "project", documents: [
      { documentId: "lot", category: "plans" }, { documentId: "titre", category: "cctp" },
    ] }));
  });

  it("downloads only checked pieces without validating a category and keeps the selection on failure", async () => {
    const user = userEvent.setup();
    const unknown = document("inconnu", { detectedCategory: "a_classer", classificationStatus: "ambiguous" });
    show([unknown, document("autre")]);
    const checkbox = screen.getByRole("checkbox", { name: "Sélectionner inconnu.pdf" });
    await user.click(checkbox);
    expect(screen.getByRole("button", { name: "Valider la sélection" })).toBeDisabled();
    const download = screen.getByRole("button", { name: "Télécharger la sélection" });
    vi.mocked(downloadDossierSelection).mockRejectedValueOnce(new Error("Indisponible"));
    await user.click(download);
    expect(downloadDossierSelection).toHaveBeenCalledExactlyOnceWith("project", [unknown], expect.anything(), expect.any(Function));
    expect(await screen.findByRole("alert")).toHaveTextContent("inconnu.pdf");
    expect(checkbox).toBeChecked();
    await user.click(download);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(reclassify).not.toHaveBeenCalled();
  });

  it("requires an explicit click and a category for every selected eligible document", async () => {
    const user = userEvent.setup();
    show([
      document("plan"), document("cctp", { detectedCategory: "cctp" }),
      document("unknown", { detectedCategory: "a_classer", classificationStatus: "ambiguous" }),
      document("upload", { uploadStatus: "pending" }), document("deleted", { isBeingDeleted: true }),
    ]);
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner les pièces affichées" }));
    expect(screen.getByRole("checkbox", { name: "Sélectionner upload.pdf" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Sélectionner deleted.pdf" })).not.toBeChecked();
    const validate = screen.getByRole("button", { name: "Valider la sélection" });
    expect(validate).toBeDisabled();
    expect(reclassify).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByRole("combobox", { name: "Catégorie de unknown.pdf" }), "annexes");
    await user.click(validate);
    await waitFor(() => expect(reclassify).toHaveBeenCalledExactlyOnceWith({ projectId: "project", documents: [
      { documentId: "plan", category: "plans" }, { documentId: "cctp", category: "cctp" },
      { documentId: "unknown", category: "annexes" },
    ] }));
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Sélectionner plan.pdf" })).not.toBeChecked());
    // The batch response includes the revalidated dossier.
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps only failed documents selected and retains their category for a retry", async () => {
    const user = userEvent.setup();
    reclassify.mockResolvedValueOnce([
      { documentId: "first", error: null },
      { documentId: "retry", error: "Enregistrement indisponible" },
    ]);
    show([document("first"), document("retry")]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Catégorie de retry.pdf" }), "cctp");
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner les pièces affichées" }));
    await user.click(screen.getByRole("button", { name: "Valider la sélection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enregistrement indisponible");
    expect(screen.getByRole("checkbox", { name: "Sélectionner first.pdf" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Sélectionner retry.pdf" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Catégorie de retry.pdf" })).toHaveValue("cctp");
    await user.click(screen.getByRole("button", { name: "Valider la sélection" }));
    await waitFor(() => expect(reclassify).toHaveBeenCalledTimes(2));
    expect(reclassify).toHaveBeenLastCalledWith({ projectId: "project", documents: [{ documentId: "retry", category: "cctp" }] });
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("splits a cross-page selection and never replays a batch whose confirmation was lost", async () => {
    const documents = Array.from({ length: CLASSIFICATION_BATCH_SIZE * 2 + 1 }, (_, index) => ({
      documentId: String(index), category: "plans" as const, drawingKind: "coupe" as const,
    }));
    const first = documents.slice(0, CLASSIFICATION_BATCH_SIZE);
    reclassify.mockResolvedValueOnce(first.map(({ documentId }) => ({ documentId, error: null })))
      .mockRejectedValueOnce(Error("offline"));
    const result = await saveDocumentClassifications("project", documents, vi.fn());
    expect(reclassify).toHaveBeenCalledTimes(2);
    expect(reclassify).toHaveBeenNthCalledWith(1, { projectId: "project", documents: first });
    expect(result.successful).toEqual(first.map(doc => doc.documentId));
    expect(Object.keys(result.failures)).toEqual(documents.slice(CLASSIFICATION_BATCH_SIZE).map(doc => doc.documentId));
  });

  it("offers no bulk controls in a read-only dossier", () => {
    show([document("plan")], true);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Valider la sélection" })).not.toBeInTheDocument();
  });
});

function navigation(active: AffaireWorkbenchSection, onSelect: (section: AffaireWorkbenchSection) => void, { criticalCount = 0, showTakeoff = false } = {}) {
  return affairePageNavigation({ route: { projectId: PROJECT, onHub: true, current: active, currentIsPage: true }, showTakeoff, criticalCount, onSelect });
}

// The hub's sections, as its head stands them under itself.
describe("affaire navigation", () => {
  it("selects Métrés between Dossier and Chiffrage in place of following its link", async () => {
    const onSelect = vi.fn();
    render(<AffaireSectionsUnderHead navigation={navigation("overview", onSelect, { showTakeoff: true })} />);

    const rail = within(screen.getByRole("navigation", { name: "Navigation de l'affaire" }));
    const dossier = rail.getByRole("link", { name: "Dossier" });
    const takeoff = rail.getByRole("link", { name: "Métrés" });
    const estimate = rail.getByRole("link", { name: "Chiffrage" });
    expect(takeoff).toHaveAttribute("href", `/dashboard/affaires/${PROJECT}?view=takeoff`);
    await userEvent.click(takeoff);
    expect(onSelect).toHaveBeenCalledWith("takeoff");
    expect(followed).not.toHaveBeenCalled();
    expect(dossier.nextElementSibling).toBe(takeoff);
    expect(takeoff.nextElementSibling).toBe(estimate);
  });

  it("omits the takeoff section when it is unavailable and ends with the purchasing link", () => {
    render(<AffaireSectionsUnderHead navigation={navigation("overview", vi.fn())} />);

    const rail = within(screen.getByRole("navigation", { name: "Navigation de l'affaire" }));
    expect(rail.queryByRole("link", { name: "Métrés" })).not.toBeInTheDocument();
    const links = rail.getAllByRole("link");
    expect(links.at(-1)).toHaveAccessibleName("Achats");
    expect(links.at(-1)).toHaveAttribute("href", `/dashboard/affaires/${PROJECT}/demandes-materiel`);
  });

  it("announces the critical points on « Points à traiter »", () => {
    render(<AffaireSectionsUnderHead navigation={navigation("register", vi.fn(), { criticalCount: 2 })} />);

    const register = within(screen.getByRole("navigation", { name: "Navigation de l'affaire" })).getByRole("link", { name: /^Points à traiter/ });
    expect(register).toHaveAttribute("aria-current", "page");
    expect(register).toHaveAccessibleDescription("2 points critiques");
  });

  it("keeps the focused control visible when the count and available destinations change in the same section", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { rerender } = render(<AffaireSectionsUnderHead navigation={navigation("dossier", onSelect)} />);
    const rail = screen.getByRole("navigation", { name: "Navigation de l'affaire" });
    const dossier = within(rail).getByRole("link", { name: "Dossier" });
    const submission = within(rail).getByRole("link", { name: "Remise" });
    Object.defineProperty(rail, "clientWidth", { value: 300 });
    vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 44));
    vi.spyOn(dossier, "getBoundingClientRect").mockImplementation(() => new DOMRect(100 - rail.scrollLeft, 0, 80, 44));
    vi.spyOn(submission, "getBoundingClientRect").mockImplementation(() => new DOMRect(550 - rail.scrollLeft, 0, 80, 44));
    for (const control of within(rail).getAllByRole("link").slice(0, -1)) {
      await user.tab();
      expect(control).toHaveFocus();
    }
    expect(rail.scrollLeft).toBe(330);

    rerender(<AffaireSectionsUnderHead navigation={navigation("dossier", onSelect, { criticalCount: 1, showTakeoff: true })} />);

    expect(dossier).toHaveAttribute("aria-current", "page");
    expect(within(rail).getByRole("link", { name: "Métrés" })).toBeVisible();
    expect(submission).toHaveFocus();
    expect(rail.scrollLeft).toBe(330);
  });
});

describe("affaireSectionFromLocation", () => {
  it("opens the takeoff's zone in Métrés, keeping explicit links from Chiffrage", () => {
    expect(affaireSectionFromLocation(new URLSearchParams(), "#metre")).toBe("takeoff");
    expect(affaireSectionFromLocation(new URLSearchParams("view=estimate"), "#metre")).toBe("estimate");
    expect(affaireSectionFromLocation(new URLSearchParams("view=overview"), "#metre")).toBe("takeoff");
    expect(affaireSectionFromLocation(new URLSearchParams("view=overview&metreOptions=1"), "")).toBe("takeoff");
  });

  it("opens the affaire on its overview, the dossier only when the address names it", () => {
    expect(affaireSectionFromLocation(new URLSearchParams(), "")).toBe("overview");
    expect(affaireSectionFromLocation(new URLSearchParams("created=1"), "")).toBe("overview");
    expect(affaireSectionFromLocation(new URLSearchParams("view=dossier"), "")).toBe("dossier");
    expect(affaireSectionFromLocation(new URLSearchParams("view=inconnue"), "")).toBe("overview");
  });

  it("opens the documents' drawer over the section the address names, over the overview without one", () => {
    expect(affaireSectionFromLocation(new URLSearchParams("view=overview&tab=activite&intakeDocument=doc-1"), "#intake")).toBe("overview");
    expect(affaireSectionFromLocation(new URLSearchParams("view=dossier&intakeDocument=doc-1"), "#intake")).toBe("dossier");
    expect(affaireSectionFromLocation(new URLSearchParams("intakeDocument=doc-1"), "#intake")).toBe("overview");
    expect(affaireSectionFromLocation(new URLSearchParams(), "#intake")).toBe("overview");
    expect(affaireSectionFromLocation(new URLSearchParams("view=overview"), "#brief")).toBe("dossier");
  });
});

describe("the overview's tab in the address", () => {
  it("opens the tab the address names, « Avancement » otherwise, and reads the versions where a tab shows them", () => {
    expect(affaireOverviewTabFromParam("versions")).toBe("versions");
    expect(affaireOverviewTabFromParam("activite")).toBe("activite");
    expect(affaireOverviewTabFromParam("inconnu")).toBe("avancement");
    expect(affaireOverviewTabFromParam(null)).toBe("avancement");
    expect(affaireSectionShowsPanel("timeline", "overview")).toBe(false);
    expect(affaireSectionShowsPanel("timeline", "overview", "versions")).toBe(true);
    expect(affaireSectionShowsPanel("timeline", "overview", "activite")).toBe(true);
    expect(affaireSectionShowsPanel("timeline", "estimate")).toBe(true);
  });
});
