import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { updateAffaireProjectMetadataAction } from "@/app/dashboard/affaires/_actions/project";
import { createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { AffaireHubHeader } from "./AffaireHubHeader";
import { ConsultationDeadlineSuggestion } from "./ConsultationDeadlineSuggestion";

const openPlanPdf = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/plan-pdf-client", () => ({ openPlanPdf }));
vi.mock("@/app/dashboard/affaires/_actions/project", () => ({ updateAffaireProjectMetadataAction: vi.fn() }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({ NavigationLink: () => null }));

const rules: DossierDocument = {
  documentId: "rc-1", fileName: "Règlement.pdf", detectedCategory: "annexes", classificationSource: "manual",
  classificationStatus: "classified", confidence: 1, uploadStatus: "uploaded", issues: [],
  extractedMetadata: { ...createEmptyAffaireIntakeExtractedMetadata(), consultationRules: true },
};
beforeEach(() => { vi.clearAllMocks(); });

function editor(portal: HTMLElement, deadline = "") {
  return <AffaireHubHeader projectId="projet" section="overview" stage="Étude" currentVersion={null}
    values={{ projectName: "École", clientName: "Commune", reference: "26-041", deadline }}
    readOnlyReview={false} editing onEditingChange={vi.fn()} editPortalTarget={portal} documents={[rules]} />;
}

it("propose la page de remise en édition, ne remplit le champ qu'au clic et ne sauvegarde rien", async () => {
  const portal = document.body.appendChild(document.createElement("div"));
  const destroy = vi.fn().mockResolvedValue(undefined);
  openPlanPdf.mockResolvedValue({ destroy, promise: Promise.resolve({
    numPages: 2,
    getPage: async (n: number) => ({
      cleanup: vi.fn(),
      getTextContent: async () => ({ items: [{ str: n === 1 ? "Questions avant le 15 janvier 2027 à 12 h" :
        "Date limite de remise des offres le vendredi 22 janvier 2027 à 12 h, heure de Paris" }] }),
    }),
  }) });
  const view = render(editor(portal));
  try {
    const form = within(portal);
    const choose = await form.findByRole("button", { name: /Reprendre le 22/ });
    expect(openPlanPdf).toHaveBeenCalledExactlyOnceWith("/api/affaires/projet/intake/files/rc-1/preview");
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(form.getByRole("link", { name: /Règlement.pdf · p. 2/ })).toHaveAttribute("href", "/api/affaires/projet/intake/files/rc-1/preview#page=2");
    const input = form.getByLabelText(/Remise de l’offre/);
    expect(input).toHaveValue("");
    fireEvent.click(choose);
    expect(input).toHaveValue("2027-01-22T12:00");
    fireEvent.change(input, { target: { value: "2027-01-23T10:15" } });
    expect(input).toHaveValue("2027-01-23T10:15");
    expect(updateAffaireProjectMetadataAction).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    portal.remove();
  }
});

it("ne lit aucun PDF lorsque la date est déjà connue, même si elle est effacée pendant l’édition", () => {
  const portal = document.body.appendChild(document.createElement("div"));
  const view = render(editor(portal, "2027-01-21T12:00"));
  try {
    fireEvent.change(within(portal).getByLabelText(/Remise de l’offre/), { target: { value: "" } });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(openPlanPdf).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    portal.remove();
  }
});

it("ignore les annexes, les classements non validés, les fichiers trop lourds et les règlements concurrents", () => {
  for (const documents of [
    [{ ...rules, extractedMetadata: createEmptyAffaireIntakeExtractedMetadata() }],
    [{ ...rules, classificationSource: "ai" as const }], [{ ...rules, sizeBytes: 17 * 1024 ** 2 }],
    [rules, { ...rules, documentId: "rc-2" }],
  ]) {
    const view = render(<ConsultationDeadlineSuggestion projectId="projet" documents={documents} onChoose={vi.fn()} />);
    expect(view.container).toBeEmptyDOMElement();
    view.unmount();
  }
  expect(openPlanPdf).not.toHaveBeenCalled();
});

it("laisse la saisie manuelle disponible quand le lecteur échoue", async () => {
  openPlanPdf.mockRejectedValueOnce(new Error("PDF protégé"));
  const choose = vi.fn();
  render(<ConsultationDeadlineSuggestion projectId="projet" documents={[rules]} onChoose={choose} />);
  expect(await screen.findByText(/Date à vérifier/)).toBeVisible();
  expect(choose).not.toHaveBeenCalled();
});
