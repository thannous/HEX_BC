// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  useEstimateEditorAiDialogsController,
  type EstimateEditorAiDialogsControllerInput,
} from "@/hooks/useEstimateEditorAiDialogsController";
import type { EstimateVersionRow } from "@/lib/estimates/editor-items";

type HarnessProps = Pick<
  EstimateEditorAiDialogsControllerInput,
  | "actorId"
  | "tenantId"
  | "routeVersionId"
  | "activeVersion"
  | "items"
  | "isMutationBlocked"
  | "mutationBlockedMessage"
  | "ensureMutationCanProceed"
  | "highlightDurationMs"
>;

function createVersion(id = "version-1") {
  return {
    id,
    project_id: `project-${id}`,
  } as Pick<EstimateVersionRow, "id" | "project_id">;
}

function defaultProps(overrides: Partial<HarnessProps> = {}): HarnessProps {
  return {
    routeVersionId: "version-1",
    actorId: "actor-1",
    tenantId: "tenant-1",
    activeVersion: createVersion(),
    items: [],
    isMutationBlocked: false,
    mutationBlockedMessage: "Mutation interdite.",
    ensureMutationCanProceed: vi.fn().mockResolvedValue(true),
    highlightDurationMs: 5_000,
    ...overrides,
  };
}

function createDependencies() {
  return {
    invalidateAfterMutation: vi.fn().mockResolvedValue(undefined),
    reportError: vi.fn(),
    resolveErrorMessage: vi.fn((message: string) => `public:${message}`),
  };
}

function renderController(
  initialProps = defaultProps(),
  dependencies = createDependencies(),
  onRender?: (
    controller: ReturnType<typeof useEstimateEditorAiDialogsController>
  ) => void
) {
  const rendered = renderHook(
    (props: HarnessProps) => {
      const controller = useEstimateEditorAiDialogsController({
        ...props,
        reportError: dependencies.reportError,
        resolveErrorMessage: dependencies.resolveErrorMessage,
        invalidateAfterMutation: dependencies.invalidateAfterMutation,
      });
      onRender?.(controller);
      return controller;
    },
    { initialProps }
  );
  return { ...rendered, dependencies };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useEstimateEditorAiDialogsController scope resets", () => {
  it("projects empty dialog state on the first V1 to V2 render", () => {
    const renderSnapshots: Array<{
      generatedOpen: boolean;
      highlightedCount: number;
      hasGeneratedProps: boolean;
    }> = [];
    const harness = renderController(
      defaultProps(),
      createDependencies(),
      (controller) => {
        renderSnapshots.push({
          generatedOpen: controller.state.isGeneratedOuvrageDialogOpen,
          highlightedCount: controller.state.highlightedItemIds.size,
          hasGeneratedProps:
            controller.meta.generatedOuvrageDialogProps !== null,
        });
      }
    );

    act(() => {
      harness.result.current.actions.highlightItems(["line-1"]);
      harness.result.current.actions.openGeneratedOuvrageDialog();
    });
    expect(renderSnapshots.at(-1)).toEqual({
      generatedOpen: true,
      highlightedCount: 1,
      hasGeneratedProps: true,
    });

    renderSnapshots.length = 0;
    harness.rerender(
      defaultProps({
        routeVersionId: "version-2",
        activeVersion: createVersion("version-2"),
      })
    );

    expect(renderSnapshots[0]).toEqual({
      generatedOpen: false,
      highlightedCount: 0,
      hasGeneratedProps: false,
    });

    // Neither the dialog nor the highlights wait on V1.
    harness.rerender(defaultProps());
    expect(renderSnapshots.at(-1)).toEqual({
      generatedOpen: false,
      highlightedCount: 0,
      hasGeneratedProps: false,
    });
  });

  it("ignores an old generated-dialog callback after navigation", async () => {
    const harness = renderController();
    act(() => {
      harness.result.current.actions.openGeneratedOuvrageDialog();
    });
    const oldOnClose =
      harness.result.current.meta.generatedOuvrageDialogProps?.onClose;
    if (!oldOnClose) {
      throw new Error("Expected generated ouvrage dialog props.");
    }
    // Positive control: while its version is the current one, the same callback refreshes the estimate.
    await act(async () => {
      await oldOnClose({ insertedCount: 2 });
    });
    expect(harness.dependencies.invalidateAfterMutation.mock.calls).toEqual([["version-1"]]);
    act(() => {
      harness.result.current.actions.openGeneratedOuvrageDialog();
    });

    harness.rerender(
      defaultProps({
        routeVersionId: "version-2",
        activeVersion: createVersion("version-2"),
      })
    );
    act(() => {
      oldOnClose({ insertedCount: 2 });
    });

    expect(harness.dependencies.invalidateAfterMutation).toHaveBeenCalledTimes(1);
  });

  it("keeps the highlighted ids of a new scope across renders", () => {
    // The editor table receives these ids: a new set on every render redraws every row.
    const harness = renderController(defaultProps());
    const nextScope = defaultProps({ tenantId: "tenant-2" });
    harness.rerender(nextScope);
    const firstIds = harness.result.current.state.highlightedItemIds;

    harness.rerender({ ...nextScope });

    expect(harness.result.current.state.highlightedItemIds).toBe(firstIds);
  });
});
