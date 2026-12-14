// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DisplaySendBlocker } from "@/lib/estimates/send-blocker-display";
import { fetchEstimateSendBlockers } from "@/lib/estimates/version-lifecycle-client";
import { useEstimateDeliveryBlockers, type InitialDeliveryBlockers } from "./useEstimateDeliveryBlockers";

vi.mock("@/lib/estimates/version-lifecycle-client", () => ({ fetchEstimateSendBlockers: vi.fn() }));

const fetchFlags = vi.mocked(fetchEstimateSendBlockers);
const flag = (id: string): DisplaySendBlocker => ({
  key: "missing_price", label: "Prix", description: "À corriger",
  target: { kind: "lines", lines: [{ id, title: id }], more: 0 },
});

const snapshot = (id: string, updatedAt = "1") => ({
  versionId: "version", updatedAt, blockers: id ? [flag(id)] : [],
});

function openPage(initial?: InitialDeliveryBlockers, strict = false) {
  return renderHook(({ first, token, draft = true }) => useEstimateDeliveryBlockers("version", token, draft, first), {
    initialProps: { first: initial, token: "1", draft: true } as {
      first?: InitialDeliveryBlockers; token: string; draft?: boolean;
    },
    reactStrictMode: strict,
  });
}

describe("blockers streamed with the authorized page", () => {
  beforeEach(() => { fetchFlags.mockReset(); });

  it("uses a Flight thenable in Strict Mode without a second HTTP call", async () => {
    const first = Object.create(Promise.prototype, {
      then: { value: (resolve: (data: ReturnType<typeof snapshot>) => void) => { resolve(snapshot("préparé")); } },
    }) as InitialDeliveryBlockers;
    const { result } = openPage(first, true);
    await waitFor(() => expect(result.current.sendBlockers).toEqual([flag("préparé")]));
    expect(fetchFlags).not.toHaveBeenCalled();
  });

  it("makes a single fallback request on a prefetched page and keeps it during a failed lock attempt", async () => {
    const pending = Promise.withResolvers<DisplaySendBlocker[]>();
    fetchFlags.mockReturnValueOnce(pending.promise);
    const { result } = openPage(Promise.resolve(null), true);
    await waitFor(() => expect(fetchFlags).toHaveBeenCalledTimes(1));
    act(() => result.current.dismissNotice());
    await act(async () => { pending.resolve([flag("initial")]); });
    expect(result.current.sendBlockers).toEqual([flag("initial")]);
    expect(fetchFlags).toHaveBeenCalledTimes(1);
  });

  it("rereads blockers on history navigation even if the original tree was hidden before resolving", async () => {
    const wait = Promise.withResolvers<Awaited<InitialDeliveryBlockers>>();
    const first = openPage(wait.promise);
    first.unmount();
    await act(async () => { wait.resolve(snapshot("ancien")); });
    fetchFlags.mockResolvedValueOnce([flag("actuel")]);
    const second = openPage(wait.promise);
    await waitFor(() => expect(second.result.current.sendBlockers).toEqual([flag("actuel")]));
    expect(fetchFlags).toHaveBeenCalledTimes(1);
  });

  it("accepts a new PDF, register or rule result even when the version timestamp did not change", async () => {
    const { result, rerender } = openPage(Promise.resolve(snapshot("sans-pdf")));
    await waitFor(() => expect(result.current.sendBlockers).toEqual([flag("sans-pdf")]));
    await act(async () => { rerender({ first: Promise.resolve(snapshot("")), token: "1" }); });
    expect(result.current.sendBlockers).toBeNull();
    rerender({ first: Promise.resolve(snapshot("registre")), token: "1" });
    await waitFor(() => expect(result.current.sendBlockers).toEqual([flag("registre")]));
    expect(result.current.notice).toBeNull();
    expect(fetchFlags).not.toHaveBeenCalled();
  });

  it.each(["1", "2"])("uses the PDF refresh alone and only confirms revision %s once it is clear", async token => {
    const { result, rerender } = openPage(Promise.resolve(snapshot("sans-pdf")));
    await waitFor(() => expect(result.current.sendBlockers).not.toBeNull());
    act(() => result.current.beforeRefresh("pdf"));
    const pending = Promise.withResolvers<Awaited<InitialDeliveryBlockers>>();
    rerender({ first: pending.promise, token });
    expect(result.current.notice).toBeNull();
    await act(async () => { pending.resolve(snapshot("", token)); });
    expect(result.current.notice).toContain("PDF généré");
    await act(async () => { rerender({ first: Promise.resolve(snapshot("", token)), token }); });
    expect(result.current.notice).toContain("PDF généré");
    act(() => result.current.dismissNotice());
    expect(result.current.notice).toBeNull();
    expect(fetchFlags).not.toHaveBeenCalled();
  });

  it("aborts the old check when the first refused V3 send freezes a new revision", async () => {
    const old = Promise.withResolvers<DisplaySendBlocker[]>();
    fetchFlags.mockReturnValueOnce(old.promise);
    const { result, rerender } = openPage();
    await waitFor(() => expect(fetchFlags).toHaveBeenCalledTimes(1));
    act(() => result.current.beforeRefresh("refused"));
    expect(fetchFlags.mock.calls[0][2]?.aborted).toBe(true);
    rerender({ first: Promise.resolve(snapshot("pdf requis", "2")), token: "2" });
    await waitFor(() => expect(result.current.sendBlockers).toEqual([flag("pdf requis")]));
    await act(async () => { old.resolve([]); });
    expect(result.current.sendBlockers).toEqual([flag("pdf requis")]);
    expect(result.current.refused).toBe(true);
    rerender({ first: Promise.resolve(snapshot("", "2")), token: "2" });
    await waitFor(() => expect(result.current.refused).toBe(false));
    expect(result.current.notice).toBeNull();
    expect(fetchFlags).toHaveBeenCalledTimes(1);
  });

  it("ignores an old stream and checks rejected and mismatched results over HTTP", async () => {
    const old = Promise.withResolvers<Awaited<InitialDeliveryBlockers>>();
    fetchFlags.mockResolvedValueOnce([flag("nouveau")]).mockResolvedValueOnce([flag("récent")]);
    const { result, rerender } = openPage(old.promise);
    rerender({ first: Promise.resolve(snapshot("autre")), token: "2" });
    await waitFor(() => expect(result.current.sendBlockers).toEqual([flag("nouveau")]));
    await act(async () => { old.resolve(snapshot("ancien")); });
    expect(result.current.sendBlockers).toEqual([flag("nouveau")]);
    rerender({ first: Promise.reject(new Error("flux interrompu")), token: "3" });
    await waitFor(() => expect(result.current.sendBlockers).toEqual([flag("récent")]));
    expect(fetchFlags).toHaveBeenCalledTimes(2);
  });

  it("hides stale links after an offline refresh and never fetches a closed draft", async () => {
    const { result, rerender } = openPage(Promise.resolve(snapshot("avant")));
    await waitFor(() => expect(result.current.sendBlockers).not.toBeNull());
    act(() => result.current.beforeRefresh("pdf"));
    fetchFlags.mockRejectedValueOnce(new Error("hors ligne"));
    await act(async () => { rerender({ first: Promise.resolve(null), token: "2" }); });
    expect(result.current.sendBlockers).toBeNull();
    expect(result.current.notice).toBeNull();
    rerender({ first: undefined, token: "3", draft: false });
    expect(fetchFlags).toHaveBeenCalledTimes(1);
  });
});
