import { cleanup,fireEvent,render,screen,within } from "@testing-library/react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

// Mock toast (required by TakeoffReviewTable import chain)
const mockToast = {
  push: vi.fn(),
  dismiss: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
};
vi.mock("@/components/feedback/toast-provider", () => ({
  useToast: () => mockToast,
}));

import { EvidencePanel } from "@/components/takeoff/EvidencePanel";
import type { ReviewItem } from "@/components/takeoff/TakeoffReviewPage";

const ITEM_ID = "44444444-4444-4444-8444-444444444444";

function makeItem(overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    id: ITEM_ID,
    designation: "Tube PVC 100mm",
    quantity: 12,
    unit: "ml",
    confidence: 0.85,
    evidence: "Extrait page 3, ligne 12: tube PVC diametre 100",
    source_file_name: "plan.pdf",
    source_page: 3,
    metadata: { category: "tuyauterie" },
    is_excluded: false,
    exclusion_reason: null,
    is_verified: false,
    verified_at: null,
    verified_by: null,
    created_at: "2026-02-25T09:00:00.000Z",
    updated_at: "2026-02-25T10:00:00.000Z",
    _dirty: false,
    _saving: false,
    _error: null,
    ...overrides,
  };
}

describe("EvidencePanel", () => {
  const defaultProps = {
    itemIndex: 2,
    totalItems: 10,
    onClose: vi.fn(),
    onNavigate: vi.fn(),
    onUpdateEvidence: vi.fn(),
    onUpdateSourcePage: vi.fn(),
    onMarkVerified: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("montre le calcul humain et conserve la preuve d’origine sans remettre le refus dans l’éditeur", () => {
    const item = makeItem({
      evidence: "Repère S1 · Contrôle indépendant non vérifiable · Repère masqué",
      metadata: { interrupted_control: "Repère masqué" }, quantity_entry_note: "Local B, 1 repère = 1 siphon.",
      is_verified: true,
    });
    render(<EvidencePanel item={item} {...defaultProps} />);
    expect(screen.getByText("Local B, 1 repère = 1 siphon.")).toBeVisible();
    expect(screen.queryByText(/Repère masqué/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Modifier" }));
    expect(screen.getByLabelText("Preuve")).toHaveValue("Repère S1");
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(defaultProps.onUpdateEvidence).not.toHaveBeenCalled();
  });

  it("does not render signed document link for unsafe urls", () => {
    render(
      <EvidencePanel
        item={makeItem({
          metadata: {
            category: "tuyauterie",
            signed_document_url: "javascript:alert('x')",
          },
        })}
        {...defaultProps}
      />
    );

    expect(
      screen.queryByRole("link", { name: /ouvrir le document source/i })
    ).toBeNull();
  });

  // TI-749: the panel shows the line's level and its reasons from lineConfidence, never a share of a score. Ways it
  // fails: a bar and a « 50 % » badge, a level read on local 80/50 thresholds that ignore the doubts, no reasons.
  it("shows the level of a vector line with its doubts, and no share", () => {
    render(<EvidencePanel item={makeItem({ confidence: 0.5, metadata: { vector: { group_id: "g-1" },
      confidence: { rule_version: 1, doubts: ["DN_NOT_READ", "PARALLEL_TWIN_RUNS"] } } })} {...defaultProps} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Moyenne")).toBeVisible();
    const reasons = within(dialog).getByRole("list", { name: "Raisons du niveau de confiance" });
    expect(within(reasons).getAllByRole("listitem").map((entry) => entry.textContent)).toEqual([
      "Diamètre non lu sur le plan.",
      "Des tronçons parallèles très proches sont comptés chacun : la conduite est peut-être comptée deux fois.",
    ]);
    expect(dialog.textContent).not.toMatch(/%/);
  });

  // N80, written before the fix: the panel of a free reading's line named its designation and its proof but never the
  // quantity it proves, nor where it sits on the plan: the member validated a figure the panel did not show.
  it("shows the line's quantity with its unit, and where it sits on the plan", () => {
    render(<EvidencePanel item={makeItem({ quantity: 12.5, unit: "ml", source_file_name: "CVC-R+1.pdf", source_page: 3,
      metadata: { category: "tuyauterie", rule_inputs: { level: "R+1", zone: "Z2" } } })} {...defaultProps} />);
    const dialog = screen.getByRole("dialog");
    const quantity = within(dialog).getByRole("region", { name: "Quantité" });
    expect(quantity).toHaveTextContent("12,5 ml");
    const location = within(dialog).getByRole("region", { name: "Emplacement sur le plan" });
    expect(within(location).getByText("CVC-R+1.pdf")).toBeVisible();
    expect(within(location).getByText("3")).toBeVisible();
    expect(within(location).getByText("R+1")).toBeVisible();
    expect(within(location).getByText("Z2")).toBeVisible();
    expect(within(location).queryByText("Bâtiment")).toBeNull();
  });

  it("says when nothing places the line on the plan", () => {
    render(<EvidencePanel item={makeItem({ designation: "Calorifuge", source_file_name: null, source_page: null })} {...defaultProps} />);
    const location = within(screen.getByRole("dialog")).getByRole("region", { name: "Emplacement sur le plan" });
    expect(location).toHaveTextContent("Emplacement non renseigné.");
  });

  it("shows a vector line read before the rule at medium, not high, with the reason to read it again", () => {
    render(<EvidencePanel item={makeItem({ confidence: 0.9, metadata: { vector: { group_id: "g-1" } } })} {...defaultProps} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Moyenne")).toBeVisible();
    expect(within(dialog).queryByText("Élevée")).toBeNull();
    expect(within(dialog).getByRole("listitem")).toHaveTextContent("Lecture antérieure à la règle de confiance");
  });
});
