// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useEstimateEditorSettingsDrawer } from "@/hooks/useEstimateEditorSettingsDrawer";

function mountSection(id: string) {
  const scrollable = document.createElement("div");
  scrollable.style.overflowY = "auto";
  const scrollTo = vi.fn();
  scrollable.scrollTo = scrollTo as unknown as typeof scrollable.scrollTo;
  const section = document.createElement("section");
  section.id = id;
  scrollable.append(section);
  document.body.append(scrollable);
  return scrollTo;
}

describe("useEstimateEditorSettingsDrawer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it.each([
    ["margin", "estimate-margin-mode-label"],
    ["discount", "estimate-discount-section"],
  ] as const)("vise le champ historique %s quand il existe, puis la rubrique de repli", async (section, wrapperId) => {
    const field = mountSection(`estimate-${section}`);
    const wrapper = mountSection(wrapperId);
    const { result } = renderHook(() => useEstimateEditorSettingsDrawer({
      autoOpenSettingsSection: null, isLoading: false, settings: null,
    }));
    act(() => result.current.open(section));
    await act(() => vi.runAllTimersAsync());
    expect(field).toHaveBeenCalled();
    expect(wrapper).not.toHaveBeenCalled();
    act(() => result.current.close());
    document.getElementById(`estimate-${section}`)!.remove();
    act(() => result.current.open(section));
    await act(() => vi.runAllTimersAsync());
    expect(wrapper).toHaveBeenCalled();
  });

  it.each([
    [false, "tax", "estimate-tax"],
    [true, "tax", "estimate-v3-tax-rate"],
    [true, "margin", "estimate-v3-sale-coefficient-fo"],
  ] as const)("scrolls to the mounted control (v3=%s, section=%s)", async (engine3, section, fieldId) => {
    const { result } = renderHook(() =>
      useEstimateEditorSettingsDrawer({ autoOpenSettingsSection: null, isLoading: false, settings: null, engine3 })
    );

    act(() => result.current.open(section));
    expect(result.current.isOpen).toBe(true);
    // The drawer chunk is still loading after the first retries would have run.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    let scrollTo = vi.fn();
    await act(async () => {
      scrollTo = mountSection(fieldId);
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" }));
  });
});
