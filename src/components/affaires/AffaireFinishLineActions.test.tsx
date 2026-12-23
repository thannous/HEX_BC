import { render,screen,within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach,describe,expect,it,vi } from "vitest";

import { ToastProvider } from "@/components/feedback/toast-provider";
import type { AffaireHubFinishLineSummaryResult } from "@/lib/affaires/server";
import { AffaireFinishLineActions } from "./AffaireFinishLineActions";

const {
  routerRefreshMock,
  requestEstimatePdfGenerationMock,
  fetchEstimatePdfStatusMock,
  fetchEstimatePdfLayoutConfigurationMock,
} = vi.hoisted(() => ({
  routerRefreshMock: vi.fn(),
  requestEstimatePdfGenerationMock: vi.fn(),
  fetchEstimatePdfStatusMock: vi.fn(),
  fetchEstimatePdfLayoutConfigurationMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    refresh: routerRefreshMock,
  }),
}));

vi.mock("@/lib/estimates/pdf-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/estimates/pdf-client")>(
    "@/lib/estimates/pdf-client"
  );

  return {
    ...actual,
    requestEstimatePdfGeneration: requestEstimatePdfGenerationMock,
    fetchEstimatePdfStatus: fetchEstimatePdfStatusMock,
    fetchEstimatePdfLayoutConfiguration: fetchEstimatePdfLayoutConfigurationMock,
  };
});

vi.mock("./AffaireOrderDraftsPanel", () => ({
  AffaireOrderDraftsPanel: () => (
    <div data-testid="affaire-order-drafts-panel">finish-line-orders-panel</div>
  ),
}));

function makeFinishLineSummary(
  overrides?: Partial<AffaireHubFinishLineSummaryResult>
): AffaireHubFinishLineSummaryResult {
  return {
    versionId: "version-1",
    submissionReadiness: {
      status: "warning",
      blockers: [],
      alerts: [
        {
          key: "supplier_price_outdated",
          category: "estimate_quality",
          severity: "warning",
          count: 1,
          item_ids: [],
          label: "Prix à revalider",
          description: "Certains prix datent.",
        },
      ],
      groups: [
        {
          category: "estimate_quality",
          blockers: [],
          alerts: [
            {
              key: "supplier_price_outdated",
              category: "estimate_quality",
              severity: "warning",
              count: 1,
              item_ids: [],
              label: "Prix à revalider",
              description: "Certains prix datent.",
            },
          ],
          blockerCount: 0,
          alertCount: 1,
        },
      ],
      checkedAt: "2026-03-11T09:00:00.000Z",
      stalePriceDays: 30,
      errorMessage: null,
    },
    readyToSend: {
      status: "warning",
      blockingFlags: [],
      warningFlags: [
        {
          key: "supplier_price_outdated",
          severity: "warning",
          count: 1,
          item_ids: [],
          label: "Prix à revalider",
          description: "Certains prix datent.",
        },
      ],
      checkedAt: "2026-03-11T09:00:00.000Z",
      stalePriceDays: 30,
      errorMessage: null,
    },
    readyToOrder: {
      status: "ready",
      counts: {
        totalSupplierLines: 3,
        draftableLines: 3,
        transferredLines: 0,
        blockedLines: 0,
      },
      errorMessage: null,
    },
    ...overrides,
  };
}

function renderActions(
  props: Partial<Parameters<typeof AffaireFinishLineActions>[0]> = {}
) {
  return render(
    <ToastProvider>
      <AffaireFinishLineActions
        projectId="project-1"
        projectName="Affaire test"
        currentVersion={{
          id: "version-1",
          status: "draft",
          versionNumber: 1,
        }}
        finishLineSummary={makeFinishLineSummary()}
        {...props}
      />
    </ToastProvider>
  );
}

function getLatestByTestId(testId: string) {
  const matches = screen.getAllByTestId(testId);
  return matches[matches.length - 1]!;
}

describe("AffaireFinishLineActions", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    requestEstimatePdfGenerationMock.mockReset();
    fetchEstimatePdfStatusMock.mockReset();
    fetchEstimatePdfLayoutConfigurationMock.mockReset();
    fetchEstimatePdfLayoutConfigurationMock.mockResolvedValue({
      lineCount: 1,
      sectionCountsByLevel: { 1: 1, 2: 0, 3: 0, 4: 0 },
      hasConditions: true,
      terms: {
        available: false,
        policy: "optional",
        title: null,
        version: null,
      },
    });
    routerRefreshMock.mockReset();
    vi.spyOn(window, "open").mockImplementation(() => null);
  });

  it("names the missing costs and links to the first affected draft line", () => {
    const summary = makeFinishLineSummary();
    summary.submissionReadiness!.status = "blocked";
    summary.submissionReadiness!.blockers = [
      { category: "estimate_quality", key: "missing_price", severity: "blocking", count: 2,
        label: "Prix manquant", description: "", item_ids: ["line-1", "line-2"] },
      { category: "pdf", key: "no_pdf_generated", severity: "blocking", count: 1,
        label: "PDF", description: "", item_ids: [] },
    ];
    renderActions({ finishLineSummary: summary });
    const checks = within(screen.getByRole("list", { name: "Contrôles avant envoi" }));
    expect(checks.getByRole("link", { name: /2 lignes sans prix de fourniture/ })).toHaveAttribute(
      "href", "/dashboard/estimates/version-1/edit?focusItemId=line-1");
    expect(checks.getByText("PDF du devis à générer")).toBeVisible();
    expect(checks.getByText("Prix à revalider")).toBeVisible();
    expect(screen.getByRole("button", { name: "Préparer l'envoi" })).toBeDisabled();
  });

  it("keeps a queued sending dispatch resumable after reload", async () => {
    const user = userEvent.setup();
    renderActions({
      currentVersion: {
        id: "version-1",
        status: "sending",
        versionNumber: 1,
      },
      finishLineSummary: null,
    });

    const panel = within(screen.getByRole("region", { name: "Documents et envoi" }));
    expect(panel.getByText("V1")).toBeInTheDocument();
    expect(panel.getByText("Envoi en cours")).toBeInTheDocument();
    expect(
      screen.getAllByText(/Un envoi est déjà engagé/i).length
    ).toBeGreaterThan(0);

    const resumeButton = within(
      getLatestByTestId("affaire-finish-line-email")
    ).getByRole("button", { name: /Reprendre l'envoi/i });
    expect(resumeButton).not.toBeDisabled();

    await user.click(resumeButton);

    expect(
      screen.getAllByRole("heading", { name: /Envoyer le devis par e-mail/i })
        .length
    ).toBeGreaterThan(0);
  });

  it("presents a preliminary version without a link to mark it accepted", async () => {
    const user = userEvent.setup();
    renderActions({
      currentVersion: { id: "version-1", status: "sent", versionNumber: 1, preliminary: true },
    });
    const panel = within(getLatestByTestId("affaire-finish-line-email"));
    expect(panel.queryByRole("link", { name: /Marquer accepté/ })).toBeNull();
    await user.click(panel.getByRole("button", { name: "Préparer l'envoi" }));
    expect(await screen.findByDisplayValue("Préchiffrage - Affaire test V1")).toBeVisible();
    expect(screen.getByDisplayValue(/notre préchiffrage indicatif/)).toBeVisible();
  });

  // TI-768: « Préparer l'envoi » proposes the affaire's interlocutor, whose address stays editable.
  it("proposes the interlocutor's e-mail as the recipient, still editable", async () => {
    const user = userEvent.setup();
    renderActions({
      currentVersion: { id: "version-1", status: "sent", versionNumber: 1 },
      recipientEmail: "lea.fictive@example.test",
    });

    await user.click(within(getLatestByTestId("affaire-finish-line-email")).getByRole("button", { name: "Préparer l'envoi" }));

    const recipient = await screen.findByLabelText(/Destinataire/);
    expect(recipient).toHaveValue("lea.fictive@example.test");
    await user.clear(recipient);
    await user.type(recipient, "autre.contact@example.test");
    expect(recipient).toHaveValue("autre.contact@example.test");
  });

  it("leaves the recipient empty when the affaire has no interlocutor's e-mail", async () => {
    const user = userEvent.setup();
    renderActions({
      currentVersion: { id: "version-1", status: "sent", versionNumber: 1 },
      recipientEmail: null,
    });

    await user.click(within(getLatestByTestId("affaire-finish-line-email")).getByRole("button", { name: "Préparer l'envoi" }));

    expect(await screen.findByLabelText(/Destinataire/)).toHaveValue("");
  });
});
