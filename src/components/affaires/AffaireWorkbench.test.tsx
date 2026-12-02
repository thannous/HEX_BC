import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AffaireDossierOverview, AffaireWorkbench, affaireSectionFromLocation } from "@/components/affaires/AffaireWorkbench";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";

const { reclassify, refresh } = vi.hoisted(() => ({ reclassify: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({ reclassifyAffaireDocument: reclassify }));

function document(id: string, overrides: Partial<DossierDocument> = {}): DossierDocument {
  return {
    documentId: id, fileName: `${id}.pdf`, uploadStatus: "uploaded",
    detectedCategory: "plans", classificationStatus: "classified", classificationSource: "ai",
    confidence: 0.99, issues: [],
    extractedMetadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
    ...overrides,
  };
}

function show(documents: DossierDocument[], isReadOnly = false) {
  const workspace: AffaireIntakeWorkspace = {
    projectId: "project", uploadId: null, canManageDocuments: true,
    documents, missingPieces: [], briefDraft: null,
  };
  return render(<AffaireDossierOverview workspace={workspace} clientName={null} registerSummary={null}
    registerEntries={[]} isReadOnly={isReadOnly} onOpenDocuments={vi.fn()} onAddDocuments={vi.fn()}
    onOpenDocument={vi.fn()} onReviewBrief={vi.fn()} onOpenRegister={vi.fn()} estimateHref={null} versionLabel="V1" />);
}

describe("dossier selection validation", () => {
  beforeEach(() => { vi.clearAllMocks(); reclassify.mockReset().mockResolvedValue(undefined); });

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
    await waitFor(() => expect(reclassify).toHaveBeenCalledTimes(3));
    expect(reclassify.mock.calls.map(([input]) => [input.documentId, input.category])).toEqual([
      ["plan", "plans"], ["cctp", "cctp"], ["unknown", "annexes"],
    ]);
    await waitFor(() => expect(screen.getByRole("checkbox", { name: "Sélectionner plan.pdf" })).not.toBeChecked());
    // Each classification re-renders the page in its own response. A refresh after them held the
    // saved state back until its own render had landed (TI-722).
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps only failed documents selected and retains their category for a retry", async () => {
    const user = userEvent.setup();
    reclassify.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Enregistrement indisponible"));
    show([document("first"), document("retry")]);
    await user.selectOptions(screen.getByRole("combobox", { name: "Catégorie de retry.pdf" }), "cctp");
    await user.click(screen.getByRole("checkbox", { name: "Sélectionner les pièces affichées" }));
    await user.click(screen.getByRole("button", { name: "Valider la sélection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enregistrement indisponible");
    expect(screen.getByRole("checkbox", { name: "Sélectionner first.pdf" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Sélectionner retry.pdf" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Catégorie de retry.pdf" })).toHaveValue("cctp");
    await user.click(screen.getByRole("button", { name: "Valider la sélection" }));
    await waitFor(() => expect(reclassify).toHaveBeenCalledTimes(3));
    expect(reclassify).toHaveBeenLastCalledWith({ projectId: "project", documentId: "retry", category: "cctp" });
  });

  it("offers no bulk controls in a read-only dossier", () => {
    show([document("plan")], true);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Valider la sélection" })).not.toBeInTheDocument();
  });
});

describe("affaire navigation", () => {
  it("selects Métrés between Dossier and Chiffrage", async () => {
    const onSelect = vi.fn();
    render(<AffaireWorkbench active="overview" onSelect={onSelect} criticalCount={0} showTakeoff>{null}</AffaireWorkbench>);

    const navigation = within(screen.getByRole("navigation", { name: "Navigation de l'affaire" }));
    const dossier = navigation.getByRole("button", { name: "Dossier" });
    const takeoff = navigation.getByRole("button", { name: "Métrés" });
    const estimate = navigation.getByRole("button", { name: "Chiffrage" });
    await userEvent.click(takeoff);
    expect(onSelect).toHaveBeenCalledWith("takeoff");
    expect(dossier.nextElementSibling).toBe(takeoff);
    expect(takeoff.nextElementSibling).toBe(estimate);
  });

  it("omits the takeoff section when it is unavailable", () => {
    render(<AffaireWorkbench active="overview" onSelect={vi.fn()} criticalCount={0}>{null}</AffaireWorkbench>);

    const navigation = within(screen.getByRole("navigation", { name: "Navigation de l'affaire" }));
    expect(navigation.queryByRole("button", { name: "Métrés" })).not.toBeInTheDocument();
  });

  it("keeps the focused control visible when the count and available destinations change in the same section", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    const { rerender } = render(<AffaireWorkbench active="dossier" onSelect={onSelect} criticalCount={0}>{null}</AffaireWorkbench>);
    const rail = screen.getByRole("navigation", { name: "Navigation de l'affaire" });
    const dossier = within(rail).getByRole("button", { name: "Dossier" });
    const submission = within(rail).getByRole("button", { name: "Remise" });
    Object.defineProperty(rail, "clientWidth", { value: 300 });
    vi.spyOn(rail, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 44));
    vi.spyOn(dossier, "getBoundingClientRect").mockImplementation(() => new DOMRect(100 - rail.scrollLeft, 0, 80, 44));
    vi.spyOn(submission, "getBoundingClientRect").mockImplementation(() => new DOMRect(550 - rail.scrollLeft, 0, 80, 44));
    for (const control of within(rail).getAllByRole("button")) {
      await user.tab();
      expect(control).toHaveFocus();
    }
    expect(rail.scrollLeft).toBe(330);

    rerender(<AffaireWorkbench active="dossier" onSelect={onSelect} criticalCount={1} showTakeoff>{null}</AffaireWorkbench>);

    expect(dossier).toHaveAttribute("aria-current", "page");
    expect(within(rail).getByRole("button", { name: "Métrés" })).toBeVisible();
    expect(submission).toHaveFocus();
    expect(rail.scrollLeft).toBe(330);
  });
});

describe("affaireSectionFromLocation", () => {
  // The takeoff's zone sits in « Vue d’ensemble » and « Chiffrage »: its anchor lands on one of them, never on the dossier.
  it("opens the takeoff's zone from its anchor, in the overview unless the link names « Chiffrage »", () => {
    expect(affaireSectionFromLocation(new URLSearchParams(), "#metre")).toBe("overview");
    expect(affaireSectionFromLocation(new URLSearchParams("view=estimate"), "#metre")).toBe("estimate");
    expect(affaireSectionFromLocation(new URLSearchParams("view=dossier"), "#metre")).toBe("overview");
  });
});
