// @vitest-environment jsdom

import { act,cleanup,renderHook,waitFor } from "@testing-library/react";
import { afterEach,describe,expect,it,vi } from "vitest";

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

  describe("with a gesture the server has not answered", () => {
    const command = (undo = vi.fn().mockResolvedValue(undefined)) => ({ undo, redo: vi.fn().mockResolvedValue(undefined) });
    function setUp() {
      const reportError = vi.fn();
      const { result } = renderHook(() => useEstimateEditorHistoryController({ scopeKey: "version-1", reportError }));
      const older = command();
      const answer = createDeferred();
      act(() => {
        result.current.actions.push(older);
        void result.current.actions.trackGesture(() => answer.promise);
      });
      return { result, reportError, older, answer };
    }

    it("shows the undo as running, ignores a second request, then undoes that gesture only", async () => {
      const { result, older, answer } = setUp();
      let undo!: Promise<unknown>;
      act(() => { undo = Promise.all([result.current.actions.undo(), result.current.actions.undo()]); });
      expect(result.current.state).toMatchObject({ isExecuting: true, feedback: { kind: "pending", message: "Annulation…" } });

      const last = command();
      await act(async () => { result.current.actions.push(last); answer.resolve(); await undo; });
      expect(last.undo).toHaveBeenCalledOnce();
      expect(older.undo).not.toHaveBeenCalled();
      expect(result.current.state).toMatchObject({ isExecuting: false, canUndo: true, canRedo: true, feedback: null });
    });

    it("undoes a value written in the same instant, whose gesture has given its command already", async () => {
      const { result } = renderHook(() => useEstimateEditorHistoryController({ scopeKey: "version-1", reportError: vi.fn() }));
      const [older, typed] = [command(), command()];
      act(() => result.current.actions.push(older));
      await act(async () => {
        void result.current.actions.trackGesture(async () => { result.current.actions.push(typed); });
        await result.current.actions.undo();
      });
      expect(typed.undo).toHaveBeenCalledOnce();
      expect(older.undo).not.toHaveBeenCalled();
    });

    it("undoes nothing when the gesture empties the history, as a conversion does", async () => {
      const { result, older, answer } = setUp();
      let undo!: Promise<void>;
      act(() => { undo = result.current.actions.undo(); });
      await act(async () => { result.current.actions.clear(); answer.resolve(); await undo; });
      expect(older.undo).not.toHaveBeenCalled();
      expect(result.current.state).toMatchObject({ isExecuting: false, canUndo: false });
    });

    it("gives the page back when no answer comes, and undoes the gesture once it is answered", async () => {
      vi.useFakeTimers();
      try {
        const { result, reportError, older, answer } = setUp();
        act(() => { void result.current.actions.undo(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(result.current.state.isExecuting).toBe(false);
        expect(reportError).toHaveBeenCalledExactlyOnceWith("La dernière modification n'est pas encore enregistrée. Réessayez dans un instant.");

        const last = command();
        await act(async () => { result.current.actions.push(last); answer.resolve(); });
        await act(async () => { await result.current.actions.undo(); });
        expect(last.undo).toHaveBeenCalledOnce();
        expect(older.undo).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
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
