import { cleanup,render,screen,within } from "@testing-library/react";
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

  it("shows a vector line read before the rule at medium, not high, with the reason to read it again", () => {
    render(<EvidencePanel item={makeItem({ confidence: 0.9, metadata: { vector: { group_id: "g-1" } } })} {...defaultProps} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("Moyenne")).toBeVisible();
    expect(within(dialog).queryByText("Élevée")).toBeNull();
    expect(within(dialog).getByRole("listitem")).toHaveTextContent("Lecture antérieure à la règle de confiance");
  });
});
