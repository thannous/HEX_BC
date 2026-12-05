import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useTargetedPanels } from "@/components/takeoff/review/TargetedReviewFrame";

const root = { current: null };

describe("useTargetedPanels", () => {
  it("opens the lines and the decision, and leaves the settings to whom asks for them", () => {
    const { result } = renderHook(() => useTargetedPanels(root, null));
    expect(result.current.open).toMatchObject({ posts: true, poste: true, settings: false, coverage: false });
    act(() => result.current.set("coverage", true));
    expect(result.current.open.coverage).toBe(true);
  });

  // A link to a surface (from the item, from the surfaces' report) comes for its deductions, which live in the settings:
  // without this, the member lands on a plan whose deduction tools are folded away.
  it("opens the settings when the address names a surface, and again when it names another", () => {
    const { result, rerender } = renderHook(({ surface }) => useTargetedPanels(root, surface), { initialProps: { surface: "surface-a" as string | null } });
    expect(result.current.open.settings).toBe(true);
    act(() => result.current.set("settings", false));
    rerender({ surface: "surface-a" });
    expect(result.current.open.settings).toBe(false);
    rerender({ surface: "surface-b" });
    expect(result.current.open.settings).toBe(true);
    act(() => result.current.set("settings", false));
    rerender({ surface: null });
    expect(result.current.open.settings).toBe(false);
  });
});
