// @vitest-environment jsdom

import { act,cleanup,renderHook,waitFor } from "@testing-library/react";
import { useCallback,useLayoutEffect,useRef } from "react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

const clientMocks = vi.hoisted(() => ({
  fetchEstimateSendGating: vi.fn(),
  updateEstimateStatus: vi.fn(),
}));

vi.mock("@/lib/estimates/version-lifecycle-client", () => ({
  fetchEstimateSendGating: clientMocks.fetchEstimateSendGating,
  updateEstimateStatus: clientMocks.updateEstimateStatus,
}));

import {
useEstimateEditorStatusController,
type EstimateEditorStatusControllerInput,
} from "@/hooks/useEstimateEditorStatusController";
import type { EstimateSendGatingResponse } from "@/lib/estimates/version-lifecycle-client";
import { EstimateApiError } from "@/lib/estimates/client-errors";
import type { EstimateStatus } from "@/lib/estimates/status";
import { EstimateEditorDocument } from "@/lib/estimates/editor-document-state";
import type { EstimateVersionRow } from "@/lib/estimates/editor-items";

type HarnessProps = Pick<
  EstimateEditorStatusControllerInput,
  | "routeVersionId"
  | "isAdmin"
  | "isViewerReadOnly"
  | "isConflictLocked"
  | "isDraftLockPending"
  | "isDraftLockedByOther"
  | "isDraftLockAcquiring"
  | "isForcingDraftUnlock"
  | "hasPendingSettingsChanges"
> & {
  version: EstimateVersionRow | null;
  preloadGating: boolean;
  gatingReloadToken: number;
  document?: EstimateEditorDocument;
};

function createVersion(
  status: EstimateStatus = "draft",
  id = "version-1",
  updatedAt = "token-initial"
) {
  return {
    id,
    status,
    updated_at: updatedAt,
  } as EstimateVersionRow;
}

function createGating(canSend = true): EstimateSendGatingResponse {
  return {
    canSend,
    blockingFlags: canSend
      ? []
      : [
          {
            key: "missing_price",
            severity: "blocking",
            count: 1,
            itemIds: ["line-1"],
            label: "Prix manquant",
            description: "Une ligne doit etre completee.",
          },
        ],
    warningFlags: [],
    stalePriceDays: 30,
    checkedAt: "2026-07-15T10:00:00.000Z",
  };
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, reject, resolve };
}

function defaultProps(
  overrides: Partial<HarnessProps> = {}
): HarnessProps {
  return {
    routeVersionId: "version-1",
    version: createVersion(),
    preloadGating: false,
    gatingReloadToken: 0,
    isAdmin: false,
    isViewerReadOnly: false,
    isConflictLocked: false,
    isDraftLockPending: false,
    isDraftLockedByOther: false,
    isDraftLockAcquiring: false,
    isForcingDraftUnlock: false,
    ...overrides,
  };
}

function createDependencies() {
  return {
    applyUpdatedVersion: vi.fn(),
    openSettings: vi.fn(),
    flushBufferedItemUpdates: vi.fn().mockResolvedValue("noop"),
    handleVersionConflict: vi.fn().mockReturnValue(false),
    hasPendingUpdatesNow: vi.fn().mockReturnValue(false),
    isFlushInProgress: vi.fn().mockReturnValue(false),
    refreshTimeline: vi.fn().mockResolvedValue(undefined),
    releaseDraftLock: vi.fn().mockResolvedValue(true),
    resolveErrorMessage: vi.fn((message: string) => `public:${message}`),
  };
}

type HarnessDependencies = ReturnType<typeof createDependencies>;

function useStatusControllerHarness(
  props: HarnessProps,
  dependencies: HarnessDependencies
) {
  const versionRef = useRef(props.version);
  useLayoutEffect(() => {
    versionRef.current = props.version;
  }, [props.version]);
  const getVersionSnapshot = useCallback(() => versionRef.current, []);

  return useEstimateEditorStatusController({
    routeVersionId: props.routeVersionId,
    document: props.document,
    activeVersion: props.preloadGating ? props.version : null,
    gatingReloadToken: props.gatingReloadToken,
    getVersionSnapshot,
    applyUpdatedVersion: dependencies.applyUpdatedVersion,
    isAdmin: props.isAdmin,
    hasPendingSettingsChanges: props.hasPendingSettingsChanges,
    openSettings: dependencies.openSettings,
    isViewerReadOnly: props.isViewerReadOnly,
    isConflictLocked: props.isConflictLocked,
    conflictMessage: "Conflit courant.",
    isDraftLockPending: props.isDraftLockPending,
    draftLockPendingMessage: "Verrou en attente.",
    isDraftLockedByOther: props.isDraftLockedByOther,
    draftLockedByOtherMessage: "Verrouille par Alice.",
    isDraftLockAcquiring: props.isDraftLockAcquiring,
    draftLockAcquiringMessage: "Acquisition en cours.",
    isForcingDraftUnlock: props.isForcingDraftUnlock,
    forceUnlockMessage: "Deverrouillage force en cours.",
    viewerReadOnlyMessage: "Consultation seulement.",
    isFlushInProgress: dependencies.isFlushInProgress,
    flushBufferedItemUpdates: dependencies.flushBufferedItemUpdates,
    hasPendingUpdatesNow: dependencies.hasPendingUpdatesNow,
    releaseDraftLock: dependencies.releaseDraftLock,
    handleVersionConflict: dependencies.handleVersionConflict,
    resolveErrorMessage: dependencies.resolveErrorMessage,
    refreshTimeline: dependencies.refreshTimeline,
  });
}

function renderController(
  initialProps = defaultProps(),
  dependencies = createDependencies(),
  onRender?: (
    controller: ReturnType<typeof useEstimateEditorStatusController>
  ) => void
) {
  const rendered = renderHook(
    (props: HarnessProps) => {
      const controller = useStatusControllerHarness(props, dependencies);
      onRender?.(controller);
      return controller;
    },
    { initialProps }
  );
  return { ...rendered, dependencies };
}

beforeEach(() => {
  vi.resetAllMocks();
  clientMocks.fetchEstimateSendGating.mockResolvedValue(createGating());
  clientMocks.updateEstimateStatus.mockImplementation(
    async (versionId: string, status: EstimateStatus) =>
      createVersion(status, versionId, `token-${status}`)
  );
});

afterEach(() => {
  cleanup();
});

describe("useEstimateEditorStatusController send workflow", () => {

  it.each(["actor", "tenant", "A to B to A"])("does not send from a confirmation belonging to an earlier document %s", async (change) => {
    const firstScope = { actorId: "actor-a", tenantId: "tenant-a", versionId: "version-1" };
    const document = new EstimateEditorDocument(firstScope);
    const gating = createDeferred<EstimateSendGatingResponse>();
    clientMocks.fetchEstimateSendGating.mockResolvedValueOnce(createGating()).mockReturnValueOnce(gating.promise);
    const harness = renderController(defaultProps({ document }));
    await act(async () => { await harness.result.current.actions.requestSend(); });
    let confirmation!: Promise<void>;
    act(() => { confirmation = harness.result.current.actions.confirmSend(); });
    await waitFor(() => expect(clientMocks.fetchEstimateSendGating).toHaveBeenCalledTimes(2));
    act(() => { document.changeScope({ ...firstScope, ...(change === "tenant" ? { tenantId: "tenant-b" } : { actorId: "actor-b" }) }); });
    harness.rerender(defaultProps({ document }));
    if (change === "A to B to A") {
      act(() => { document.changeScope(firstScope); });
      harness.rerender(defaultProps({ document }));
    }
    await act(async () => { gating.resolve(createGating()); await confirmation; });
    expect(clientMocks.updateEstimateStatus).not.toHaveBeenCalled();
    expect(harness.dependencies.applyUpdatedVersion).not.toHaveBeenCalled();
    expect(harness.result.current.state.isSendGatingDialogOpen).toBe(false);
    expect(harness.result.current.state.isUpdatingStatus).toBe(false);
  });

  it("does not publish an old actor's committed status receipt into the next document", async () => {
    const scope = { actorId: "actor-a", tenantId: "tenant-a", versionId: "version-1" };
    const document = new EstimateEditorDocument(scope);
    const written = createDeferred<EstimateVersionRow>();
    clientMocks.updateEstimateStatus.mockReturnValueOnce(written.promise);
    const harness = renderController(defaultProps({ document }));
    await act(async () => { await harness.result.current.actions.requestSend(); });
    let confirmation!: Promise<void>;
    act(() => { confirmation = harness.result.current.actions.confirmSend(); });
    await waitFor(() => expect(clientMocks.updateEstimateStatus).toHaveBeenCalledOnce());
    act(() => { document.changeScope({ ...scope, actorId: "actor-b" }); });
    harness.rerender(defaultProps({ document }));
    await act(async () => { written.resolve(createVersion("sent")); await confirmation; });
    expect(harness.dependencies.applyUpdatedVersion).not.toHaveBeenCalled();
    expect(harness.dependencies.releaseDraftLock).not.toHaveBeenCalled();
    expect(harness.result.current.state.isUpdatingStatus).toBe(false);
    expect(harness.result.current.state.error).toBeNull();
  });

  it("rechecks local settings when they change while the final send verification is pending", async () => {
    const gating = createDeferred<EstimateSendGatingResponse>();
    clientMocks.fetchEstimateSendGating.mockResolvedValueOnce(createGating()).mockReturnValueOnce(gating.promise);
    const harness = renderController();
    await act(async () => { await harness.result.current.actions.requestSend(); });
    let confirmation!: Promise<void>;
    act(() => { confirmation = harness.result.current.actions.confirmSend(); });
    await waitFor(() => expect(clientMocks.fetchEstimateSendGating).toHaveBeenCalledTimes(2));
    harness.rerender(defaultProps({ hasPendingSettingsChanges: true }));
    await act(async () => { gating.resolve(createGating()); await confirmation; });
    expect(clientMocks.updateEstimateStatus).not.toHaveBeenCalled();
    expect(harness.dependencies.openSettings).toHaveBeenCalledOnce();
    expect(harness.result.current.state.error).toContain("modifications non enregistrées");
    expect(harness.result.current.state.isSendGatingDialogOpen).toBe(false);
    expect(harness.result.current.state.isUpdatingStatus).toBe(false);
    harness.rerender(defaultProps({ hasPendingSettingsChanges: false }));
    await act(async () => { await harness.result.current.actions.requestSend(); });
    await act(async () => { await harness.result.current.actions.confirmSend(); });
    expect(clientMocks.updateEstimateStatus).toHaveBeenCalledOnce();
  });

  it("consumes a committed status receipt when settings become dirty after the write started", async () => {
    const written = createDeferred<EstimateVersionRow>();
    clientMocks.updateEstimateStatus.mockReturnValueOnce(written.promise);
    const harness = renderController();
    await act(async () => { await harness.result.current.actions.requestSend(); });
    let confirmation!: Promise<void>;
    act(() => { confirmation = harness.result.current.actions.confirmSend(); });
    await waitFor(() => expect(clientMocks.updateEstimateStatus).toHaveBeenCalledOnce());
    harness.rerender(defaultProps({ hasPendingSettingsChanges: true }));
    const receipt = createVersion("sent", "version-1", "committed-status-token");
    await act(async () => { written.resolve(receipt); await confirmation; });
    expect(harness.dependencies.applyUpdatedVersion).toHaveBeenCalledExactlyOnceWith(receipt);
    expect(harness.dependencies.releaseDraftLock).toHaveBeenCalledOnce();
    expect(harness.dependencies.openSettings).not.toHaveBeenCalled();
    expect(harness.result.current.state.error).toBeNull();
    expect(harness.result.current.state.isSendGatingDialogOpen).toBe(false);
    expect(harness.result.current.state.isUpdatingStatus).toBe(false);
  });

  it("stays busy until the issued version is shown, then releases the draft lock and refreshes the timeline", async () => {
    const shown = createDeferred<void>();
    const dependencies = createDependencies();
    dependencies.applyUpdatedVersion.mockReturnValueOnce(shown.promise);
    const harness = renderController(defaultProps(), dependencies);
    await act(async () => { await harness.result.current.actions.requestSend(); });
    let confirmation!: Promise<void>;
    act(() => { confirmation = harness.result.current.actions.confirmSend(); });
    await waitFor(() => expect(dependencies.applyUpdatedVersion).toHaveBeenCalledOnce());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(dependencies.releaseDraftLock).not.toHaveBeenCalled();
    expect(dependencies.refreshTimeline).not.toHaveBeenCalled();
    expect(harness.result.current.state.isUpdatingStatus).toBe(true);
    await act(async () => { shown.resolve(); await confirmation; });
    expect(dependencies.releaseDraftLock).toHaveBeenCalledOnce();
    expect(dependencies.refreshTimeline).toHaveBeenCalledOnce();
    expect(harness.result.current.state.isUpdatingStatus).toBe(false);
  });

  it("rechecks restored settings after an in-flight line flush", async () => {
    const flush = createDeferred<"saved">();
    const dependencies = createDependencies();
    dependencies.flushBufferedItemUpdates.mockReturnValueOnce(flush.promise);
    const harness = renderController(defaultProps(), dependencies);
    let request!: Promise<void>;
    act(() => { request = harness.result.current.actions.requestSend(); });
    harness.rerender(defaultProps({ hasPendingSettingsChanges: true }));
    await act(async () => { flush.resolve("saved"); await request; });
    expect(clientMocks.fetchEstimateSendGating).not.toHaveBeenCalled();
    expect(clientMocks.updateEstimateStatus).not.toHaveBeenCalled();
    expect(harness.dependencies.openSettings).toHaveBeenCalledOnce();
    expect(harness.result.current.state.error).toContain("modifications non enregistrées");
  });

  it("reflushes and revalidates gating with the latest token before sending", async () => {
    const harness = renderController(
      defaultProps({ isAdmin: true })
    );

    await act(async () => {
      await harness.result.current.actions.requestSend();
    });
    harness.rerender(
      defaultProps({
        isAdmin: true,
        version: createVersion("draft", "version-1", "token-after-edit"),
      })
    );

    await act(async () => {
      await harness.result.current.actions.confirmSend();
    });

    expect(harness.dependencies.flushBufferedItemUpdates).toHaveBeenCalledTimes(
      2
    );
    expect(clientMocks.fetchEstimateSendGating).toHaveBeenCalledTimes(2);
    expect(clientMocks.updateEstimateStatus).toHaveBeenCalledWith(
      "version-1",
      "sent",
      "token-after-edit",
      { force: false }
    );
    expect(harness.dependencies.applyUpdatedVersion).toHaveBeenCalledWith(
      createVersion("sent", "version-1", "token-sent")
    );
    expect(harness.dependencies.releaseDraftLock).toHaveBeenCalledWith({
      keepalive: true,
    });
    expect(harness.dependencies.refreshTimeline).toHaveBeenCalledTimes(1);
    expect(harness.result.current.state.sendGating).toBeNull();
    expect(harness.result.current.state.isSendGatingDialogOpen).toBe(false);
  });

  it("keeps the dialog open when revalidation becomes blocking", async () => {
    clientMocks.fetchEstimateSendGating
      .mockResolvedValueOnce(createGating())
      .mockResolvedValueOnce(createGating(false));
    const harness = renderController();

    await act(async () => {
      await harness.result.current.actions.requestSend();
      await harness.result.current.actions.confirmSend();
    });

    expect(clientMocks.updateEstimateStatus).not.toHaveBeenCalled();
    expect(harness.result.current.state.sendGating).toEqual(
      createGating(false)
    );
    expect(harness.result.current.state.isSendGatingDialogOpen).toBe(true);
    expect(harness.result.current.state.error).toBe(
      "Les préconditions d'envoi ne sont plus remplies."
    );
    expect(harness.result.current.meta.isSendBlocked).toBe(true);
  });

  it("allows an admin to force a send after a fresh blocking check", async () => {
    clientMocks.fetchEstimateSendGating.mockResolvedValue(createGating(false));
    const harness = renderController(defaultProps({ isAdmin: true }));

    await act(async () => {
      await harness.result.current.actions.requestSend();
      await harness.result.current.actions.confirmSend(true);
    });

    expect(clientMocks.fetchEstimateSendGating).toHaveBeenCalledTimes(2);
    expect(clientMocks.updateEstimateStatus).toHaveBeenCalledWith(
      "version-1",
      "sent",
      "token-initial",
      { force: true }
    );
  });

  it("tells an admin too that the send is blocked", async () => {
    clientMocks.fetchEstimateSendGating.mockResolvedValue(createGating(false));
    const harness = renderController(defaultProps({ isAdmin: true }));

    await act(async () => {
      await harness.result.current.actions.requestSend();
    });

    expect(harness.result.current.meta.isSendBlocked).toBe(true);
  });

  it("never lets gating opened for V1 send V2", async () => {
    const harness = renderController();
    await act(async () => {
      await harness.result.current.actions.requestSend();
    });

    harness.rerender(
      defaultProps({
        routeVersionId: "version-2",
        version: createVersion("draft", "version-2", "token-v2"),
      })
    );
    await act(async () => {
      await harness.result.current.actions.confirmSend();
    });

    expect(clientMocks.updateEstimateStatus).not.toHaveBeenCalled();
    expect(harness.result.current.state.sendGating).toBeNull();
    expect(harness.result.current.state.isSendGatingDialogOpen).toBe(false);
    expect(harness.result.current.state.error).toBe(
      "Veuillez vérifier les préconditions d'envoi."
    );
  });
});

describe("useEstimateEditorStatusController route generations", () => {
  it("ignores a flush completing after the route changes", async () => {
    const deferred = createDeferred<"saved">();
    const dependencies = createDependencies();
    dependencies.flushBufferedItemUpdates.mockReturnValueOnce(deferred.promise);
    const harness = renderController(defaultProps(), dependencies);

    let request!: Promise<void>;
    act(() => {
      request = harness.result.current.actions.requestSend();
    });
    await waitFor(() => {
      expect(dependencies.flushBufferedItemUpdates).toHaveBeenCalledTimes(1);
    });
    harness.rerender(
      defaultProps({
        routeVersionId: "version-2",
        version: createVersion("draft", "version-2"),
      })
    );

    await act(async () => {
      deferred.resolve("saved");
      await request;
    });

    expect(clientMocks.fetchEstimateSendGating).not.toHaveBeenCalled();
    expect(harness.result.current.state.error).toBeNull();
    expect(harness.result.current.state.isUpdatingStatus).toBe(false);
  });

  it("ignores gating completing after the route changes", async () => {
    const deferred = createDeferred<EstimateSendGatingResponse>();
    clientMocks.fetchEstimateSendGating.mockReturnValueOnce(deferred.promise);
    const harness = renderController();

    let request!: Promise<void>;
    act(() => {
      request = harness.result.current.actions.requestSend();
    });
    await waitFor(() => {
      expect(clientMocks.fetchEstimateSendGating).toHaveBeenCalledTimes(1);
    });
    harness.rerender(
      defaultProps({
        routeVersionId: "version-2",
        version: createVersion("draft", "version-2"),
      })
    );

    await act(async () => {
      deferred.resolve(createGating());
      await request;
    });

    expect(harness.result.current.state.sendGating).toBeNull();
    expect(harness.result.current.state.isSendGatingDialogOpen).toBe(false);
  });

  it("ignores a status update completing after the route changes", async () => {
    const deferred = createDeferred<EstimateVersionRow>();
    clientMocks.updateEstimateStatus.mockReturnValueOnce(deferred.promise);
    const dependencies = createDependencies();
    const harness = renderController(
      defaultProps({ version: createVersion("sent") }),
      dependencies
    );

    let request!: Promise<void>;
    act(() => {
      request = harness.result.current.actions.changeStatus("accepted");
    });
    await waitFor(() => {
      expect(clientMocks.updateEstimateStatus).toHaveBeenCalledTimes(1);
    });
    harness.rerender(
      defaultProps({
        routeVersionId: "version-2",
        version: createVersion("sent", "version-2"),
      })
    );

    await act(async () => {
      deferred.resolve(createVersion("accepted", "version-1"));
      await request;
    });

    expect(dependencies.applyUpdatedVersion).not.toHaveBeenCalled();
    expect(dependencies.releaseDraftLock).not.toHaveBeenCalled();
    expect(dependencies.refreshTimeline).not.toHaveBeenCalled();
  });

  it("rejects a response whose version does not match the active route", async () => {
    clientMocks.updateEstimateStatus.mockResolvedValueOnce(
      createVersion("accepted", "version-other")
    );
    const harness = renderController(
      defaultProps({ version: createVersion("sent") })
    );

    await act(async () => {
      await harness.result.current.actions.changeStatus("accepted");
    });

    expect(harness.dependencies.applyUpdatedVersion).not.toHaveBeenCalled();
    expect(harness.result.current.state.error).toBe(
      "Réponse de statut incoherente."
    );
  });
});

describe("useEstimateEditorStatusController gating preload", () => {
  it.each([
    { draft: false, versionUpdatedAt: "2026-03-01T10:00:00.123456Z" },
    { draft: true, versionUpdatedAt: "2026-03-01T10:00:00.123457Z" },
    { draft: true, versionUpdatedAt: "" },
  ])("does not publish another revision's alerts even when the line ids still match %o", async meta => {
    const document = new EstimateEditorDocument({ actorId: "actor-a", tenantId: "tenant-a", versionId: "version-1" });
    const version = createVersion("draft", "version-1", "2026-03-01T10:00:00.123456Z");
    clientMocks.fetchEstimateSendGating.mockResolvedValueOnce({ ...createGating(false), ...meta });
    const harness = renderController(defaultProps({ version, document, preloadGating: true }));
    await waitFor(() => expect(harness.result.current.meta.isSendGatingRefreshing).toBe(false));
    expect(harness.result.current.state.sendGating).toBeNull();
    expect(harness.result.current.meta.sendBlockingFlags).toEqual([]);
    expect(harness.result.current.meta.assistantSendBlockers).toEqual({ count: null });
    const current = { ...createGating(false), versionUpdatedAt: "2026-03-01T11:00:00.123456+01:00", draft: true };
    clientMocks.fetchEstimateSendGating.mockResolvedValueOnce(current);
    harness.rerender(defaultProps({ version, document, preloadGating: true, gatingReloadToken: 1 }));
    await waitFor(() => expect(harness.result.current.state.sendGating).toEqual(current));
  });

  it("only hints at the confirmed lines during preload, never during send or confirmation", async () => {
    const document = new EstimateEditorDocument({ actorId: "actor-a", tenantId: "tenant-a", versionId: "version-1" });
    document.acceptItems([{ id: "stored", item_type: "line" } as never]);
    const harness = renderController(defaultProps({ document, preloadGating: true }));
    await waitFor(() => expect(harness.result.current.meta.assistantSendBlockers).toEqual({ count: 0 }));
    expect(clientMocks.fetchEstimateSendGating.mock.calls[0][2]).toBe(document.getSnapshot().confirmedItems);
    await act(async () => { await harness.result.current.actions.requestSend(); });
    await act(async () => { await harness.result.current.actions.confirmSend(); });
    expect(clientMocks.fetchEstimateSendGating.mock.calls.slice(1)).toEqual([["version-1"], ["version-1"]]);
    expect(clientMocks.updateEstimateStatus).toHaveBeenCalledOnce();
  });


  it("ignores a preload completing after the active route changes", async () => {
    const firstPreload = createDeferred<EstimateSendGatingResponse>();
    const secondGating = createGating(false);
    clientMocks.fetchEstimateSendGating
      .mockReturnValueOnce(firstPreload.promise)
      .mockResolvedValueOnce(secondGating);
    const harness = renderController(defaultProps({ preloadGating: true }));

    await waitFor(() => {
      expect(clientMocks.fetchEstimateSendGating).toHaveBeenCalledWith(
        "version-1"
      );
    });

    harness.rerender(
      defaultProps({
        routeVersionId: "version-2",
        version: createVersion("draft", "version-2"),
        preloadGating: true,
      })
    );

    await waitFor(() => {
      expect(clientMocks.fetchEstimateSendGating).toHaveBeenCalledWith(
        "version-2"
      );
      expect(harness.result.current.state.sendGating).toEqual(secondGating);
    });

    await act(async () => {
      firstPreload.resolve(createGating(true));
      await firstPreload.promise;
    });

    expect(harness.result.current.state.sendGating).toEqual(secondGating);
  });

  // Codex review of #346: a PDF generated from the send-blocked alert bumps the reload token; the snapshot of a send
  // dialog opened then closed before must not keep naming « PDF absent ».
  it("reads the gating again after a reload, even when a send dialog left its snapshot", async () => {
    const blocked = createGating(false);
    const refreshed = createGating(true);
    clientMocks.fetchEstimateSendGating
      .mockResolvedValueOnce(blocked)
      .mockResolvedValueOnce(blocked)
      .mockResolvedValueOnce(refreshed);
    const harness = renderController(defaultProps({ preloadGating: true }));
    await waitFor(() => expect(harness.result.current.state.sendGating).toEqual(blocked));

    await act(async () => {
      await harness.result.current.actions.requestSend();
    });
    expect(harness.result.current.state.isSendGatingDialogOpen).toBe(true);
    act(() => harness.result.current.actions.closeSendGatingDialog());

    harness.rerender(defaultProps({ preloadGating: true, gatingReloadToken: 1 }));
    await waitFor(() => expect(harness.result.current.state.sendGating).toEqual(refreshed));
    expect(harness.result.current.meta.sendBlockingFlags).toEqual([]);
  });

  it("masks stale gating while a new version token is being checked", async () => {
    const initialGating = createGating(false);
    const refreshedGating = createGating(true);
    const refreshRequest = createDeferred<EstimateSendGatingResponse>();
    clientMocks.fetchEstimateSendGating
      .mockResolvedValueOnce(initialGating)
      .mockReturnValueOnce(refreshRequest.promise);
    const harness = renderController(defaultProps({ preloadGating: true }));

    await waitFor(() => {
      expect(harness.result.current.state.sendGating).toEqual(initialGating);
    });

    harness.rerender(
      defaultProps({
        version: createVersion("draft", "version-1", "token-refreshed"),
        preloadGating: true,
      })
    );

    expect(harness.result.current.state.sendGating).toBeNull();

    await act(async () => {
      refreshRequest.resolve(refreshedGating);
      await refreshRequest.promise;
    });

    await waitFor(() => {
      expect(harness.result.current.state.sendGating).toEqual(refreshedGating);
    });
  });
});

describe("useEstimateEditorStatusController assistant send chip", () => {
  it("counts the blockers the preload read, without a count before it answers, and drops the chip out of a draft", async () => {
    const preload = createDeferred<EstimateSendGatingResponse>();
    clientMocks.fetchEstimateSendGating.mockReturnValueOnce(preload.promise);
    const harness = renderController(defaultProps({ preloadGating: true }));
    expect(harness.result.current.meta.assistantSendBlockers).toEqual({ count: null });

    await act(async () => {
      preload.resolve(createGating(false));
      await preload.promise;
    });
    await waitFor(() => expect(harness.result.current.meta.assistantSendBlockers).toEqual({ count: 1 }));
    expect(clientMocks.fetchEstimateSendGating).toHaveBeenCalledTimes(1);

    harness.rerender(defaultProps({ preloadGating: true, version: createVersion("sent") }));
    expect(harness.result.current.meta.assistantSendBlockers).toBeNull();
  });

  it.each([403, 404])("drops the chip when the check is refused to this member (%i)", async (status) => {
    clientMocks.fetchEstimateSendGating.mockRejectedValueOnce(new EstimateApiError("Version de chiffrage introuvable.", status, undefined, null));
    const harness = renderController(defaultProps({ preloadGating: true }));
    await waitFor(() => expect(harness.result.current.meta.assistantSendBlockers).toBeNull());
  });

  it.each([
    ["a network failure", new TypeError("Failed to fetch")],
    ["a server error", new EstimateApiError("Impossible de vérifier les préconditions d'envoi.", 500, undefined, null)],
  ])("keeps the chip without a count after %s: its click reads the check again", async (_, failure) => {
    const preload = createDeferred<EstimateSendGatingResponse>();
    clientMocks.fetchEstimateSendGating.mockReturnValueOnce(preload.promise);
    const harness = renderController(defaultProps({ preloadGating: true }));
    await act(async () => {
      preload.reject(failure);
      await preload.promise.catch(() => undefined);
    });
    expect(harness.result.current.meta.assistantSendBlockers).toEqual({ count: null });
  });
});

// TI-855: the finalisation panel says « ready » from the answer to the draft as it stands, never from an older one.
describe("useEstimateEditorStatusController current send gating", () => {
  it("gives no answer while a rewritten draft is checked, then the answer to that draft", async () => {
    const ready = createGating(true);
    const blocked = createGating(false);
    const recheck = createDeferred<EstimateSendGatingResponse>();
    clientMocks.fetchEstimateSendGating.mockResolvedValueOnce(ready).mockReturnValueOnce(recheck.promise);
    const harness = renderController(defaultProps({ preloadGating: true }));
    await waitFor(() => expect(harness.result.current.meta.currentSendGating).toEqual(ready));
    expect(harness.result.current.meta.isCurrentSendGatingPending).toBe(false);

    harness.rerender(defaultProps({ preloadGating: true, version: createVersion("draft", "version-1", "token-refreshed") }));
    // The alert keeps the earlier answer on screen: it is not this draft's.
    expect(harness.result.current.meta.sendBlockingFlags).toEqual([]);
    expect(harness.result.current.meta.currentSendGating).toBeNull();
    expect(harness.result.current.meta.isCurrentSendGatingPending).toBe(true);

    await act(async () => {
      recheck.resolve(blocked);
      await recheck.promise;
    });
    await waitFor(() => expect(harness.result.current.meta.currentSendGating).toEqual(blocked));
    expect(harness.result.current.meta.isCurrentSendGatingPending).toBe(false);
  });

  it("drops the answer a closed send dialog left behind once the draft is written again", async () => {
    const first = "2026-12-19T06:00:00.000000+00:00";
    const second = "2026-12-19T06:05:00.000000+00:00";
    const ready = { ...createGating(true), draft: true, versionUpdatedAt: first };
    const blocked = { ...createGating(false), draft: true, versionUpdatedAt: second };
    clientMocks.fetchEstimateSendGating
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(ready)
      .mockResolvedValueOnce(blocked);
    const harness = renderController(defaultProps({ preloadGating: true, version: createVersion("draft", "version-1", first) }));
    await waitFor(() => expect(harness.result.current.meta.currentSendGating).toEqual(ready));

    await act(async () => {
      await harness.result.current.actions.requestSend();
    });
    expect(harness.result.current.state.isSendGatingDialogOpen).toBe(true);
    // The dialog's own answer stands for the draft it read.
    expect(harness.result.current.meta.currentSendGating).toEqual(ready);
    act(() => harness.result.current.actions.closeSendGatingDialog());

    harness.rerender(defaultProps({ preloadGating: true, version: createVersion("draft", "version-1", second) }));
    await waitFor(() => expect(harness.result.current.meta.currentSendGating).toEqual(blocked));
    // The alert at the top of the page and the assistant's badge read the same current answer (#1544).
    expect(harness.result.current.state.sendGating).toEqual(blocked);
    expect(harness.result.current.meta.sendBlockingFlags).toEqual(blocked.blockingFlags);
    expect(harness.result.current.meta.isCurrentSendGatingPending).toBe(false);
  });

  it("has no answer after a failed check, nor out of a draft", async () => {
    clientMocks.fetchEstimateSendGating.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const harness = renderController(defaultProps({ preloadGating: true }));
    await waitFor(() => expect(harness.result.current.meta.isCurrentSendGatingPending).toBe(false));
    expect(harness.result.current.meta.currentSendGating).toBeNull();

    harness.rerender(defaultProps({ preloadGating: true, version: createVersion("sent") }));
    expect(harness.result.current.meta.currentSendGating).toBeNull();
    expect(harness.result.current.meta.isCurrentSendGatingPending).toBe(false);
  });
});

describe("useEstimateEditorStatusController errors", () => {
  it.each([
    {
      result: "blocked" as const,
      hasPending: false,
      message:
        "Impossible de changer le statut tant que les modifications locales ne sont pas synchronisées.",
    },
    {
      result: "error" as const,
      hasPending: false,
      message:
        "Impossible de synchroniser les modifications avant changement de statut.",
    },
    {
      result: "noop" as const,
      hasPending: true,
      message:
        "Synchronisation des modifications en cours. Réessayez dans quelques secondes.",
    },
  ])(
    "reports a $result flush result without loading gating",
    async ({ result, hasPending, message }) => {
      const dependencies = createDependencies();
      dependencies.flushBufferedItemUpdates.mockResolvedValue(result);
      dependencies.hasPendingUpdatesNow.mockReturnValue(hasPending);
      const harness = renderController(defaultProps(), dependencies);

      await act(async () => {
        await harness.result.current.actions.requestSend();
      });

      expect(harness.result.current.state.error).toBe(message);
      expect(clientMocks.fetchEstimateSendGating).not.toHaveBeenCalled();
    }
  );

  it("does not start another flush while one is already running", async () => {
    const dependencies = createDependencies();
    dependencies.isFlushInProgress.mockReturnValue(true);
    const harness = renderController(defaultProps(), dependencies);

    await act(async () => {
      await harness.result.current.actions.requestSend();
    });

    expect(dependencies.flushBufferedItemUpdates).not.toHaveBeenCalled();
    expect(harness.result.current.state.error).toBe(
      "Synchronisation des modifications en cours. Réessayez dans quelques secondes."
    );
  });
});
