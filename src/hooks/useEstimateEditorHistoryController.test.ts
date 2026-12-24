// @vitest-environment jsdom

import { act,cleanup,renderHook,waitFor } from "@testing-library/react";
import { afterEach,describe,expect,it,vi } from "vitest";

import { EstimateDeletionRecoveryError } from "@/hooks/estimate-editor-deletion-history";
import { useEstimateEditorHistoryController } from "@/hooks/useEstimateEditorHistoryController";

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

afterEach(() => {
  cleanup();
});

describe("useEstimateEditorHistoryController", () => {
  it("ignores duplicate history actions while one is executing", async () => {
    const deferred = createDeferred();
    const undo = vi.fn(() => deferred.promise);
    const { result } = renderHook(() =>
      useEstimateEditorHistoryController({
        scopeKey: "version-1",
        reportError: vi.fn(),
      })
    );

    act(() => {
      result.current.actions.push({
        undo,
        redo: vi.fn().mockResolvedValue(undefined),
      });
    });

    let firstUndo!: Promise<void>;
    act(() => {
      firstUndo = result.current.actions.undo();
    });
    await waitFor(() => {
      expect(result.current.state.isExecuting).toBe(true);
    });

    await act(async () => {
      await result.current.actions.undo();
    });
    expect(undo).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve();
      await firstUndo;
    });
    expect(result.current.state.isExecuting).toBe(false);
  });

  it("invalidates the running command context when the version scope changes", async () => {
    const deferred = createDeferred();
    const lateWrite = vi.fn();
    const reportError = vi.fn();
    const { result, rerender } = renderHook(
      ({ scopeKey }: { scopeKey: string }) =>
        useEstimateEditorHistoryController({ scopeKey, reportError }),
      { initialProps: { scopeKey: "version-1" } }
    );

    act(() => {
      result.current.actions.push({
        undo: async (context) => {
          await deferred.promise;
          if (context?.isCurrentScope()) lateWrite();
        },
        redo: vi.fn().mockResolvedValue(undefined),
      });
    });

    let undoPromise!: Promise<void>;
    act(() => {
      undoPromise = result.current.actions.undo();
    });
    await waitFor(() => {
      expect(result.current.state.isExecuting).toBe(true);
    });

    rerender({ scopeKey: "version-2" });
    rerender({ scopeKey: "version-1" });
    await act(async () => {
      deferred.resolve();
      await undoPromise;
    });

    expect(lateWrite).not.toHaveBeenCalled();
    expect(reportError).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(result.current.state.canUndo).toBe(false);
      expect(result.current.state.canRedo).toBe(false);
    });
  });

  it("clears commands when the edited version changes", async () => {
    const { result, rerender } = renderHook(
      ({ scopeKey }: { scopeKey: string }) =>
        useEstimateEditorHistoryController({
          scopeKey,
          reportError: vi.fn(),
        }),
      { initialProps: { scopeKey: "version-1" } }
    );

    act(() => {
      result.current.actions.push({
        undo: vi.fn().mockResolvedValue(undefined),
        redo: vi.fn().mockResolvedValue(undefined),
      });
    });
    expect(result.current.state.canUndo).toBe(true);

    rerender({ scopeKey: "version-2" });

    await waitFor(() => {
      expect(result.current.state.canUndo).toBe(false);
      expect(result.current.state.canRedo).toBe(false);
    });
  });

  it("keeps the recovery of a deletion on top when another write is answered meanwhile", async () => {
    const { result } = renderHook(() => useEstimateEditorHistoryController({ scopeKey: "version-1", reportError: vi.fn() }));
    const lateUndo = vi.fn().mockResolvedValue(undefined);
    const restore = vi.fn()
      .mockImplementationOnce(async () => {
        result.current.actions.push({ undo: lateUndo, redo: vi.fn() });
        throw new EstimateDeletionRecoveryError("Ligne restaurée, position à vérifier.", null, true);
      })
      .mockResolvedValue(undefined);
    act(() => result.current.actions.push({ label: "delete-item", undo: restore, redo: vi.fn() }));

    await act(async () => { await result.current.actions.undo(); });
    expect(result.current.state.recovery).not.toBeNull();
    await act(async () => { await result.current.actions.undo(); });
    expect(restore).toHaveBeenCalledTimes(2);
    expect(lateUndo).not.toHaveBeenCalled();
  });

  it("ignores a late command from the previous version scope", () => {
    const { result, rerender } = renderHook(
      ({ scopeKey }: { scopeKey: string }) =>
        useEstimateEditorHistoryController({
          scopeKey,
          reportError: vi.fn(),
        }),
      { initialProps: { scopeKey: "version-1" } }
    );
    const stalePush = result.current.actions.push;

    rerender({ scopeKey: "version-2" });
    act(() => {
      stalePush({
        undo: vi.fn().mockResolvedValue(undefined),
        redo: vi.fn().mockResolvedValue(undefined),
      });
    });

    expect(result.current.state.canUndo).toBe(false);
    expect(result.current.state.canRedo).toBe(false);
  });
});
