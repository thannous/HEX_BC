import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buttonVariants } from "@/components/ui/button";
import type { TakeoffAnalysisSettings } from "@/lib/takeoff/analysis-settings-contract";
import { TAKEOFF_ANALYSIS_PARAM } from "@/lib/takeoff/atelier-proof";
import {
  FIXTURE_PROJECT,
  fixtureActivityJob,
  fixtureRequest,
  fixtureThreePlans,
  fixtureUnit,
} from "@/lib/takeoff/request-activity.test-fixtures";

const settings = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("swr", () => ({ default: () => ({ data: settings.value, error: undefined, mutate: vi.fn() }) }));
let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => searchParams }));

import { TakeoffAnalysisOverview } from "./TakeoffAnalysisOverview";

const ITEM = "70000000-0000-4000-8000-000000000001";
const JOB = "60000000-0000-4000-8000-00000000000a";

function reviewSettings(review: TakeoffAnalysisSettings["review"]): TakeoffAnalysisSettings {
  return { methods: [], models: [], engines: ["Moteur fictif"], review, reviewUnavailable: false, list: null };
}

// The latest reading (three plans, A ready) and an older one, closed with a failure.
const latest = fixtureThreePlans();
const older = fixtureRequest([fixtureUnit("d", 1, { state: "failed", reasonCode: "TAKEOFF_PDF_CORRUPTED" })],
  [fixtureActivityJob("d")], { id: "30000000-0000-4000-8000-000000000002", createdAt: "2026-11-20T09:00:00.000Z",
    outcome: "failure", closedAt: "2026-11-20T09:10:00.000Z" });

function renderOverview(reviewLeads?: boolean) {
  return render(<TakeoffAnalysisOverview projectId={FIXTURE_PROJECT} viewerKey="tenant:member" current={latest}
    history={[older]} standaloneJobs={[]} describeStatus={(request) => request.outcome === "failure" ? "Échec" : "En cours"}
    canManageTemplate={false} pageControls={null} loading={false} paginatedHistory={false} reviewLeads={reviewLeads} />);
}

beforeEach(() => {
  searchParams = new URLSearchParams();
  settings.value = reviewSettings({ measured: 1, pending: 2, notMeasured: 1, points: [
    { id: "p1", label: "Lavabo fictif", quantity: 3, unit: "u", reason: "Quantité à confirmer",
      target: { kind: "item", itemId: ITEM, jobId: JOB } },
  ] });
});

afterEach(cleanup);

describe("TakeoffAnalysisOverview", () => {
  it("says the measured items as « measured / total », with a progress for assistive tech and the same sentence", () => {
    renderOverview();
    const reading = screen.getByRole("region", { name: "Lecture du 21 novembre" });
    expect(within(reading).getByText("Postes mesurés")).toBeInTheDocument();
    expect(within(reading).getByText("1 / 4")).toBeInTheDocument();
    const progress = within(reading).getByRole("progressbar", { name: "Postes mesurés" });
    expect(progress).toHaveAttribute("value", "1");
    expect(progress).toHaveAttribute("max", "4");
    expect(within(reading).getByRole("status")).toHaveTextContent("1 mesuré · 2 à vérifier · 1 non mesuré");
    expect(within(reading).getByText("Moteur IA")).toBeInTheDocument();
  });

  it("makes « Ouvrir la revue » the reading's one primary action, the points' link a plain link", () => {
    renderOverview();
    // The kit's own variants, read from the kit: the reading's action is primary, the points' one a link.
    expect(screen.getByRole("link", { name: "Ouvrir la revue de cette lecture" }).className)
      .toBe(buttonVariants({ variant: "primary", size: "md" }));
    const points = screen.getByRole("region", { name: "Postes à vérifier" });
    expect(within(points).getByRole("link", { name: /Voir tous les points/ }).className).toBe(buttonVariants({ variant: "link", size: "md" }));
    expect(within(points).getByText("2 points à traiter")).toHaveAttribute("data-variant", "warning");
    const row = within(points).getByRole("row", { name: /Lavabo fictif/ });
    expect(within(row).getByRole("cell", { name: "3 u" })).toBeInTheDocument();
    expect(within(row).getByText("Quantité à confirmer")).toBeInTheDocument();
  });

  it("steps the review back to an outline button when the page's next step is another", () => {
    renderOverview(false);
    expect(screen.getByRole("link", { name: "Ouvrir la revue de cette lecture" }).className)
      .toBe(buttonVariants({ variant: "outline", size: "md" }));
  });

  it("lists the history beside the reading, the shown reading pressed, and selects another in the address", () => {
    const replace = vi.spyOn(window.history, "replaceState");
    renderOverview();
    const history = screen.getByRole("region", { name: "Historique" });
    const [first, second] = within(history).getAllByRole("button");
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveAttribute("aria-pressed", "false");
    expect(second).toHaveTextContent("Échec");
    fireEvent.click(second);
    expect(String(replace.mock.calls.at(-1)?.[2])).toContain(`${TAKEOFF_ANALYSIS_PARAM}=request%3A${older.id}`);
    replace.mockRestore();
  });

  it("falls back to the plans read when the reading has no review yet", () => {
    settings.value = reviewSettings(null);
    renderOverview();
    const reading = screen.getByRole("region", { name: "Lecture du 21 novembre" });
    expect(within(reading).getByText("1 / 3")).toBeInTheDocument();
    expect(within(reading).getByRole("progressbar", { name: "Plans lus" })).toHaveAttribute("max", "3");
  });
});
