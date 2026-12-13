import { act, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { ProjectPlanComparison } from "./ProjectPlanComparison";

vi.mock("@/app/dashboard/affaires/[projectId]/plans/_actions/comparison", () => ({
  savePlanComparisonAction: vi.fn(),
}));
vi.mock("./PlanRevisionComparison", () => ({ PlanPdfComparison: () => null, PlanPdfSingle: () => null }));

it.each([true, false])("accepts a reference confirmation only after hydration and with edit rights (%s)", async canEdit => {
  const view = <ProjectPlanComparison projectId="p" canEdit={canEdit}
    selection={{ estimateId: "e", referenceId: "a", revisedId: "b" }}
    data={{
      before: [], after: [], sourceKey: "source", currency: "EUR", lineItems: [], revision: 0,
      labels: { estimate: "Offre", reference: "Référence", revised: "Révision" },
      draft: { partial: true, referenceConfirmed: false, pairings: [], rows: [] },
    }} />;
  const host = document.createElement("div");
  host.innerHTML = renderToString(view);
  document.body.append(host);
  const scope = within(host);
  const box = () => scope.getByRole("checkbox", { name: "Ces indices ont servi au devis accepté" });
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    box().click();
    expect(box()).not.toBeChecked();
    expect(box()).toBeDisabled();
    const recover = vi.fn();
    await act(async () => { root = hydrateRoot(host, view, { onRecoverableError: recover }); });
    expect(recover).not.toHaveBeenCalled();
    act(() => box().click());
    if (canEdit) {
      expect(box()).toBeChecked();
      expect(scope.queryByText(/Cochez la case/)).not.toBeInTheDocument();
      expect(scope.getByRole("button", { name: "Enregistrer la comparaison" })).toBeEnabled();
    } else {
      expect(box()).toBeDisabled();
      expect(box()).not.toBeChecked();
    }
  } finally {
    act(() => root?.unmount());
    host.remove();
  }
});
