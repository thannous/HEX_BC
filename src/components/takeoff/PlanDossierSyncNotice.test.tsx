import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { PlanDossierSyncNotice } from "./PlanDossierSyncNotice";

const reconcile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/activity-client", () => ({ reconcileProjectPlanDossier: reconcile }));

it("shows the copy failure without claiming documents are missing and clears it after a retry", async () => {
  const onSynchronized = vi.fn();
  const reason = "La limite du nombre de plans est atteinte.";
  reconcile.mockRejectedValueOnce(new Error(reason)).mockResolvedValueOnce(true);
  render(<PlanDossierSyncNotice automatic projectId="fixture" onSynchronized={onSynchronized} />);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain(reason);
  expect(alert.textContent).not.toContain("pièces manquantes");
  fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
  await waitFor(() => expect(onSynchronized).toHaveBeenCalledWith(true));
  expect(screen.queryByRole("alert")).toBeNull();
});
