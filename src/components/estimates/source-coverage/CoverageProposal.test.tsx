import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { CoverageRequirement, CoverageWorkspace } from "@/lib/estimates/source-coverage-contracts";

import { CoverageDecisionPanel } from "./CoverageDecisionPanel";
import { CoverageRequirementForm } from "./CoverageRequirementForm";
import { SourceCoverageWorkspace } from "./SourceCoverageWorkspace";
import { useSourceCoverage } from "./useSourceCoverage";

vi.mock("./useSourceCoverage", () => ({ useSourceCoverage: vi.fn() }));

const id = (n: number) => `8e3a0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const requirement: CoverageRequirement = {
  id: id(1), revision: 2, technicalRevision: 0, prescription: "Calorifuge des réseaux ECS.", expectedService: "Calorifuge",
  scope: { mode: "whole_project", zoneId: null, networkId: null, dpgfLotId: null }, completeness: "partial", completenessReason: null,
  archived: false, treatment: "unresolved", validity: "unreviewed", reasons: [], lastDecision: null,
  citations: [], links: [], targets: [],
};
const lineFact = { kind: "line" as const, itemId: id(2), title: "Calorifuge ECS DN 50", unit: "m", quantity: 120, hours: 6, nature: null, productId: null, parentId: null };

afterEach(() => {
  cleanup();
});

it("opens the decision form with the proposed treatment selected, and prepares or decides nothing by itself", () => {
  const onPreview = vi.fn();
  const onDecide = vi.fn();
  render(<CoverageDecisionPanel requirement={requirement} proposedTreatment="priced" preview={null} disabled={false} dirty={false}
    unavailable={false} onPreview={onPreview} onDecide={onDecide} />);
  expect(screen.getByLabelText("Traitement")).toHaveValue("priced");
  expect(screen.getByText("Traitement présélectionné par le lien d’ouverture : vérifiez les faits et confirmez-le vous-même.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirmer le traitement" })).toBeDisabled();
  expect(onPreview).not.toHaveBeenCalled();
  expect(onDecide).not.toHaveBeenCalled();
});

it("keeps the recorded treatment without a proposal", () => {
  render(<CoverageDecisionPanel requirement={requirement} preview={null} disabled={false} dirty={false}
    unavailable={false} onPreview={vi.fn()} onDecide={vi.fn()} />);
  expect(screen.getByLabelText("Traitement")).toHaveValue("unresolved");
});

it("proposes the line in the target picker unlinked, and links it only with a justification and the member's click", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn();
  const onDirty = vi.fn();
  render(<CoverageRequirementForm versionId={id(9)} value={requirement} activeCopyId={id(3)} dimensions={[]} disabled={false}
    proposedTarget={{ id: lineFact.itemId, title: lineFact.title, fact: lineFact }}
    onSave={onSave} onDimension={vi.fn()} onDirty={onDirty} onConsult={vi.fn()} onChanged={vi.fn()} />);
  const proposal = screen.getByRole("region", { name: "Cible proposée" });
  expect(within(proposal).getByText("Cible proposée, non liée")).toBeVisible();
  expect(within(proposal).getByText("Calorifuge ECS DN 50")).toBeVisible();
  expect(screen.queryAllByTestId(/^coverage-link-/)).toEqual([]);
  expect(onDirty).toHaveBeenLastCalledWith(false);

  await user.click(within(proposal).getByRole("button", { name: "Lier cette cible" }));
  expect(screen.getByText("Ajoutez une justification avant de lier cette cible.")).toBeVisible();
  expect(screen.queryAllByTestId(/^coverage-link-/)).toEqual([]);

  await user.type(screen.getByLabelText("Justification du lien"), "Ligne de calorifuge du lot.");
  await user.click(within(proposal).getByRole("button", { name: "Lier cette cible" }));
  expect(screen.getAllByTestId(/^coverage-link-/)).toHaveLength(1);
  expect(screen.queryByRole("region", { name: "Cible proposée" })).not.toBeInTheDocument();
  expect(onDirty).toHaveBeenLastCalledWith(true);
  expect(onSave).not.toHaveBeenCalled();
});

describe("the requirements page", () => {
  const scope = { actorId: id(7), tenantId: id(8), versionId: id(9) };
  const excluded: CoverageRequirement = {
    ...requirement, treatment: "excluded", validity: "current",
    lastDecision: {
      treatment: "excluded", reason: "Hors marché.", otherLot: null, uncertainty: null, completeness: "partial",
      eventId: id(20), requirementRevision: 2, technicalRevision: 0, referenceRevision: 1, copyId: id(3), sha256: "a".repeat(64),
      actorId: id(7), occurredAt: "2026-12-01T10:00:00.000Z",
      facts: { prescription: requirement.prescription, expectedService: requirement.expectedService, scope: requirement.scope,
        completeness: "partial", completenessReason: null, dimensions: [], citations: [], links: [], targets: [] },
    },
  };
  const other: CoverageRequirement = { ...requirement, id: id(4), prescription: "Repérage des réseaux." };
  /** The page as the server read it, with `selected` opened. */
  function renderPage(selected: CoverageRequirement) {
    const workspace = {
      versionId: scope.versionId, projectId: id(10), referenceRevision: 1, activeCopyId: id(3), canWrite: true, readOnlyReason: null,
      counts: { total: 1, treatments: { unresolved: 0, priced: 0, included: 0, excluded: 0, other_lot: 0, provisional: 0, [selected.treatment]: 1 },
        validities: { unreviewed: 0, current: 0, needs_review: 0, [selected.validity]: 1 } },
      dimensions: [], requirements: [selected], nextAfterId: null, selectedRequirement: selected, history: [], nextBeforeEvent: null, receipt: null,
    } as CoverageWorkspace;
    vi.mocked(useSourceCoverage).mockReturnValue({
      workspace, busy: null, failure: null, workspaceUnavailable: false, storageError: null, pending: null, receipt: null, preview: null,
      viewer: null, humanVerified: false, setHumanVerified: vi.fn(), refresh: vi.fn(), more: vi.fn(), mutate: vi.fn(), abandon: vi.fn(),
      prepareDecision: vi.fn(), consult: vi.fn(), verify: vi.fn(), closeViewer: vi.fn(), invalidatePreview: vi.fn(), retryStorage: vi.fn(),
    } as unknown as ReturnType<typeof useSourceCoverage>);
    render(<SourceCoverageWorkspace scope={scope} initialWorkspace={workspace}
      proposal={{ requirementId: requirement.id, treatment: "priced", target: { id: lineFact.itemId, title: lineFact.title, fact: lineFact } }} />);
  }
  const notice = "Traitement présélectionné par le lien d’ouverture : vérifiez les faits et confirmez-le vous-même.";

  it("preselects the treatment and proposes the line on the opened requirement while it is « Non arbitré »", () => {
    renderPage(requirement);
    expect(screen.getByLabelText("Traitement")).toHaveValue("priced");
    expect(screen.getByText(notice)).toBeVisible();
    expect(screen.getByRole("region", { name: "Cible proposée" })).toBeVisible();
  });

  it.each([
    ["the opened requirement is already arbitrated", excluded, "excluded"],
    ["another requirement is opened", other, "unresolved"],
  ])("applies nothing when %s", (_case, selected, recorded) => {
    renderPage(selected);
    expect(screen.getByLabelText("Traitement")).toHaveValue(recorded);
    expect(screen.queryByText(notice)).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Cible proposée" })).not.toBeInTheDocument();
  });
});
