import { renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { useWorkspacePanelState } from "./useWorkspacePanels";

afterEach(() => window.history.replaceState(null, "", "/"));

it("opens a folded panel for the link that ends with its id, and no other", () => {
  window.history.replaceState(null, "", "/#poste-detail-reperes");
  expect(renderHook(() => useWorkspacePanelState(false, "poste-detail-reperes")).result.current.open).toBe(true);
  expect(renderHook(() => useWorkspacePanelState(false, "poste-detail-mesures-main")).result.current.open).toBe(false);
  expect(renderHook(() => useWorkspacePanelState(false)).result.current.open).toBe(false);
});
