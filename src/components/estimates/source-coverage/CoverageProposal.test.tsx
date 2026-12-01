import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import type { CoverageRequirement } from "@/lib/estimates/source-coverage-contracts";

import { CoverageDecisionPanel } from "./CoverageDecisionPanel";
import { CoverageRequirementForm } from "./CoverageRequirementForm";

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
  expect(screen.getByText("Traitement présélectionné depuis l’assistant : vérifiez les faits et confirmez-le vous-même.")).toBeVisible();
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
  const proposal = screen.getByRole("region", { name: "Cible proposée par l’assistant" });
  expect(within(proposal).getByText("Cible proposée par l’assistant, non liée")).toBeVisible();
  expect(within(proposal).getByText("Calorifuge ECS DN 50")).toBeVisible();
  expect(screen.queryAllByTestId(/^coverage-link-/)).toEqual([]);
  expect(onDirty).toHaveBeenLastCalledWith(false);

  await user.click(within(proposal).getByRole("button", { name: "Lier cette cible" }));
  expect(screen.getByText("Ajoutez une justification avant de lier cette cible.")).toBeVisible();
  expect(screen.queryAllByTestId(/^coverage-link-/)).toEqual([]);

  await user.type(screen.getByLabelText("Justification du lien"), "Ligne de calorifuge du lot.");
  await user.click(within(proposal).getByRole("button", { name: "Lier cette cible" }));
  expect(screen.getAllByTestId(/^coverage-link-/)).toHaveLength(1);
  expect(screen.queryByRole("region", { name: "Cible proposée par l’assistant" })).not.toBeInTheDocument();
  expect(onDirty).toHaveBeenLastCalledWith(true);
  expect(onSave).not.toHaveBeenCalled();
});
