"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { useHandMeasures } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { planLayersResponseSchema, type PlanLayersResponse } from "@/lib/takeoff/plan-layers/contracts";

export type PlanLayersSheetTarget = {
  planLogicalId: string;
  planContentSha256: string;
  planFileId: string | null;
  page: number;
};

export type PlanLayersPreferences = {
  showOtherPostes: boolean;
  showRooms: boolean;
  showCounts: boolean;
  showLengths: boolean;
  showSurfaces: boolean;
  showLabels: boolean;
  hiddenItemIds: string[];
};

const DEFAULT_PREFERENCES: PlanLayersPreferences = {
  showOtherPostes: false,
  showRooms: false,
  showCounts: true,
  showLengths: true,
  showSurfaces: true,
  showLabels: true,
  hiddenItemIds: [],
};

const STORAGE_PREFIX = "mergeone:plan-layers:v1:";
/** A read older than this is read again when another poste is chosen or the window comes back: another member's work shows. */
export const PLAN_LAYERS_STALE_MS = 30_000;

function readStoredPreferences(projectId: string): PlanLayersPreferences {
  if (typeof window === "undefined") return DEFAULT_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${projectId}`);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<PlanLayersPreferences>;
    return {
      showOtherPostes: typeof parsed.showOtherPostes === "boolean" ? parsed.showOtherPostes : false,
      showRooms: typeof parsed.showRooms === "boolean" ? parsed.showRooms : false,
      showCounts: typeof parsed.showCounts === "boolean" ? parsed.showCounts : true,
      showLengths: typeof parsed.showLengths === "boolean" ? parsed.showLengths : true,
      showSurfaces: typeof parsed.showSurfaces === "boolean" ? parsed.showSurfaces : true,
      showLabels: typeof parsed.showLabels === "boolean" ? parsed.showLabels : true,
      hiddenItemIds: Array.isArray(parsed.hiddenItemIds)
        ? parsed.hiddenItemIds.filter((value): value is string => typeof value === "string").slice(0, 500)
        : [],
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function writeStoredPreferences(projectId: string, prefs: PlanLayersPreferences) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${projectId}`, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export type PlanLayersContextValue = {
  sheet: PlanLayersSheetTarget | null;
  activeItemId: string;
  data: PlanLayersResponse | null;
  loading: boolean;
  error: string | null;
  prefs: PlanLayersPreferences;
  hiddenSet: ReadonlySet<string>;
  hasActiveOverlay: boolean;
  setShowOtherPostes: (value: boolean) => void;
  setShowRooms: (value: boolean) => void;
  setShowCounts: (value: boolean) => void;
  setShowLengths: (value: boolean) => void;
  setShowSurfaces: (value: boolean) => void;
  setShowLabels: (value: boolean) => void;
  toggleItem: (itemId: string) => void;
  isolateItem: (itemId: string) => void;
  showAllItems: () => void;
  hideAllItems: () => void;
  refresh: () => void;
};

const PlanLayersContext = createContext<PlanLayersContextValue | null>(null);

export function usePlanLayers(): PlanLayersContextValue | null {
  return useContext(PlanLayersContext);
}

export function PlanLayersScope({
  projectId,
  sheet,
  activeItemId,
  panelOpen,
  alsoWanted = false,
  refreshVersion = 0,
  onRefused,
  children,
}: {
  projectId: string;
  sheet: PlanLayersSheetTarget | null;
  activeItemId: string;
  panelOpen: boolean;
  /** Another view of the sheet reads its layers (« Déjà pris »): they are fetched as for the panel. */
  alsoWanted?: boolean;
  refreshVersion?: number;
  onRefused?: (caught: unknown) => boolean;
  children: ReactNode;
}) {
  const [prefs, setPrefs] = useState<PlanLayersPreferences>(DEFAULT_PREFERENCES);
  const hydratedProject = useRef<string | null>(null);
  const onRefusedRef = useRef(onRefused);
  onRefusedRef.current = onRefused;

  useEffect(() => {
    hydratedProject.current = projectId;
    setPrefs(readStoredPreferences(projectId));
  }, [projectId]);

  const updatePrefs = useCallback(
    (change: (current: PlanLayersPreferences) => PlanLayersPreferences) => {
      setPrefs((current) => {
        const next = change(current);
        if (hydratedProject.current === projectId) {
          writeStoredPreferences(projectId, next);
        }
        return next;
      });
    },
    [projectId],
  );

  const [manualTick, setManualTick] = useState(0);
  const [state, setState] = useState<{
    sheetKey: string | null;
    data: PlanLayersResponse | null;
    loading: boolean;
    error: string | null;
  }>({ sheetKey: null, data: null, loading: false, error: null });

  const planLogicalId = sheet?.planLogicalId ?? null;
  const planContentSha256 = sheet?.planContentSha256 ?? null;
  const planFileId = sheet?.planFileId ?? null;
  const sheetPage = sheet?.page ?? null;

  const sheetKey =
    planLogicalId && planContentSha256 && sheetPage !== null
      ? `${projectId}:${planLogicalId.toLowerCase()}:${planContentSha256.toLowerCase()}:${sheetPage}:${planFileId?.toLowerCase() ?? ""}`
      : null;
  const shouldFetch = Boolean(sheetKey) && (panelOpen || alsoWanted || prefs.showOtherPostes || prefs.showRooms);

  // When the last read was taken: an old one is read again when another poste is chosen or the window regains the
  // focus (another member, another tab, a reading that ended); a recent one is kept, so a walk through postes stays cheap.
  const readAt = useRef(0);
  const readAgainIfStale = useCallback(() => {
    if (readAt.current > 0 && Date.now() - readAt.current >= PLAN_LAYERS_STALE_MS) setManualTick((value) => value + 1);
  }, []);
  const chosenItem = useRef(activeItemId);
  useEffect(() => {
    if (chosenItem.current === activeItemId) return;
    chosenItem.current = activeItemId;
    if (shouldFetch) readAgainIfStale();
  }, [activeItemId, readAgainIfStale, shouldFetch]);
  useEffect(() => {
    if (!shouldFetch || typeof window === "undefined") return;
    const onFocus = () => readAgainIfStale();
    const onVisible = () => { if (document.visibilityState === "visible") readAgainIfStale(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [readAgainIfStale, shouldFetch]);

  // HandMeasuresScope shares this page's hand scale and trace revision: whenever a hand-scale
  // or trace command bumps `pageView.revision` on the displayed sheet, refresh sibling layers so
  // derived sibling lengths/surfaces stay in sync with the active page scale.
  const handMeasures = useHandMeasures();
  const handPageRevision =
    handMeasures?.status === "ready" && sheetPage !== null
      ? handMeasures.pageView && handMeasures.pageView.page === sheetPage
        ? handMeasures.pageView.revision
        : 0
      : null;

  const seenHandRevisionRef = useRef<{ sheetKey: string; revision: number } | null>(null);
  useEffect(() => {
    if (!sheetKey || handPageRevision === null) return;
    const seen = seenHandRevisionRef.current;
    if (!seen || seen.sheetKey !== sheetKey) {
      seenHandRevisionRef.current = { sheetKey, revision: handPageRevision };
      return;
    }
    if (seen.revision !== handPageRevision) {
      seenHandRevisionRef.current = { sheetKey, revision: handPageRevision };
      setManualTick((value) => value + 1);
    }
  }, [handPageRevision, sheetKey]);

  useEffect(() => {
    if (!shouldFetch || !planLogicalId || !planContentSha256 || sheetPage === null || !sheetKey) {
      return;
    }
    const controller = new AbortController();
    let active = true;
    setState((current) => ({
      sheetKey,
      data: current.sheetKey === sheetKey ? current.data : null,
      loading: true,
      error: null,
    }));

    const params = new URLSearchParams({
      plan: planLogicalId,
      empreinte: planContentSha256,
      page: String(sheetPage),
    });
    if (planFileId) params.set("planFileId", planFileId);

    void fetch(`/api/affaires/${encodeURIComponent(projectId)}/takeoff/plan-layers?${params.toString()}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as
          | { ok?: boolean; data?: unknown; error?: { code?: string; message?: string } }
          | null;
        if (!response.ok || body?.ok === false) {
          const failure = Object.assign(
            new Error(body?.error?.message ?? "Impossible de lire les calques de cette feuille."),
            { status: response.status, code: body?.error?.code ?? null },
          );
          if (active && !controller.signal.aborted && (response.status === 401 || response.status === 403)) {
            onRefusedRef.current?.(failure);
          }
          throw failure;
        }
        const parsed = planLayersResponseSchema.parse(body?.data);
        if (!active) return;
        readAt.current = Date.now();
        setState({ sheetKey, data: parsed, loading: false, error: null });
      })
      .catch((cause) => {
        if (!active || controller.signal.aborted) return;
        setState((current) => ({
          sheetKey,
          data: current.sheetKey === sheetKey ? current.data : null,
          loading: false,
          error: userErrorMessage(cause, "Impossible de lire les calques de cette feuille."),
        }));
      });

    return () => {
      active = false;
      controller.abort();
    };
    // The sheet's layers hold every poste's: another poste chosen on the same page reads again only an old read
    // (readAgainIfStale); a command of marks or tracés does, through refreshVersion and the hand measures' revision.
  }, [manualTick, planContentSha256, planFileId, planLogicalId, projectId, refreshVersion, sheetKey, sheetPage, shouldFetch]);

  const data = state.sheetKey === sheetKey ? state.data : null;
  const loading = shouldFetch && state.sheetKey === sheetKey ? state.loading : false;
  const error = shouldFetch && state.sheetKey === sheetKey ? state.error : null;

  const hiddenSet = useMemo(() => new Set(prefs.hiddenItemIds.map((id) => id.toLowerCase())), [prefs.hiddenItemIds]);

  const otherItems = useMemo(() => {
    const active = activeItemId.toLowerCase();
    return (data?.items ?? []).filter((item) => item.itemId.toLowerCase() !== active);
  }, [activeItemId, data]);

  const toggleItem = useCallback(
    (itemId: string) => {
      const target = itemId.toLowerCase();
      const otherIds = otherItems.map((item) => item.itemId.toLowerCase());
      updatePrefs((current) => {
        if (!current.showOtherPostes) {
          const next = new Set(current.hiddenItemIds.map((id) => id.toLowerCase()));
          for (const id of otherIds) next.add(id);
          next.delete(target);
          return {
            ...current,
            showOtherPostes: true,
            hiddenItemIds: [...next],
          };
        }
        const next = new Set(current.hiddenItemIds.map((id) => id.toLowerCase()));
        if (next.has(target)) next.delete(target);
        else next.add(target);
        return { ...current, hiddenItemIds: [...next] };
      });
    },
    [otherItems, updatePrefs],
  );

  const isolateItem = useCallback(
    (itemId: string) => {
      const target = itemId.toLowerCase();
      const otherIds = otherItems.map((item) => item.itemId.toLowerCase());
      updatePrefs((current) => {
        const currentHidden = new Set(current.hiddenItemIds.map((id) => id.toLowerCase()));
        const alreadyIsolated =
          current.showOtherPostes
          && !currentHidden.has(target)
          && otherIds.every((id) => id === target || currentHidden.has(id));
        if (alreadyIsolated) {
          const next = new Set(currentHidden);
          for (const id of otherIds) next.delete(id);
          return { ...current, hiddenItemIds: [...next] };
        }
        const next = new Set(currentHidden);
        for (const id of otherIds) next.add(id);
        next.delete(target);
        return {
          ...current,
          showOtherPostes: true,
          hiddenItemIds: [...next],
        };
      });
    },
    [otherItems, updatePrefs],
  );

  const showAllItems = useCallback(() => {
    const otherIds = new Set(otherItems.map((item) => item.itemId.toLowerCase()));
    updatePrefs((current) => ({
      ...current,
      showOtherPostes: true,
      hiddenItemIds: current.hiddenItemIds.filter((id) => !otherIds.has(id.toLowerCase())),
    }));
  }, [otherItems, updatePrefs]);

  const hideAllItems = useCallback(() => {
    updatePrefs((current) => ({ ...current, showOtherPostes: false }));
  }, [updatePrefs]);

  const refresh = useCallback(() => setManualTick((value) => value + 1), []);

  const value = useMemo<PlanLayersContextValue>(
    () => ({
      sheet,
      activeItemId,
      data,
      loading,
      error,
      prefs,
      hiddenSet,
      hasActiveOverlay: prefs.showOtherPostes || prefs.showRooms,
      setShowOtherPostes: (next) => updatePrefs((current) => ({ ...current, showOtherPostes: next })),
      setShowRooms: (next) => updatePrefs((current) => ({ ...current, showRooms: next })),
      setShowCounts: (next) => updatePrefs((current) => ({ ...current, showCounts: next })),
      setShowLengths: (next) => updatePrefs((current) => ({ ...current, showLengths: next })),
      setShowSurfaces: (next) => updatePrefs((current) => ({ ...current, showSurfaces: next })),
      setShowLabels: (next) => updatePrefs((current) => ({ ...current, showLabels: next })),
      toggleItem,
      isolateItem,
      showAllItems,
      hideAllItems,
      refresh,
    }),
    [
      activeItemId,
      data,
      error,
      hiddenSet,
      hideAllItems,
      isolateItem,
      loading,
      prefs,
      refresh,
      sheet,
      showAllItems,
      toggleItem,
      updatePrefs,
    ],
  );

  return <PlanLayersContext.Provider value={value}>{children}</PlanLayersContext.Provider>;
}
