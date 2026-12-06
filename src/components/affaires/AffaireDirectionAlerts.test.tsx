import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";

vi.mock("@/app/dashboard/_actions/direction", () => ({ updateDirectionAlertStatusAction: vi.fn() }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => <a data-prefetch={String(prefetch)} {...props} />,
}));
vi.mock("@/components/affaires/AffaireFinishLineActions", () => ({ AffaireFinishLineActions: () => null }));
vi.mock("@/components/affaires/AffaireOrderDraftsPanel", () => ({ AffaireOrderDraftsPanel: () => null }));

import { AffaireDirectionAlertsLine, AffaireDirectionAlertsPanel } from "./AffaireDirectionAlerts";
import { AffairePilotagePanel } from "./AffaireJourneyPanel";

// Fictional alerts of a fictional affaire.
const alert = (key: string, overrides: Partial<DirectionSyntheticAlert> = {}): DirectionSyntheticAlert => ({
  alertKey: `projet-1:version-1:${key}`, projectId: "projet-1", projectName: "Résidence fictive",
  versionId: "version-1", jobId: "job-1", latestJobId: null, level: "warning", label: `Alerte ${key}`,
  reasons: ["Écart fictif."], status: "to_process", alertIds: [`a-${key}`], lotLabels: [], ...overrides,
});

const OVERVIEW = "/dashboard/affaires/projet-1?view=overview";
// The line's sign is drawn (its shape tells blocking from to-settle); the sentence beside it carries the words.
const signOf = (container: HTMLElement) => container.querySelector("[data-slot='state-sign']")?.getAttribute("data-kind");

describe("the alerts line of the hub's other sections", () => {
  it("says how many alerts are still to process, with the sign of the most severe, and opens the overview on them", async () => {
    const onOpen = vi.fn();
    const { container } = render(<AffaireDirectionAlertsLine onOpen={onOpen} href={OVERVIEW} alerts={[
      alert("a"), alert("b", { level: "critical" }), alert("c", { status: "assumed" }),
    ]} />);
    expect(screen.getByText("2 alertes de direction à traiter")).toBeVisible();
    expect(signOf(container)).toBe("blocking");
    const link = screen.getByRole("link", { name: "Voir les alertes" });
    expect(link).toHaveAttribute("href", OVERVIEW);
    expect(screen.queryByRole("button")).toBeNull();
    await userEvent.click(link);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("names a single alert by its label, with the sign of a point to settle", () => {
    const { container } = render(<AffaireDirectionAlertsLine onOpen={vi.fn()} href={OVERVIEW} alerts={[alert("a", { label: "Quantités hors tendance" })]} />);
    expect(screen.getByText(/Quantités hors tendance/).textContent).toBe("Alerte de direction à traiter : Quantités hors tendance");
    expect(signOf(container)).toBe("proposed");
    expect(screen.getByRole("link", { name: "Voir l’alerte" })).toBeVisible();
  });

  it("says nothing once no alert is to process", () => {
    const { container } = render(<AffaireDirectionAlertsLine onOpen={vi.fn()} href={OVERVIEW}
      alerts={[alert("a", { status: "assumed" }), alert("b", { status: "false_positive" })]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("the alerts where the overview lists them", () => {
  it("lists them as points of a fresh-start affaire, and a request brings the first one to process into focus", () => {
    const alerts = [alert("a", { status: "assumed" }), alert("b", { label: "Quantités hors tendance" })];
    const { rerender } = render(<AffaireDirectionAlertsPanel alerts={alerts} />);
    const points = within(screen.getByRole("list", { name: "Alertes de direction" })).getAllByRole("listitem");
    expect(points).toHaveLength(2);
    expect(within(points[1]).getByRole("button", { name: "Assumer" })).toBeVisible();
    expect(document.body).toHaveFocus();
    rerender(<AffaireDirectionAlertsPanel alerts={alerts} focusRequest={1} />);
    expect(points[1]).toHaveFocus();
  });

  it("shows no panel for an affaire without alert", () => {
    const { container } = render(<AffaireDirectionAlertsPanel alerts={[]} focusRequest={1} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps the alerts in view at the remise, and the overview's points answer the line's request", () => {
    const props = {
      projectId: "projet-1", projectName: "Résidence fictive",
      intakeWorkspace: { documents: [], missingPieces: [], briefDraft: null } as never,
      dpgfSource: null, plansSummary: null, approvalSummary: null, registerSummary: null,
      currentVersion: { id: "version-1", status: "draft" as const, versionNumber: 1 }, lineCount: 0,
      directionAlerts: [alert("a", { label: "Quantités hors tendance" })],
    };
    const submission = render(<AffairePilotagePanel {...props} workspaceView="submission" />);
    expect(within(screen.getByRole("list", { name: "Alertes de direction" })).getByText("Quantités hors tendance")).toBeVisible();
    submission.unmount();

    const { rerender } = render(<AffairePilotagePanel {...props} workspaceView="overview" focusAlertsRequest={0} />);
    const point = within(screen.getByRole("list", { name: "Points à traiter" })).getByRole("listitem");
    rerender(<AffairePilotagePanel {...props} workspaceView="overview" focusAlertsRequest={1} />);
    expect(point).toHaveFocus();
  });
});
