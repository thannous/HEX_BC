"use client";

import { rememberReviewedPlan } from "./last-reviewed-plan";
import { useItemListSend } from "@/components/takeoff/item-send/useItemListSend";
import { awaitsControl } from "@/lib/takeoff/control-hold";
import { ReviewArbitrations } from "./review/ReviewArbitrations";
import { TakeoffUnmeasuredQuantities, takeoffUnmeasuredQuantityMessages } from "@/components/takeoff/review/TakeoffUnmeasuredQuantities";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { LoadingState } from "@/components/layout/loading-state";
import { useToast } from "@/components/feedback/toast-provider";
import { listenForControlUpdates } from "@/lib/affaires/analysis-progress-wake";
import { useUserContext } from "@/lib/auth/user-context";
import { ConfidenceHeader } from "@/components/takeoff/ConfidenceHeader";
import { requiresAcceptanceReason } from "@/lib/takeoff/rules/verification";
import { QuestionsWaiting } from "@/components/takeoff/review/questions/QuestionsWaiting";
import { TakeoffRulesRecovery } from "@/components/takeoff/review/TakeoffRulesRecovery";
import { TakeoffPagesAlreadyInEstimateBanner, useTakeoffJobPageContributions } from "@/components/takeoff/review/TakeoffPagesAlreadyInEstimate";
import { TakeoffSendContextNotice } from "@/components/takeoff/review/TakeoffSendContextNotice";
import { useTakeoffReviewContext } from "@/components/takeoff/review/TakeoffReviewPolicyPanel";
import { afterReviewSave, editReviewItem, reviewPatch, sourcePageSaved, validateReviewItem, type ReviewItem } from "@/lib/takeoff/review-item-edits";
import {
  TakeoffReviewModeSwitch,
  type ReviewMode,
} from "@/components/takeoff/review/TakeoffReviewModeSwitch";
import {
  TakeoffApplyReadinessBar,
  TakeoffReviewErrorHeader,
  TakeoffReviewLoadingBody,
  TakeoffReviewLoadingHeader,
} from "@/components/takeoff/review/TakeoffReviewChrome";
import { TAKEOFF_COMPARISON_DEFERRED, TAKEOFF_CROSS_JOB_COMPARISON_LABEL, takeoffApplyReadiness } from "@/lib/takeoff/apply-readiness";
import { itemOnReadingFile } from "@/lib/takeoff/plan-reading-provenance";
import { UUID_PATTERN } from "@/lib/value-guards";
import { readPlanReviewContext } from "@/lib/takeoff/plan-review-navigation";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { takeoffReviewActiveTab, takeoffReviewMode } from "@/lib/takeoff/review-view";
import { TAKEOFF_REVIEW_TITLE, TakeoffReviewHeader } from "@/components/takeoff/review/TakeoffReviewHeader";
import {
  useTakeoffApplyConfirm,
  useTakeoffLowConfidenceThreshold,
} from "@/components/takeoff/review/useTakeoffReviewSupport";

const AssistedReviewPanel = dynamic(
  () => import("@/components/takeoff/review/AssistedReviewPanel").then((mod) => mod.AssistedReviewPanel),
  { ssr: false, loading: () => <LoadingState label="Chargement de la revue assistée…" /> }
);

const ExclusionReasonDialog = dynamic(
  () => import("@/components/takeoff/review/ExclusionReasonDialog").then((mod) => mod.ExclusionReasonDialog),
  { ssr: false }
);

const EvidencePanel = dynamic(
  () => import("@/components/takeoff/EvidencePanel").then((mod) => mod.EvidencePanel),
  { ssr: false, loading: () => <LoadingState label="Chargement de la preuve…" /> }
);

const TakeoffApplyWizard = dynamic(
  () => import("@/components/takeoff/TakeoffApplyWizard").then((module) => module.TakeoffApplyWizard),
  {
    ssr: false,
    loading: () => <LoadingState label="Chargement des options d’application…" />,
  }
);
// Lot 2 M2: a takeoff of the affaire without a version is sent through its own preview (destination chosen there).
const TakeoffSendDialog = dynamic(
  () => import("@/components/takeoff/takeoff-send/TakeoffSendDialog").then((module) => module.TakeoffSendDialog),
  { ssr: false }
);

const LazyTakeoffReviewExpert = dynamic(
  () =>
    import("@/components/takeoff/TakeoffReviewExpert").then((mod) => ({
      default: mod.TakeoffReviewExpert,
    })),
  {
    ssr: false,
    loading: () => <LoadingState label="Chargement de la vue avancée…" />,
  }
);

// TI-662: the plan and the geometry of the vector reading, loaded only on a level C review.
const LazyTakeoffVectorViewer = dynamic(
  () => import("@/components/takeoff/review/TakeoffVectorViewer").then((mod) => ({ default: mod.TakeoffVectorViewer })),
  { ssr: false, loading: () => <LoadingState label="Chargement de la lecture vectorielle…" /> }
);

const LazyValidationReviewPanel = dynamic(
  () =>
    import("@/components/takeoff/review/ValidationReviewPanel").then((mod) => ({
      default: mod.ValidationReviewPanel,
    })),
  {
    ssr: false,
    loading: () => <LoadingState label="Chargement de la vue validation…" />,
  }
);
import {
  fetchTakeoffDpgfSummary,
  fetchAllTakeoffDpgfComparison,
  fetchTakeoffReview,
  isTakeoffApiError,
  patchTakeoffItems,
} from "@/lib/takeoff/client";
import { useTakeoffReviewCompare } from "@/components/takeoff/review/useTakeoffReviewCompare";
import { hasBlockingTakeoffDpgfExceptions } from "@/lib/takeoff/dpgf-review-guards";
import { withRuleStates } from "@/lib/takeoff/rules/rule-states";
import { checkApplyGuard, hasBlockingTakeoffAnomaly } from "@/lib/takeoff/guards";
import { comparisonSelectionPatches } from "@/lib/takeoff/comparison-selection";
import { useAssistantScreen } from "@/components/assistant/dock-context";
import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import type {
  TakeoffDpgfComparisonResponse,
  TakeoffDpgfComparisonView,
  TakeoffItemBatchPatchResponse,
  TakeoffItemPatchEntry,
  TakeoffTable,
} from "@/lib/takeoff/types";

export type { ReviewItem } from "@/lib/takeoff/review-item-edits";

type TakeoffReviewPageProps = {
  jobId: string;
  versionId: string | null;
  canEdit?: boolean;
  projectId: string;
  /**
   * The job was read against the affaire's list (lot 4): only its comparison of two readings opens here (its other
   * addresses lead to the table of items), read only — its rows are corrected in the targeted review, its items decided
   * in the table.
   */
  readsItemList?: boolean;
  /** The member and their tenant: the activity of this analysis's request is theirs alone. */
  viewerKey?: string;
  /** The affaire's name, for the header's meta line and trail; null when it could not be read. */
  projectName?: string | null;
  /** The other plans of the same request, right under the header. */
  plansNav?: ReactNode;
};

type ViewTab = "tables" | "items" | "compare" | "dpgf";
type DpgfFetchMode = "summary" | "detail";

const AUTO_SAVE_DEBOUNCE_MS = 500;
const POSED_NOTICE = "rounded-card border-border bg-surface p-6";
const DPGF_COMPARE_PAGE_SIZE = 200;
const DEFAULT_COMPARE_THRESHOLD = 0.8;
const TAKEOFF_ITEM_PATCH_BATCH_MAX = 100;

export default function TakeoffReviewPage({
  jobId,
  versionId,
  canEdit = true,
  projectId,
  readsItemList = false,
  viewerKey = "",
  projectName = null,
  plansNav = null,
}: TakeoffReviewPageProps) {
  const toast = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { profile } = useUserContext();
  const isAdmin = profile?.tenant_role === "admin";
  const lowConfidenceThreshold = useTakeoffLowConfidenceThreshold();

  // ---- Review mode from URL (V3-012: Assisté / Production / Validation)
  const reviewModeParam = searchParams.get("reviewMode");
  useAssistantScreen({ projectId, screen: { screen: "takeoff_review", versionId: versionId ?? undefined, jobId } });

  // What the address renders, by the one rule the review link's resolver reads too (review-view.ts).
  const currentReviewMode: ReviewMode = takeoffReviewMode(reviewModeParam);

  const setReviewMode = useCallback(
    (mode: ReviewMode) => {
      const params = new URLSearchParams(searchParams.toString());
      if (mode === "validation") {
        params.delete("reviewMode");
      } else {
        params.set("reviewMode", mode);
      }
      router.replace(`?${params.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const openProductionReview = useCallback(
    (tab: ViewTab) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("reviewMode", "production");
      params.set("view", tab);
      router.replace(`?${params.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const openDpgfExceptions = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("reviewMode", "production");
    params.set("view", "dpgf");
    params.set("dpgfView", "exceptions_only");
    router.replace(`?${params.toString()}`, { scroll: false });
  }, [router, searchParams]);

  const viewParam = searchParams.get("view");
  const compareWithParam = searchParams.get("compareWith");
  const thresholdParam = searchParams.get("threshold");
  const dpgfViewParam = searchParams.get("dpgfView");
  const dpgfCompareView: TakeoffDpgfComparisonView =
    dpgfViewParam === "exceptions_only" ? "exceptions_only" : "all";
  const activeTab: ViewTab = takeoffReviewActiveTab({ reviewMode: reviewModeParam, view: viewParam, versionId });

  const compareWithJobId = useMemo(() => {
    if (!versionId || !compareWithParam) return null;
    const trimmed = compareWithParam.trim();
    return trimmed.length > 0 ? trimmed : null;
  }, [compareWithParam, versionId]);

  const compareThreshold = useMemo(() => {
    if (!thresholdParam) return DEFAULT_COMPARE_THRESHOLD;
    const parsed = Number(thresholdParam);
    if (!Number.isFinite(parsed)) return DEFAULT_COMPARE_THRESHOLD;
    if (parsed < 0.5) return 0.5;
    if (parsed > 0.99) return 0.99;
    return Number(parsed.toFixed(2));
  }, [thresholdParam]);

  const setActiveTab = useCallback(
    (tab: ViewTab) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("view", tab);
      router.replace(`?${params.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const setCompareWithJobId = useCallback(
    (otherJobId: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      if (otherJobId) {
        params.set("compareWith", otherJobId);
      } else {
        params.delete("compareWith");
      }
      if (!params.get("view")) {
        params.set("view", "compare");
      }
      router.replace(`?${params.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const setCompareThreshold = useCallback(
    (nextThreshold: number) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("threshold", String(Number(nextThreshold.toFixed(2))));
      if (!params.get("view")) {
        params.set("view", "compare");
      }
      router.replace(`?${params.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const setDpgfCompareView = useCallback(
    (nextView: TakeoffDpgfComparisonView) => {
      const params = new URLSearchParams(searchParams.toString());
      if (nextView === "all") {
        params.delete("dpgfView");
      } else {
        params.set("dpgfView", nextView);
      }
      if (!params.get("view")) {
        params.set("view", "dpgf");
      }
      router.replace(`?${params.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const [items, setItems] = useState<ReviewItem[]>([]);
  // TI-682 lot D: one more each time a save changes a line's source page: the pages already in the estimate are read again.
  const [savedSourcePages, setSavedSourcePages] = useState(0);
  const [tables, setTables] = useState<TakeoffTable[]>([]);
  const [unmeasuredQuantities, setUnmeasuredQuantities] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [jobFileName, setJobFileName] = useState<string | null>(null);
  const [jobPlanSetId, setJobPlanSetId] = useState<string | null>(null);
  const [jobLevel, setJobLevel] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<string | null>(null);
  const [jobVersionNumber, setJobVersionNumber] = useState<number | null>(null);
  const [globalConfidence, setGlobalConfidence] = useState<number | null>(null);
  const [evidencePanelItemId, setEvidencePanelItemId] = useState<string | null>(null);
  const { compareCandidates, compareData, compareLoading, compareError } = useTakeoffReviewCompare({
    jobId, versionId, jobPlanSetId, jobFileName, compareWithJobId, compareThreshold,
  });
  const [applySelectionSubmitting, setApplySelectionSubmitting] = useState(false);
  const [applySelectionError, setApplySelectionError] = useState<string | null>(null);

  const [dpgfCompare, setDpgfCompare] = useState<
    | { mode: "detail"; data: TakeoffDpgfComparisonResponse }
    | { mode: "summary"; data: Awaited<ReturnType<typeof fetchTakeoffDpgfSummary>> }
    | null
  >(null);
  const dpgfCompareData = dpgfCompare?.data ?? null;
  const [readingDpgf, setDpgfCompareLoading] = useState(false);
  const [dpgfReadError, setDpgfCompareError] = useState<string | null>(null);
  const dpgfCompareLoading = versionId !== null && readingDpgf;
  const dpgfCompareError = versionId !== null ? dpgfReadError : null;
  // TI-721: the read in flight. A newer read aborts it, so the comparison shown is always the last one asked for.
  const dpgfCompareReadRef = useRef<AbortController | null>(null);

  const [assistedReviewedIds, setAssistedReviewedIds] = useState<Set<string>>(
    () => new Set()
  );
  const [assistedMarkedForReviewIds, setAssistedMarkedForReviewIds] = useState<
    Set<string>
  >(() => new Set());
  const assistedPreviousExcludedStateRef = useRef<Map<string, boolean> | null>(
    null
  );

  const [exclusionModalOpen, setExclusionModalOpen] = useState(false);
  const [exclusionTargetIds, setExclusionTargetIds] = useState<string[]>([]);

  const [applyWizardOpen, setApplyWizardOpen] = useState(false);

  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);

  useEffect(() => {
    let canceled = false;
    const abortController = new AbortController();
    async function load() {
      try {
        setLoading(true);
        setLoadError(null);

        const detail = await fetchTakeoffReview(jobId, { signal: abortController.signal });
        if (canceled) return;
        const allItems = detail.items.data;
        setJobFileName(detail.job.source_file_name);
        setJobPlanSetId(detail.job.plan_set_id ?? null);
        setJobLevel(detail.job.level);
        setJobStatus(detail.job.status);
        setJobVersionNumber(detail.job.version_number ?? null);
        setGlobalConfidence(detail.result?.confidence ?? null);
        setUnmeasuredQuantities(takeoffUnmeasuredQuantityMessages(detail.result?.warnings));

        const resultTables = detail.result?.tables;
        if (Array.isArray(resultTables)) {
          setTables(resultTables as TakeoffTable[]);
        }

        setItems(
          allItems.map((item) => ({
            ...item,
            _dirty: false,
            _saving: false,
            _error: null,
          }))
        );

        if (
          detail.job.level === "B" &&
          Array.isArray(resultTables) &&
          resultTables.length > 0 &&
          !viewParam
        ) {
          setActiveTab("tables");
        }
      } catch (err) {
        if (canceled || abortController.signal.aborted) return;
        setLoadError(
          isTakeoffApiError(err) ? err.message : "Impossible de charger les lignes."
        );
      } finally {
        if (!canceled) setLoading(false);
      }
    }
    load();
    return () => {
      canceled = true;
      abortController.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  const loadDpgfComparison = useCallback(
    async (mode: DpgfFetchMode) => {
      if (!versionId) return;
      dpgfCompareReadRef.current?.abort();
      const read = new AbortController();
      dpgfCompareReadRef.current = read;
      try {
        setDpgfCompareLoading(true);
        setDpgfCompareError(null);
        const query = { version_id: versionId, view: dpgfCompareView };
        const options = { signal: read.signal };
        const result = mode === "detail"
          ? { mode, data: await fetchAllTakeoffDpgfComparison(jobId, { ...query, page_size: DPGF_COMPARE_PAGE_SIZE }, options) } as const
          : { mode, data: await fetchTakeoffDpgfSummary(jobId, query, options) } as const;
        if (read.signal.aborted) return;
        setDpgfCompare(result);
      } catch (error) {
        if (read.signal.aborted) return;
        // A failed refresh keeps the comparison shown, and what is typed in it, under the error.
        setDpgfCompare((current) =>
          current?.mode === "detail" && current.data.view === dpgfCompareView ? current : null
        );
        setDpgfCompareError(
          isTakeoffApiError(error)
            ? error.message
            : "Impossible de charger la comparaison DPGF."
        );
      } finally {
        if (dpgfCompareReadRef.current === read) {
          dpgfCompareReadRef.current = null;
          setDpgfCompareLoading(false);
        }
      }
    },
    [dpgfCompareView, jobId, versionId]
  );

  useEffect(() => () => dpgfCompareReadRef.current?.abort(), [jobId, versionId]);

  // A reused screen must not display or reuse the previous job's or version's counters.
  if (dpgfCompare && (dpgfCompare.data.view !== dpgfCompareView ||
      dpgfCompare.data.job_id.toLowerCase() !== jobId.toLowerCase() ||
      dpgfCompare.data.version_id.toLowerCase() !== versionId?.toLowerCase())) {
    setDpgfCompare(null);
  }

  // Losing a summary on a failed detail read doesn't change the need for details. Depending on the
  // response object here would immediately fetch every page again on the same tab.
  const nextMode: DpgfFetchMode = activeTab === "dpgf" ? "detail" : "summary";
  const hasRequiredData =
    dpgfCompare?.data.view === dpgfCompareView &&
    (dpgfCompare.mode === "detail" || dpgfCompare.mode === nextMode);
  useEffect(() => {
    if (!hasRequiredData) void loadDpgfComparison(nextMode);
  }, [activeTab, currentReviewMode, hasRequiredData, loadDpgfComparison, nextMode]);

  /** The lines read again after a gesture made outside the list; those being edited or saved keep what is typed. */
  const readLinesAgain = useCallback(async () => {
    const detail = await fetchTakeoffReview(jobId);
    const fresh = new Map(detail.items.data.map((item) => [item.id, item]));
    setItems((previous) => previous.map((item) => item._dirty || item._saving ? item : { ...item, ...fresh.get(item.id) }));
  }, [jobId]);

  // TI-721: the comparison stays shown while it is read again, so the decision being typed in it is kept. Emptying it
  // showed the loading state in its place and started a second read beside this one.
  // A save can finish after navigation. Only refresh the same job and version,
  // using the filter now on screen, before cancelling any in-flight read.
  const activeRefresh = useRef<((job: string, version: string | null) => void) | null>(null);
  useLayoutEffect(() => {
    activeRefresh.current = (job, version) => {
      // Never replace an already editable comparison with a summary on a quick tab switch.
      if (job === jobId && version === versionId) void loadDpgfComparison("detail");
    };
    return () => { activeRefresh.current = null; };
  }, [jobId, versionId, loadDpgfComparison]);
  const refreshDpgfCompare = useCallback(() => {
    activeRefresh.current?.(jobId, versionId);
  }, [jobId, versionId]);
  // The DPGF tab shows every line of its view. Until they are read (only counters read, or nothing yet, as
  // on a view change before its read starts), it shows the loading state.
  const dpgfCompareDetail = dpgfCompare?.mode === "detail" ? dpgfCompare.data : null;

  const updateItemField = useCallback(
    (itemId: string, field: string, value: unknown) => {
      if (!canEdit) return;
      const selected = items.find((item) => item.id === itemId);
      // A failure V settles only with a coded reason (network, scale, printed area) is justified in the targeted review.
      if (field === "is_verified" && value === true && requiresAcceptanceReason(selected?.rule_results)) {
        if (items.some((item) => item._dirty || item._saving)) {
          toast.info({ title: "Enregistrez les modifications, puis ouvrez la revue ciblée pour justifier cette ligne." });
          return;
        }
        router.push(takeoffReviewHref({ projectId, jobId, versionId, targeted: true, line: itemId }));
        return;
      }
      // TI-686 D12: a quantity still to enter is entered with what it rests on, in the targeted review, which lists the
      // line; a bare edit here would leave it to enter. An entered line (which the targeted review no longer lists) is
      // edited here: the edit withdraws its entry, and the line is to enter again.
      if (field === "quantity" && selected && value !== selected.quantity
        && selected.rule_results?.some((result) => result.rule === "non_observable" && result.status === "fail")) {
        const message = "Une quantité à saisir se justifie dans la revue ciblée.";
        if (items.some((item) => item._dirty || item._saving)) {
          toast.info({ title: message, description: "Enregistrez les modifications, puis ouvrez-la." });
          return;
        }
        toast.info({ title: message });
        router.push(takeoffReviewHref({ projectId, jobId, versionId, targeted: true, line: itemId }));
        return;
      }
      setItems((prev) =>
        prev.map((item) => {
          if (item.id !== itemId) return item;
          // A validation includes an excluded line; it is sent once the inclusion is saved (validateReviewItem).
          return field === "is_verified" && value === true ? validateReviewItem(item, jobLevel === "C")
            : editReviewItem(item, { [field]: value });
        })
      );
    },
    [canEdit, items, jobLevel, projectId, router, jobId, versionId, toast]
  );

  // TI-664 L5c: PATCH answers carry the job's rule states; one that arrives after a later request's answer (autosave
  // and cherry-pick race) is older and leaves them as they are.
  const patchSequence = useRef({ sent: 0, applied: 0 });
  const nextPatchSequence = useCallback(() => {
    patchSequence.current.sent += 1;
    return patchSequence.current.sent;
  }, []);
  useEffect(() => {
    let controller: AbortController | undefined;
    const unsubscribe = listenForControlUpdates(jobId, () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      const sequence = patchSequence.current.sent;
      void fetchTakeoffReview(jobId, { signal }).then(detail => {
        if (signal.aborted || sequence !== patchSequence.current.sent) return;
        const fresh = new Map(detail.items.data.map(row => [row.id, row]));
        setItems(previous => previous.map(item => item._dirty || item._saving || item._error || !fresh.has(item.id)
          ? item : { ...item, ...fresh.get(item.id) }));
      }, () => {
        if (!signal.aborted) toast.error({ title: "Actualisez la revue pour voir la décision prise dans le suivi." });
      });
    });
    return () => { controller?.abort(); unsubscribe(); };
  }, [jobId, toast]);
  const applyPatchResults = useCallback(
    (response: TakeoffItemBatchPatchResponse, sequence: number, submitted?: Map<string, ReviewItem>) => {
      if (sequence < patchSequence.current.applied) return;
      const fresh = sequence > patchSequence.current.applied;
      if (fresh) patchSequence.current.applied = sequence;
      const resultByItemId = new Map(
        response.results.map((entry) => [entry.item_id, entry] as const)
      );
      if (response.results.some((result) => result.success && result.item && sourcePageSaved(result.item, submitted?.get(result.item_id)))) {
        setSavedSourcePages((count) => count + 1);
      }
      setItems((prev) =>
        withRuleStates(prev.map((item) => {
          const result = resultByItemId.get(item.id);
          if (!result) return item;

          if (result.success && result.item) {
            return afterReviewSave(result.item, submitted?.get(item.id), item);
          }

          return {
            ...item,
            _dirty: false,
            _saving: false,
            _error: result.error ?? "Erreur inconnue.",
          };
          // TI-664 L5c: the partners of the saved lines read again with them; a line still edited keeps its own.
        }), fresh ? response.rule_states : undefined, (item) => item._dirty || item._saving)
      );
      if (fresh && response.rule_states_refresh_required) {
        // Until the whole paginated refresh succeeds, no evaluated partner is displayed as settled.
        setItems((previous) => previous.map((item) => item.rules_evaluated_at ? { ...item, rules_stale: true } : item));
        void fetchTakeoffReview(jobId).then((detail) => {
          if (patchSequence.current.sent !== sequence) return;
          const byId = new Map(detail.items.data.map((item) => [item.id, item]));
          setItems((previous) => previous.map((item) => item._dirty || item._saving || !byId.has(item.id) ? item
            : { ...item, ...byId.get(item.id) }));
        }, () => { /* Stored results still block; the recovery action remains visible. */ });
      }
    },
    [jobId]
  );

  const performSave = useCallback(async () => {
    if (!canEdit || savingRef.current) return;

    const dirtyItems = items.filter((i) => i._dirty && !i._saving);
    if (dirtyItems.length === 0) return;

    savingRef.current = true;

    setItems((prev) =>
      prev.map((item) =>
        item._dirty ? { ...item, _saving: true } : item
      )
    );

    const submitted = new Map(dirtyItems.map((item) => [item.id, item]));
    const patchEntries: TakeoffItemPatchEntry[] = dirtyItems.map((item) => ({
      item_id: item.id, updated_at: item.updated_at, fields: reviewPatch(item),
    }));

    try {
      let failedCount = 0;
      let savedCount = 0;
      for (
        let index = 0;
        index < patchEntries.length;
        index += TAKEOFF_ITEM_PATCH_BATCH_MAX
      ) {
        const chunk = patchEntries.slice(index, index + TAKEOFF_ITEM_PATCH_BATCH_MAX);
        const sequence = nextPatchSequence();
        const response = await patchTakeoffItems(jobId, { items: chunk });
        failedCount += response.failed;
        savedCount += response.succeeded;
        applyPatchResults(response, sequence, submitted);
      }

      if (failedCount > 0) {
        toast.warning({
          title: `Échec de l’enregistrement de ${failedCount} ligne(s)`,
          description: "Vérifiez les lignes en erreur.",
        });
      } else if (savedCount > 0) {
        toast.success({
          title: "Sauvegarde automatique",
          durationMs: 2000,
        });
      }
    } catch (err) {
      setItems((prev) =>
        prev.map((item) =>
          item._saving
            ? {
                ...item,
                _dirty: false,
                _saving: false,
                _error: "Sauvegarde non confirmée. Rechargez la revue pour vérifier la valeur enregistrée.",
              }
            : item
        )
      );
      toast.error({
        title: "Erreur de sauvegarde",
        description: isTakeoffApiError(err) ? err.message : "Erreur inconnue.",
      });
    } finally {
      savingRef.current = false;
    }
  }, [applyPatchResults, canEdit, items, jobId, nextPatchSequence, toast]);

  const hasDirty = items.some((i) => i._dirty);
  useEffect(() => {
    if (!hasDirty || applySelectionSubmitting) return;
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = setTimeout(() => {
      performSave();
    }, AUTO_SAVE_DEBOUNCE_MS);

    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, [applySelectionSubmitting, hasDirty, performSave]);

  useEffect(() => {
    const validItemIds = new Set(items.map((item) => item.id));

    setAssistedReviewedIds((previousReviewedIds) => {
      const nextReviewedIds = new Set(
        Array.from(previousReviewedIds).filter((itemId) => validItemIds.has(itemId))
      );
      let changed = nextReviewedIds.size !== previousReviewedIds.size;

      if (assistedPreviousExcludedStateRef.current !== null) {
        for (const item of items) {
          if (
            !assistedPreviousExcludedStateRef.current.get(item.id) &&
            item.is_excluded &&
            !nextReviewedIds.has(item.id)
          ) {
            nextReviewedIds.add(item.id);
            changed = true;
          }
        }
      }

      assistedPreviousExcludedStateRef.current = new Map(
        items.map((item) => [item.id, item.is_excluded] as const)
      );

      return changed ? nextReviewedIds : previousReviewedIds;
    });

    setAssistedMarkedForReviewIds((previousMarkedIds) => {
      const nextMarkedIds = new Set(
        Array.from(previousMarkedIds).filter((itemId) => {
          if (!validItemIds.has(itemId)) return false;
          const item = items.find((candidate) => candidate.id === itemId);
          return item ? !item.is_excluded : false;
        })
      );

      return nextMarkedIds.size === previousMarkedIds.size
        ? previousMarkedIds
        : nextMarkedIds;
    });
  }, [items]);

  const handleExcludeItems = useCallback(
    (itemIds: string[]) => {
      if (!canEdit) return;
      const includedIds = itemIds.filter((id) => {
        const item = items.find((i) => i.id === id);
        return item && (!item.is_excluded || takeoffArrivalReview(item));
      });
      if (includedIds.length === 0) return;
      setExclusionTargetIds(includedIds);
      setExclusionModalOpen(true);
    },
    [canEdit, items]
  );

  const handleIncludeItems = useCallback(
    (itemIds: string[]) => {
      if (!canEdit) return;
      setItems((prev) =>
        prev.map((item) => {
          if (!itemIds.includes(item.id) || !item.is_excluded) return item;
          return editReviewItem(item, { is_excluded: false, exclusion_reason: null });
        })
      );
    },
    [canEdit]
  );

  const handleSyncToItems = useCallback(
    (itemIds: string[]) => {
      setActiveTab("items");
      toast.info({
        title: "Synchronisation des lignes",
        description: `${itemIds.length} ligne(s) mise(s) à jour dans la revue.`,
        durationMs: 2500,
      });
    },
    [setActiveTab, toast]
  );

  const handleOpenEvidencePanel = useCallback((itemId: string) => {
    setEvidencePanelItemId(itemId);
  }, []);

  const handleCloseEvidencePanel = useCallback(() => {
    setEvidencePanelItemId(null);
  }, []);

  const handleEvidenceNavigate = useCallback(
    (direction: "prev" | "next") => {
      if (!evidencePanelItemId) return;
      const currentIndex = items.findIndex((i) => i.id === evidencePanelItemId);
      if (currentIndex === -1) return;
      const nextIndex = direction === "prev" ? currentIndex - 1 : currentIndex + 1;
      if (nextIndex >= 0 && nextIndex < items.length) {
        setEvidencePanelItemId(items[nextIndex].id);
      }
    },
    [evidencePanelItemId, items]
  );

  const handleUpdateEvidence = useCallback(
    (itemId: string, evidence: string | null) => {
      updateItemField(itemId, "evidence", evidence);
    },
    [updateItemField]
  );

  const handleUpdateSourcePage = useCallback(
    (itemId: string, sourcePage: number | null) => {
      updateItemField(itemId, "source_page", sourcePage);
    },
    [updateItemField]
  );

  const handleMarkVerified = useCallback(
    (itemId: string) => {
      updateItemField(itemId, "is_verified", true);
    },
    [updateItemField]
  );

  const handleApplyDiffSelection = useCallback(
    async (selectedBaseItemIds: string[]) => {
      if (!canEdit || readsItemList) return;
      setApplySelectionError(null);

      const hasPendingSave = items.some((item) => item._dirty || item._saving);
      if (hasPendingSave || savingRef.current) {
        setApplySelectionError(
          "Finalisez d'abord les modifications en cours avant d'appliquer la sélection."
        );
        return;
      }

      const patchEntries = comparisonSelectionPatches(items, new Set(selectedBaseItemIds));

      if (patchEntries.length === 0) {
        toast.info({
          title: "Aucun changement à appliquer",
          description: "La sélection correspond déjà à l'état actuel de l'extraction.",
        });
        return;
      }

      const submitted = new Map(items.map((item) => [item.id, item]));
      savingRef.current = true;
      setApplySelectionSubmitting(true);
      try {
        let failedCount = 0;
        for (let index = 0; index < patchEntries.length; index += TAKEOFF_ITEM_PATCH_BATCH_MAX) {
          const chunk = patchEntries.slice(index, index + TAKEOFF_ITEM_PATCH_BATCH_MAX);
          const sequence = nextPatchSequence();
          const response = await patchTakeoffItems(jobId, { items: chunk });
          applyPatchResults(response, sequence, submitted);
          failedCount += response.failed;
        }

        if (failedCount > 0) {
          setApplySelectionError(
            `${failedCount} ligne(s) n'ont pas pu être mises à jour pendant la sélection.`
          );
          toast.warning({
            title: "Sélection partielle",
            description: "Certaines lignes n'ont pas pu être synchronisées.",
          });
        } else {
          toast.success({
            title: "Sélection appliquée",
            description: `${selectedBaseItemIds.length} ligne(s) gardée(s) pour l'envoi au tableau de chiffrage.`,
          });
        }
      } catch (error) {
        const message = isTakeoffApiError(error)
          ? error.message
          : "Impossible d'appliquer la sélection.";
        setApplySelectionError(message);
        toast.error({
          title: "Erreur de sélection",
          description: message,
        });
      } finally {
        savingRef.current = false;
        setApplySelectionSubmitting(false);
      }
    },
    [applyPatchResults, canEdit, items, jobId, nextPatchSequence, readsItemList, toast]
  );

  const handleExclusionConfirm = useCallback(
    (reason: string) => {
      setItems((prev) =>
        prev.map((item) => {
          if (!exclusionTargetIds.includes(item.id)) return item;
          return editReviewItem(item, { is_excluded: true, exclusion_reason: reason });
        })
      );
      setExclusionTargetIds([]);
    },
    [exclusionTargetIds]
  );

  const includedItems = useMemo(() => items.filter((i) => !i.is_excluded), [items]);
  const hasDirtyOrSaving = items.some((i) => i._dirty || i._saving);
  const hasSaveErrors = items.some((i) => i._error !== null);
  const hasBlockingAnomalies = includedItems.some(hasBlockingTakeoffAnomaly);
  // Every level (TI-664): the fixed rules block a line on any level, the existing reasons on level C.
  const guardResult = useMemo(() => {
    if (!jobLevel) return null;
    return checkApplyGuard(includedItems, lowConfidenceThreshold, { level: jobLevel });
  }, [includedItems, jobLevel, lowConfidenceThreshold]);
  const hasDpgfBlocks = hasBlockingTakeoffDpgfExceptions(
    dpgfCompareData?.summary ?? null
  );
  // Lot 2 M2: a takeoff of the affaire without a version has no DPGF reconciliation to wait for; its send's preview
  // refuses a destination that holds DPGF lines.
  const isDpgfValidationPending =
    versionId !== null && (dpgfCompareLoading || dpgfCompareData === null);
  const hasDpgfValidationError = dpgfCompareError !== null;
  const hasAlreadyBeenApplied = jobStatus === "applied";
  // TI-682 lot D: the pages of this takeoff another takeoff already brought into the estimate version shown here (a
  // warning, no decision), read again once it is applied here (the estimate then holds its lines) and after a saved
  // change of a line's source page. Exclusion needs no new read: the banner filters the pages by the lines on screen.
  const pagesInEstimate = useTakeoffJobPageContributions(jobId, versionId, { applied: hasAlreadyBeenApplied, revision: savedSourcePages });
  // Read only for a takeoff on a version: what its send compared that changed since (lot 3).
  const sendReview = useTakeoffReviewContext(jobId, items, versionId !== null);
  const [unsettled, setUnsettled] = useState(false);
  const readiness = takeoffApplyReadiness({
    pendingReview: !readsItemList && !versionId && (unsettled || items.some(item =>
      takeoffArrivalReview(item) || awaitsControl(item))),
    jobStatus,
    hasDestination: versionId !== null,
    canEdit,
    includedCount: includedItems.length,
    hasDirtyOrSaving,
    hasSaveErrors,
    hasBlockingAnomalies,
    dpgfPending: isDpgfValidationPending,
    dpgfError: hasDpgfValidationError,
    dpgfExceptions: hasDpgfBlocks,
    guardBlockedCount: guardResult?.blocked_items.length ?? 0,
    isAdmin,
  });
  // ---- Sent: the hook says it in a toast and lands in the estimate table; the review only records it.
  const handleApplied = useCallback(() => {
    setApplyWizardOpen(false);
    setJobStatus("applied");
  }, []);
  const {
    submitting: applySubmitting,
    error: applyError,
    errorGuard: applyErrorGuard,
    setError: setApplyError,
    confirm: handleApplyConfirm,
  } = useTakeoffApplyConfirm({ jobId, versionId, onApplied: handleApplied });

  // A plan read against the list of items is sent item by item (lot 4): today's send refuses it, so it is not offered.
  const reminder = jobLevel === "C" ? <QuestionsWaiting jobId={jobId} projectId={projectId} /> : null;
  const itemListSend = useItemListSend({ projectId, jobId, viewerKey, onSent: handleApplied,
    reminder: jobLevel === "C" ? <QuestionsWaiting jobId={jobId} projectId={projectId} postsHref={takeoffReviewHref({ projectId, jobId, versionId })} /> : null });
  useEffect(() => { if (itemListSend.itemList) setApplyWizardOpen(false); }, [itemListSend.itemList]);
  const handleOpenApplyWizard = useCallback(() => {
    if (itemListSend.itemList) { itemListSend.open(); return; }
    if (!readiness.canOpen) return;
    setApplyWizardOpen(true);
    setApplyError(null);
  }, [itemListSend, readiness.canOpen, setApplyError]);

  // TI-664 L5c: the lines the guard rejects or finds uncertain, settled one by one in the targeted review (affaire).
  // TI-697 D11: the targeted review also lists the lines excluded at arrival that still need an inclusion decision.
  const targetedReviewCount = (guardResult ? guardResult.blocked_items.length + guardResult.medium_items.length : 0)
    + items.filter(takeoffArrivalReview).length;
  const takeoffHref = readPlanReviewContext(projectId, jobId, new URLSearchParams(searchParams.toString()))?.returnHref
    ?? `/dashboard/affaires/${projectId}/takeoff`;
  const fileId = searchParams.get("planLu");
  const file = fileId && UUID_PATTERN.test(fileId) ? { id: fileId, name: searchParams.get("nomPlanLu") } : null;
  useEffect(() => {
    if (!loading && !loadError && !readsItemList) rememberReviewedPlan(viewerKey, projectId, jobId, fileId);
  }, [loading, loadError, readsItemList, viewerKey, projectId, jobId, fileId]);
  const visibleItems = file ? items.filter((item) => itemOnReadingFile(item, file)) : items;
  const targetedReviewHref = takeoffReviewHref({ projectId, jobId, versionId, targeted: true });

  // One frame for every state of the page: only the header and the body change, so the request's plans under the header
  // are mounted from the first paint and stay so (their own read runs beside the job's, and survives a failed one).
  return (
    <div className="animate-fade-in min-w-0">
      {loading || loadError ? null : itemListSend.element}
      <div>
        {loading ? <TakeoffReviewLoadingHeader takeoffHref={takeoffHref} projectId={projectId} projectName={projectName} />
          : loadError ? <TakeoffReviewErrorHeader takeoffHref={takeoffHref} projectId={projectId} projectName={projectName} message={loadError} />
          : <TakeoffReviewHeader
          takeoffHref={takeoffHref}
          projectId={projectId}
          projectName={projectName}
          fileName={file?.name ?? jobFileName}
          versionNumber={jobVersionNumber}
          status={jobStatus}
          level={jobLevel}
          tableCount={file ? 0 : tables.length}
          itemCount={visibleItems.length}
          // A reading of the list opens here only as its comparison, read only: another mode would render its old
          // editable review (the resolver sends those addresses to the table), so none is offered.
          modeSwitch={readsItemList || file ? null : <TakeoffReviewModeSwitch mode={currentReviewMode} onModeChange={setReviewMode} />}
          rulesRecovery={!file && (
            <TakeoffRulesRecovery jobId={jobId} items={items}
              beginRevision={nextPatchSequence}
              getRevision={() => patchSequence.current.sent}
              disabled={!canEdit || hasAlreadyBeenApplied || hasDirtyOrSaving}
              onRefreshed={(detail) => {
                patchSequence.current.applied = patchSequence.current.sent;
                const byId = new Map(detail.items.data.map((item) => [item.id, item]));
                setItems((previous) => previous.map((item) => item._dirty || item._saving || !byId.has(item.id) ? item
                  : { ...item, ...byId.get(item.id) }));
              }} />
          )}
          // Hidden while an edit is being saved: leaving would drop it.
          targetedReview={!file && targetedReviewHref && targetedReviewCount > 0 && !hasAlreadyBeenApplied && !hasDirtyOrSaving
            ? { href: targetedReviewHref, count: targetedReviewCount } : null}
        />}
        {plansNav}
      </div>

      {loading ? <TakeoffReviewLoadingBody /> : loadError ? null : <>

      <div
        id="takeoff-review-mode-panel"
        role="tabpanel"
        aria-labelledby={readsItemList || file ? undefined : `takeoff-review-mode-${currentReviewMode}-tab`}
        aria-label={file ? "Revue du plan sélectionné" : readsItemList ? TAKEOFF_REVIEW_TITLE : undefined}
        className="review-register"
      >
      {file && <p>Plan sélectionné · {file.name ?? "Document de la lecture"} · <Link className="underline" href={takeoffReviewHref({ projectId, jobId, versionId })}>Voir toute la lecture</Link></p>}
      {!file && <TakeoffPagesAlreadyInEstimateBanner read={pagesInEstimate} items={items} applied={hasAlreadyBeenApplied} posed
        jobHref={(earlier) => takeoffReviewHref({ projectId, jobId: earlier.id, versionId: earlier.estimate_version_id })} />}
      {/* Lot 3: a plan sent whose comparison changed since names the lines it sent, to review. */}
      {/* A shared notice, posée here like the rest of the review: its sign keeps the warning, not its ground. */}
      {!file && <TakeoffSendContextNotice context={sendReview.context?.send_context} items={items} className={POSED_NOTICE} />}

      {!versionId && <p className="text-sm text-muted-foreground">
        <strong>{TAKEOFF_CROSS_JOB_COMPARISON_LABEL}</strong>{" · "}{TAKEOFF_COMPARISON_DEFERRED} Les règles portent sur les mesures de ce métré.
      </p>}

      {jobLevel === "C" && <LazyTakeoffVectorViewer key={jobId} jobId={jobId} planSetId={jobPlanSetId} projectId={projectId} sourcePlanFileId={file?.id} sourceName={file?.name ?? undefined} attestedPlan={!versionId}
        questionsHref={takeoffReviewHref({ projectId, jobId, versionId, targeted: true, questions: true })}
        editDeductions={canEdit && jobStatus === "completed"} reviewQuery={searchParams.toString()} surfaceLabels={visibleItems}
        calibrationDisabled={hasDirtyOrSaving}
        onCalibrationSaved={canEdit && jobStatus === "completed" ? readLinesAgain : undefined}
        onRoomOutlineSaved={canEdit && jobStatus === "completed" ? async () => {
          const detail = await fetchTakeoffReview(jobId);
          setItems((previous) => {
            const byId = new Map(previous.map((item) => [item.id, item]));
            return detail.items.data.map((item) => {
              const existing = byId.get(item.id);
              if (existing && (existing._dirty || existing._saving)) return existing;
              return existing
                ? { ...existing, ...item }
                : { ...item, _dirty: false, _saving: false, _error: null };
            });
          });
        } : undefined} />}
      {!file && (readsItemList ? <TakeoffUnmeasuredQuantities messages={unmeasuredQuantities} items={items} />
        : <ReviewArbitrations key={"decisions-" + jobId} project={projectId} job={jobId} viewer={viewerKey}
          onPending={setUnsettled} messages={unmeasuredQuantities} items={items} editable={canEdit && jobStatus === "completed" && !hasDirtyOrSaving}
          onAdded={async () => {
            const detail = await fetchTakeoffReview(jobId);
            setItems(previous => {
              const known = new Set(previous.map(item => item.id));
              return [...previous, ...detail.items.data.filter(item => !known.has(item.id)).map(item =>
                ({ ...item, _dirty: false, _saving: false, _error: null }))];
            });
          }} />)}
      {jobLevel === "C" && !file && (
        <ConfidenceHeader globalConfidence={globalConfidence} items={items} />
      )}

      {!file && currentReviewMode === "assisted" ? (
        <AssistedReviewPanel
          items={items}
          readOnly={!canEdit}
          reviewedIds={assistedReviewedIds}
          markedForReviewIds={assistedMarkedForReviewIds}
          onReviewedIdsChange={setAssistedReviewedIds}
          onMarkedForReviewIdsChange={setAssistedMarkedForReviewIds}
          onExcludeItems={handleExcludeItems}
          onIncludeItems={handleIncludeItems}
          onApplyClick={handleOpenApplyWizard}
          readiness={readiness}
        />
      ) : file || currentReviewMode === "validation" ? (
        <LazyValidationReviewPanel
          items={visibleItems}
          dpgfSummary={file ? null : dpgfCompareData?.summary ?? null}
          dpgfLoading={dpgfCompareLoading}
          dpgfError={dpgfCompareError}
          hasDirtyOrSaving={hasDirtyOrSaving}
          hasSaveErrors={hasSaveErrors}
          requiresLocalizedProof={jobLevel === "C"}
          onOpenEvidencePanel={handleOpenEvidencePanel}
          onVerifyItem={canEdit ? handleMarkVerified : undefined}
          onExcludeItem={canEdit ? (itemId) => handleExcludeItems([itemId]) : undefined}
          onIncludeItem={canEdit ? (itemId) => handleIncludeItems([itemId]) : undefined}
          onOpenDpgfExceptions={!file && versionId ? openDpgfExceptions : undefined}
          onOpenDetailedReview={file ? undefined : () => openProductionReview("items")}
          readiness={file ? undefined : readiness}
          onOpenApplyWizard={file ? undefined : handleOpenApplyWizard}
        />
      ) : (
        <LazyTakeoffReviewExpert
          items={items}
          tables={tables}
          jobLevel={jobLevel}
          confidenceThreshold={lowConfidenceThreshold}
          activeTab={activeTab}
          onSetActiveTab={setActiveTab}
          hasDestination={versionId !== null}
          readOnly={!canEdit}
          compareCandidates={compareCandidates}
          compareWithJobId={compareWithJobId}
          compareThreshold={compareThreshold}
          compareData={compareData}
          compareLoading={compareLoading}
          compareError={compareError}
          onSetCompareWithJobId={setCompareWithJobId}
          onSetCompareThreshold={setCompareThreshold}
          onApplyDiffSelection={handleApplyDiffSelection}
          compareReadOnlyNote={readsItemList ? (
            <p role="note" aria-label="Comparaison d’une analyse lue contre la liste des postes">
              Cette analyse a été lue contre la liste des postes : sa comparaison se consulte sans rien modifier. Corrigez ses
              lignes dans{" "}
              <Link className="underline" href={takeoffReviewHref({ projectId, jobId, versionId, targeted: true })}>la revue ciblée</Link>
              {" "}et décidez de ses postes dans{" "}
              <Link className="underline" href={`/dashboard/affaires/${projectId}/takeoff`}>le tableau des postes</Link>.
            </p>
          ) : undefined}
          applySelectionSubmitting={applySelectionSubmitting}
          applySelectionError={applySelectionError}
          dpgfCompareData={dpgfCompareDetail}
          dpgfCompareView={dpgfCompareView}
          dpgfCompareLoading={versionId !== null && (dpgfCompareLoading || (dpgfCompareDetail === null && dpgfCompareError === null))}
          dpgfCompareError={dpgfCompareError}
          onSetDpgfCompareView={setDpgfCompareView}
          onRefreshDpgfCompare={refreshDpgfCompare}
          onUpdateItem={updateItemField}
          onExcludeItems={handleExcludeItems}
          onIncludeItems={handleIncludeItems}
          onSyncToItems={handleSyncToItems}
          onOpenEvidencePanel={handleOpenEvidencePanel}
        />
      )}

      {/* ---- Apply readiness bar (production mode only, others have built-in bars) ---- */}
      {!file && currentReviewMode === "production" ? (
        <TakeoffApplyReadinessBar
          readiness={readiness}
          includedCount={includedItems.length}
          onOpenApplyWizard={handleOpenApplyWizard}
        />
      ) : null}
      </div>

      {exclusionModalOpen ? <ExclusionReasonDialog
        open
        onOpenChange={setExclusionModalOpen}
        count={exclusionTargetIds.length}
        onConfirm={handleExclusionConfirm}
      /> : null}

      {applyWizardOpen && versionId ? <TakeoffApplyWizard
        open={applyWizardOpen}
        jobId={jobId}
        versionId={versionId}
        targetVersionLabel={
          jobVersionNumber !== null ? `V${jobVersionNumber}` : null
        }
        includedCount={includedItems.length}
        isSubmitting={applySubmitting}
        submitError={applyError}
        submitErrorGuard={applyErrorGuard}
        onOpenChange={setApplyWizardOpen}
        onConfirm={handleApplyConfirm}
        items={items}
        sourceFileName={jobFileName}
        jobLevel={jobLevel}
        confidenceThreshold={lowConfidenceThreshold}
        isAdmin={isAdmin}
        onReturnToReview={() => setApplyWizardOpen(false)}
        targetedReviewHref={targetedReviewHref}
        onOpenDpgfReview={() => openProductionReview("dpgf")}
        reminder={reminder}
      /> : null}

      {applyWizardOpen && !versionId ? <TakeoffSendDialog open={applyWizardOpen} jobId={jobId} isAdmin={isAdmin} jobLevel={jobLevel}
        targetedReviewHref={targetedReviewHref} onOpenChange={setApplyWizardOpen} onSent={handleApplied} reminder={reminder}
        onLinesChanged={() => void readLinesAgain().catch(() => setItems((previous) => previous.map((item) => item.rules_evaluated_at ? { ...item, rules_stale: true } : item)))} /> : null}

      {evidencePanelItemId != null && (() => {
        const panelItem = items.find((i) => i.id === evidencePanelItemId);
        if (!panelItem) return null;
        const panelIndex = items.findIndex((i) => i.id === evidencePanelItemId);
        return (
          <EvidencePanel
            key={panelItem.id}
            item={panelItem}
            readOnly={!canEdit}
            itemIndex={panelIndex}
            totalItems={items.length}
            onClose={handleCloseEvidencePanel}
            onNavigate={handleEvidenceNavigate}
            onUpdateEvidence={handleUpdateEvidence}
            onUpdateSourcePage={handleUpdateSourcePage}
            onMarkVerified={handleMarkVerified}
            requiresLocalizedProof={jobLevel === "C"}
          />
        );
      })()}
      </>}
    </div>
  );
}
