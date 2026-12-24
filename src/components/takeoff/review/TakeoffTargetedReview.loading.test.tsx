import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A level C review shows its own frame while the reading's frame (a lazy chunk) loads, then hands over to it. Way it
// failed (TKR03, after #1004 made that chunk heavier): the loading frame offered the line's decision, the member opened
// « Corriger l’unité » there, and the reading's frame, arriving a moment later, mounted the decision again: the dialog
// closed under the typed unit and the focus went to the list. In a file of its own: the chunk, once loaded, stays loaded.

const viewerChunk = vi.hoisted(() => {
  let release: () => void = () => undefined;
  const loaded = new Promise<void>((resolve) => { release = resolve; });
  return { loaded, release: () => release() };
});
vi.mock("@/components/takeoff/review/TakeoffVectorViewer", async (importOriginal) => {
  await viewerChunk.loaded;
  return importOriginal();
});
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: { tenant_role: "member" }, tenantId: "tenant" }) }));
vi.mock("@/hooks/useFeatureFlag", () => ({ useFeatureFlag: () => ({ enabled: false, value: null }) }));
vi.mock("@/lib/takeoff/client", () => ({
  fetchTakeoffReview: vi.fn(),
  fetchTakeoffDpgfSummary: vi.fn(),
  patchTakeoffItems: vi.fn(),
  applyTakeoffJob: vi.fn(),
  isTakeoffApiError: () => false,
  TAKEOFF_WRITE_REQUEST_TIMEOUT_MS: 1000,
}));
vi.mock("@/lib/takeoff/page-contributions-client", () => ({
  fetchTakeoffJobPageContributions: vi.fn(),
  fetchLaunchPageContributions: vi.fn(),
}));
vi.mock("@/components/takeoff/useTakeoffRequestActivity", () => ({ useTakeoffRequestActivity: () => ({ data: undefined }) }));

import { TakeoffTargetedReview } from "@/components/takeoff/review/TakeoffTargetedReview";
import { fetchTakeoffDpgfSummary, fetchTakeoffReview } from "@/lib/takeoff/client";
import { fetchTakeoffJobPageContributions } from "@/lib/takeoff/page-contributions-client";
import type { TakeoffJobItem } from "@/lib/takeoff/types";

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";
const WELD = "33333333-3333-4333-8333-333333333331";

const weld: TakeoffJobItem = { id: WELD, designation: "Soudures fictives", quantity: 2, unit: "kg", confidence: 0.4, evidence: "Plan",
  source_file_name: "plan-fictif.pdf", source_page: 1, metadata: {}, is_excluded: false, exclusion_reason: null, is_verified: false,
  verified_at: null, verified_by: null, created_at: "2026-11-04T10:00:00.000Z", updated_at: "2026-11-04T10:00:00.000Z",
  rule_results: [{ rule: "non_observable", status: "fail", code: "NON_OBSERVABLE_TO_ENTER", version: 1, acceptable: false,
    reason: "Soudures : le plan ne les montre pas, quantité à saisir." }],
  rules_stale: false, rules_evaluated_at: "2026-11-04T10:00:01.000Z" };

beforeEach(() => {
  vi.mocked(fetchTakeoffReview).mockResolvedValue({
    job: { id: JOB_ID, status: "completed", level: "C", source_file_name: "plan-fictif.pdf", plan_set_id: null, version_number: 1 },
    items: { data: [weld], pagination: { total: 1, offset: 0, limit: 200 } },
  } as never);
  vi.mocked(fetchTakeoffDpgfSummary).mockRejectedValue(new Error("Rapprochement indisponible."));
  vi.mocked(fetchTakeoffJobPageContributions).mockResolvedValue({ version_id: VERSION_ID, pages: [], jobs: [],
    unidentified_item_ids: [], other_takeoff_line_count: 0 });
  // Two points in the note: the DPGF check that stops the send, then a line without a price in « Couverture ».
  const context = { version_id: VERSION_ID, item_pricing: [], unlinked_item_ids: [WELD], posts: [] };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).endsWith("/review-context")
    ? new Response(JSON.stringify({ ok: true, data: context }), { status: 200 }) : new Response(null, { status: 404 })));
  window.history.replaceState(null, "", `/?line=${WELD}`);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("TakeoffTargetedReview while the reading's frame loads (level C)", () => {
  it("offers the line's decision once, in the reading's frame, where a unit being corrected stays", async () => {
    render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" canEdit />);
    // The line is loaded, the reading's frame is not: the decision waits for it, as the lines do.
    await screen.findByText("Chargement de la lecture vectorielle…");
    await waitFor(() => expect(fetchTakeoffReview).toHaveBeenCalled());
    expect(screen.getByText("Chargement de la décision…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Corriger l’unité (kg)" })).toBeNull();
    // The other points of the note, unfolded while the plan loads: they used to fold again under the member's finger.
    const others = await screen.findByRole("button", { name: /autres? points?$/ });
    fireEvent.click(others);
    expect(others).toHaveAttribute("aria-expanded", "true");

    viewerChunk.release();
    const frame = await screen.findByRole("region", { name: "Lecture vectorielle du plan" });
    expect(others).not.toBeInTheDocument();
    expect(await within(frame).findByRole("button", { name: /autres? points?$/ })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(await within(frame).findByRole("button", { name: "Corriger l’unité (kg)" }));
    const dialog = await screen.findByRole("dialog", { name: "Corriger l’unité" });
    fireEvent.change(within(dialog).getByLabelText("Unité"), { target: { value: "u" } });
    expect(within(dialog).getByRole("button", { name: "Enregistrer" })).toBeEnabled();
    expect(screen.queryByText("Chargement de la décision…")).toBeNull();
  });
});
