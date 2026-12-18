import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { EstimateEditorAlertsProps } from "@/hooks/estimate-editor-view-props";
import { EstimateEditorAlerts } from "./EstimateEditorAlerts";

it("redemande le verrou sans forcer la reprise et permet de réessayer après un refus", () => {
  const retry = vi.fn();
  const force = vi.fn();
  const base = { draftLockError: "Lecture seule", onRecoverDraftLock: retry, onForceUnlockDraftLock: force,
    isDraftLockedByOther: false, isAdmin: false } as Partial<EstimateEditorAlertsProps>;
  const alert = (extra: Partial<EstimateEditorAlertsProps> = {}) =>
    <EstimateEditorAlerts {...({ ...base, ...extra } as EstimateEditorAlertsProps)} />;
  const { rerender } = render(alert());
  fireEvent.click(screen.getByRole("button", { name: "Reprendre l’édition" }));
  expect(retry).toHaveBeenCalledOnce();
  rerender(alert({ isDraftLockedByOther: true, lockHolderLabel: "Autre session", draftLockError: null }));
  fireEvent.click(screen.getByRole("button", { name: "Vérifier la disponibilité" }));
  expect(retry).toHaveBeenCalledTimes(2);
  expect(force).not.toHaveBeenCalled();
  rerender(alert({ isRecoveringDraftLock: true }));
  expect(screen.getByRole("button", { name: "Reprendre l’édition" })).toBeDisabled();
  rerender(alert({ isViewerReadOnly: true }));
  expect(screen.queryByRole("button")).toBeNull();
  rerender(alert({ isStatusReadOnly: true }));
  expect(screen.queryByRole("button")).toBeNull();
  rerender(alert({ draftLockError: null }));
  expect(screen.queryByRole("button")).toBeNull();
});
