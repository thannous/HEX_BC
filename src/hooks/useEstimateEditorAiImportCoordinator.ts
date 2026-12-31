"use client";

import { useCallback, useLayoutEffect, useMemo, useRef } from "react";

type EstimateEditorAiImportCoordinatorInput<TRefreshResult> = {
  routeVersionId: string;
  ensureGroupedActionCanProceed: (actionLabel: string) => Promise<boolean>;
  openGeneratedOuvrageDialog: () => boolean;
  dismissAiDialogs: () => void;
  openImportFromEstimateDialog: () => boolean;
  closeImportFromEstimateDialog: () => void;
  openEstimateStructureDraftDialog: () => boolean;
  closeEstimateStructureDraftDialog: () => void;
  clearImportSummary: () => void;
  refreshAfterAiMutation: (versionId: string) => Promise<TRefreshResult>;
  applyAiMutationRefresh: (result: TRefreshResult) => void;
};

export function useEstimateEditorAiImportCoordinator<TRefreshResult>({
  routeVersionId,
  ensureGroupedActionCanProceed,
  openGeneratedOuvrageDialog,
  dismissAiDialogs,
  openImportFromEstimateDialog,
  closeImportFromEstimateDialog,
  openEstimateStructureDraftDialog,
  closeEstimateStructureDraftDialog,
  clearImportSummary,
  refreshAfterAiMutation,
  applyAiMutationRefresh,
}: EstimateEditorAiImportCoordinatorInput<TRefreshResult>) {
  const activeRouteVersionIdRef = useRef(routeVersionId);
  const previousRouteVersionIdRef = useRef(routeVersionId);
  const routeGenerationRef = useRef(0);
  const refreshGenerationRef = useRef(0);

  useLayoutEffect(() => {
    activeRouteVersionIdRef.current = routeVersionId;
    if (previousRouteVersionIdRef.current === routeVersionId) return;

    previousRouteVersionIdRef.current = routeVersionId;
    routeGenerationRef.current += 1;
    refreshGenerationRef.current += 1;
  }, [routeVersionId]);

  const invalidateAfterAiMutation = useCallback(
    async (versionId: string) => {
      if (activeRouteVersionIdRef.current !== versionId) return;

      const routeGeneration = routeGenerationRef.current;
      const refreshGeneration = refreshGenerationRef.current + 1;
      refreshGenerationRef.current = refreshGeneration;
      const isCurrentRefresh = () =>
        activeRouteVersionIdRef.current === versionId &&
        routeGenerationRef.current === routeGeneration &&
        refreshGenerationRef.current === refreshGeneration;

      let refreshed: TRefreshResult;
      try {
        refreshed = await refreshAfterAiMutation(versionId);
      } catch (error) {
        if (!isCurrentRefresh()) return;
        throw error;
      }

      if (!isCurrentRefresh()) return;
      applyAiMutationRefresh(refreshed);
    },
    [applyAiMutationRefresh, refreshAfterAiMutation]
  );

  const handleOpenGeneratedOuvrageDialog = useCallback(async () => {
    if (!(await ensureGroupedActionCanProceed("ouvrir la generation d'ouvrages"))) return false;
    if (!openGeneratedOuvrageDialog()) return false;

    closeImportFromEstimateDialog();
    closeEstimateStructureDraftDialog();
    clearImportSummary();
    return true;
  }, [
    clearImportSummary,
    closeEstimateStructureDraftDialog,
    closeImportFromEstimateDialog,
    ensureGroupedActionCanProceed,
    openGeneratedOuvrageDialog,
  ]);

  const handleOpenImportFromEstimateDialog = useCallback(() => {
    const didOpen = openImportFromEstimateDialog();
    if (didOpen) dismissAiDialogs();
    return didOpen;
  }, [dismissAiDialogs, openImportFromEstimateDialog]);

  const handleOpenEstimateStructureDraftDialog = useCallback(() => {
    const didOpen = openEstimateStructureDraftDialog();
    if (didOpen) dismissAiDialogs();
    return didOpen;
  }, [dismissAiDialogs, openEstimateStructureDraftDialog]);

  const actions = useMemo(
    () => ({
      invalidateAfterAiMutation,
      openGeneratedOuvrageDialog: handleOpenGeneratedOuvrageDialog,
      openImportFromEstimateDialog: handleOpenImportFromEstimateDialog,
      openEstimateStructureDraftDialog:
        handleOpenEstimateStructureDraftDialog,
    }),
    [
      handleOpenEstimateStructureDraftDialog,
      handleOpenGeneratedOuvrageDialog,
      handleOpenImportFromEstimateDialog,
      invalidateAfterAiMutation,
    ]
  );

  return { actions };
}
