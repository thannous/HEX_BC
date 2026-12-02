"use client";

import { useItemListSend } from "@/components/takeoff/item-send/useItemListSend";
import { TakeoffUnmeasuredQuantities, takeoffUnmeasuredQuantityMessages } from "@/components/takeoff/review/TakeoffUnmeasuredQuantities";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { ProductionRibbon, ProductionRibbonHeader } from "@/components/dashboard/ProductionRibbon";
import { LoadingState } from "@/components/layout/loading-state";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { useToast } from "@/components/feedback/toast-provider";
import { useUserContext } from "@/lib/auth/user-context";
import { ConfidenceHeader } from "@/components/takeoff/ConfidenceHeader";
import { requiresAcceptanceReason } from "@/lib/takeoff/rules/verification";
import { TakeoffRulesRecovery } from "@/components/takeoff/review/TakeoffRulesRecovery";
import { TakeoffPagesAlreadyInEstimateBanner, useTakeoffJobPageContributions } from "@/components/takeoff/review/TakeoffPagesAlreadyInEstimate";
import { TakeoffSendContextNotice } from "@/components/takeoff/review/TakeoffSendContextNotice";
import { useTakeoffReviewContext } from "@/components/takeoff/review/TakeoffReviewPolicyPanel";
import { afterReviewSave, editReviewItem, reviewPatch, sourcePageSaved, type ReviewItem } from "@/lib/takeoff/review-item-edits";
import {
  TakeoffReviewModeSwitch,
  type ReviewMode,
} from "@/components/takeoff/review/TakeoffReviewModeSwitch";
import {
  TakeoffApplyReadinessBar,
  TakeoffReviewErrorState,
  TakeoffReviewLoadingState,
} from "@/components/takeoff/review/TakeoffReviewChrome";
import { TAKEOFF_COMPARISON_DEFERRED, TAKEOFF_CROSS_JOB_COMPARISON_LABEL, takeoffApplyReadiness } from "@/lib/takeoff/apply-readiness";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { takeoffReviewActiveTab, takeoffReviewMode } from "@/lib/takeoff/review-view";
import {
  getStatusCss,
  getStatusLabel,
} from "@/components/takeoff/takeoff-job-list-shared";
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
  fetchTakeoffDpgfComparison,
  fetchAllTakeoffDpgfComparison,
  fetchTakeoffJobCompare,
  fetchTakeoffJob,
  fetchTakeoffJobWithAllItems,
  isTakeoffApiError,
  listTakeoffJobs,
  patchTakeoffItems,
} from "@/lib/takeoff/client";
import { takeoffCompareDocumentKey } from "@/lib/takeoff/compare-document";
import { hasBlockingTakeoffDpgfExceptions } from "@/lib/takeoff/dpgf-review-guards";
import { withRuleStates } from "@/lib/takeoff/rules/rule-states";
import { checkApplyGuard, hasBlockingTakeoffAnomaly } from "@/lib/takeoff/guards";
import { comparisonSelectionPatches } from "@/lib/takeoff/comparison-selection";
import { useAssistantScreen } from "@/components/assistant/dock-context";
import { isUndecidedHypothesis } from "@/lib/takeoff/hypothesis";
import type {
  TakeoffDpgfComparisonResponse,
  TakeoffDpgfComparisonView,
  TakeoffItemBatchPatchResponse,
  TakeoffItemPatchEntry,
  TakeoffJobCompareResponse,
  TakeoffJobItem,
  TakeoffJobSummary,
  TakeoffTable,
} from "@/lib/takeoff/types";
import { getBusinessLevelLabel } from "@/lib/takeoff/job-list-labels";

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
};

type ViewTab = "tables" | "items" | "compare" | "dpgf";
type DpgfFetchMode = "summary" | "detail";

const AUTO_SAVE_DEBOUNCE_MS = 500;
const REVIEW_ITEMS_PAGE_SIZE = 200;
const DPGF_COMPARE_PAGE_SIZE = 200;
const DEFAULT_COMPARE_THRESHOLD = 0.8;
const TAKEOFF_ITEM_PATCH_BATCH_MAX = 100;
const TAKEOFF_JOBS_LIST_PAGE_MAX = 100;

export default function TakeoffReviewPage({
  jobId,
  versionId,
  canEdit = true,
  projectId,
  readsItemList = false,
  viewerKey = "",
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
  const [compareCandidates, setCompareCandidates] = useState<TakeoffJobSummary[]>([]);
  const [compareData, setCompareData] = useState<TakeoffJobCompareResponse | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);
  const [applySelectionSubmitting, setApplySelectionSubmitting] = useState(false);
  const [applySelectionError, setApplySelectionError] = useState<string | null>(null);

  const [dpgfCompare, setDpgfCompare] = useState<{
    data: TakeoffDpgfComparisonResponse;
    mode: DpgfFetchMode;
  } | null>(null);
  const dpgfCompareData = dpgfCompare?.data ?? null;
  const [dpgfCompareLoading, setDpgfCompareLoading] = useState(false);
  const [dpgfCompareError, setDpgfCompareError] = useState<string | null>(null);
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

        const firstPage = await fetchTakeoffJob(jobId, {
          signal: abortController.signal,
          itemsLimit: REVIEW_ITEMS_PAGE_SIZE,
          itemsOffset: 0,
        });
        if (canceled) return;

        const allItems: TakeoffJobItem[] = [...firstPage.items.data];
        const totalItems = firstPage.items.pagination.total;
        let nextOffset =
          firstPage.items.pagination.offset + firstPage.items.data.length;

        while (allItems.length < totalItems) {
          const page = await fetchTakeoffJob(jobId, {
            signal: abortController.signal,
            itemsLimit: REVIEW_ITEMS_PAGE_SIZE,
            itemsOffset: nextOffset,
          });
          if (canceled) return;
          if (page.items.data.length === 0) {
            break;
          }
          allItems.push(...page.items.data);
          nextOffset += page.items.data.length;
        }

        setJobFileName(firstPage.job.source_file_name);
        setJobPlanSetId(firstPage.job.plan_set_id ?? null);
        setJobLevel(firstPage.job.level);
        setJobStatus(firstPage.job.status);
        setJobVersionNumber(firstPage.job.version_number ?? null);
        setGlobalConfidence(firstPage.result?.confidence ?? null);
        setUnmeasuredQuantities(takeoffUnmeasuredQuantityMessages(firstPage.result?.warnings));

        const resultTables = firstPage.result?.tables;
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
          firstPage.job.level === "B" &&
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

  // ---- Compare candidates (same estimate version + same source file)
  useEffect(() => {
    let canceled = false;
    const abortController = new AbortController();

    async function loadCompareCandidates() {
      if (!versionId) return;
      const documentKey = takeoffCompareDocumentKey({
        plan_set_id: jobPlanSetId,
        source_file_name: jobFileName,
      });
      if (!documentKey) {
        setCompareCandidates([]);
        return;
      }

      try {
        const jobs: TakeoffJobSummary[] = [];
        let nextOffset = 0;
        let total = Number.POSITIVE_INFINITY;

        while (nextOffset < total) {
          const response = await listTakeoffJobs(
            {
              estimate_version_id: versionId,
              limit: TAKEOFF_JOBS_LIST_PAGE_MAX,
              offset: nextOffset,
            },
            { signal: abortController.signal }
          );
          if (canceled) return;

          jobs.push(...response.jobs);
          total = response.pagination.total;

          if (response.jobs.length === 0) {
            break;
          }
          nextOffset += response.jobs.length;
        }

        const filteredCandidates = jobs.filter((job) => {
          if (job.id === jobId) return false;
          if (job.status !== "completed" && job.status !== "applied") return false;
          return takeoffCompareDocumentKey(job) === documentKey;
        });

        setCompareCandidates(filteredCandidates);
      } catch {
        if (!canceled && !abortController.signal.aborted) {
          setCompareCandidates([]);
        }
      }
    }

    loadCompareCandidates();

    return () => {
      canceled = true;
      abortController.abort();
    };
  }, [jobFileName, jobPlanSetId, jobId, versionId]);

  useEffect(() => {
    if (!compareWithJobId) {
      setCompareLoading(false);
      setCompareError(null);
      setCompareData(null);
      return;
    }

    let canceled = false;
    const abortController = new AbortController();

    async function loadCompare() {
      try {
        setCompareLoading(true);
        setCompareError(null);

        const response = await fetchTakeoffJobCompare(jobId, {
          withJobId: compareWithJobId!,
          threshold: compareThreshold,
          signal: abortController.signal,
        });

        if (canceled) return;
        setCompareData(response);
      } catch (error) {
        if (canceled || abortController.signal.aborted) return;
        setCompareData(null);
        setCompareError(
          isTakeoffApiError(error)
            ? error.message
            : "Impossible de comparer les deux extractions."
        );
      } finally {
        if (!canceled) {
          setCompareLoading(false);
        }
      }
    }

    loadCompare();

    return () => {
      canceled = true;
      abortController.abort();
    };
  }, [compareThreshold, compareWithJobId, jobId]);

  const loadDpgfComparison = useCallback(
    async (mode: DpgfFetchMode) => {
      if (!versionId) return;
      dpgfCompareReadRef.current?.abort();
      const read = new AbortController();
      dpgfCompareReadRef.current = read;
      try {
        setDpgfCompareLoading(true);
        setDpgfCompareError(null);
        const response =
          mode === "detail"
            ? await fetchAllTakeoffDpgfComparison(
                jobId,
                {
                  version_id: versionId,
                  page_size: DPGF_COMPARE_PAGE_SIZE,
                  view: dpgfCompareView,
                },
                { signal: read.signal }
              )
            : await fetchTakeoffDpgfComparison(
                jobId,
                {
                  version_id: versionId,
                  page_size: 1,
                  view: dpgfCompareView,
                },
                { signal: read.signal }
              );
        if (read.signal.aborted) return;
        setDpgfCompare({ data: response, mode });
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

  useEffect(() => () => dpgfCompareReadRef.current?.abort(), []);

  // The comparison of another view is dropped while rendering, so the read below starts once for the new view.
  if (dpgfCompare && dpgfCompare.data.view !== dpgfCompareView) {
    setDpgfCompare(null);
  }

  useEffect(() => {
    const nextMode: DpgfFetchMode = activeTab === "dpgf" ? "detail" : "summary";
    const hasRequiredData =
      dpgfCompare?.data.view === dpgfCompareView &&
      (dpgfCompare.mode === "detail" || dpgfCompare.mode === nextMode);

    if (hasRequiredData) {
      return;
    }

    void loadDpgfComparison(nextMode);
  }, [activeTab, currentReviewMode, dpgfCompare, dpgfCompareView, loadDpgfComparison]);

  // TI-721: the comparison stays shown while it is read again, so the decision being typed in it is kept. Emptying it
  // showed the loading state in its place and started a second read beside this one.
  const refreshDpgfCompare = useCallback(() => {
    void loadDpgfComparison("detail");
  }, [loadDpgfComparison]);
  // The DPGF tab shows every line of its view. Until they are read (only the one-line summary read, or nothing yet, as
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
          return editReviewItem(item, { [field]: value });
        })
      );
    },
    [canEdit, items, projectId, router, jobId, versionId, toast]
  );

  // TI-664 L5c: PATCH answers carry the job's rule states; one that arrives after a later request's answer (autosave
  // and cherry-pick race) is older and leaves them as they are.
  const patchSequence = useRef({ sent: 0, applied: 0 });
  const nextPatchSequence = useCallback(() => {
    patchSequence.current.sent += 1;
    return patchSequence.current.sent;
  }, []);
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
        void fetchTakeoffJobWithAllItems(jobId).then((detail) => {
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
        return item && !item.is_excluded;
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
  const readiness = takeoffApplyReadiness({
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
  const itemListSend = useItemListSend({ projectId, jobId, viewerKey, onSent: handleApplied });
  useEffect(() => { if (itemListSend.itemList) setApplyWizardOpen(false); }, [itemListSend.itemList]);
  const handleOpenApplyWizard = useCallback(() => {
    if (itemListSend.itemList) { itemListSend.open(); return; }
    if (!readiness.canOpen) return;
    setApplyWizardOpen(true);
    setApplyError(null);
  }, [itemListSend, readiness.canOpen, setApplyError]);

  const reviewTitle = "Revue des exceptions & preuves";
  const backHref = `/dashboard/affaires/${projectId}/takeoff`;
  const backLabel = "Métrés de l’affaire";
  // TI-664 L5c: the lines the guard rejects or finds uncertain, settled one by one in the targeted review (affaire).
  // TI-682 D11: the hypotheses that arrived excluded are decided there too; a takeoff asked as an estimate has no
  // other line to review.
  const targetedReviewCount = (guardResult ? guardResult.blocked_items.length + guardResult.medium_items.length : 0)
    + items.filter(isUndecidedHypothesis).length;
  const targetedReviewHref = takeoffReviewHref({ projectId, jobId, versionId, targeted: true });

  if (loading) {
    return <TakeoffReviewLoadingState title={reviewTitle} />;
  }

  if (loadError) {
    return (
      <TakeoffReviewErrorState
        title={reviewTitle}
        message={loadError}
        backHref={backHref}
        backLabel={backLabel}
      />
    );
  }

  return (
    <div className="animate-fade-in space-y-4">
      {itemListSend.element}
      <ProductionRibbon
        ariaLabel="Ruban métier de la revue de métrés"
        testId="takeoff-review-production-ribbon"
      >
        <ProductionRibbonHeader
          breadcrumbs={[
            { label: "Affaires", href: "/dashboard/affaires" },
            { label: "Métrés", href: backHref },
            { label: jobVersionNumber !== null ? `V${jobVersionNumber} · Revue` : "Revue" },
          ]}
          title={reviewTitle}
          description={
            <>
              {jobFileName ?? "Extraction"} · {tables.length} table
              {tables.length > 1 ? "s" : ""} · {items.length} élément
              {items.length > 1 ? "s" : ""}
            </>
          }
          actions={
            <>
              <TakeoffRulesRecovery jobId={jobId} pending={items.some((item) => item.rules_stale)}
                beginRevision={nextPatchSequence}
                getRevision={() => patchSequence.current.sent}
                disabled={!canEdit || hasAlreadyBeenApplied || hasDirtyOrSaving}
                onRefreshed={(detail) => {
                  patchSequence.current.applied = patchSequence.current.sent;
                  const byId = new Map(detail.items.data.map((item) => [item.id, item]));
                  setItems((previous) => previous.map((item) => item._dirty || item._saving || !byId.has(item.id) ? item
                    : { ...item, ...byId.get(item.id) }));
                }} />
              {jobStatus ? (
                <span className={`status-badge ${getStatusCss(jobStatus)}`}>
                  {getStatusLabel(jobStatus)}
                </span>
              ) : null}
              {jobLevel ? (
                <Badge variant="neutral" size="sm">
                  {getBusinessLevelLabel(jobLevel)}
                </Badge>
              ) : null}
              {/* Hidden while an edit is being saved: leaving would drop it. */}
              {targetedReviewHref && targetedReviewCount > 0 && !hasAlreadyBeenApplied && !hasDirtyOrSaving ? (
                <Link
                  href={targetedReviewHref}
                  className={buttonVariants({ variant: "secondary" })}
                >
                  Revue ciblée · {targetedReviewCount} ligne{targetedReviewCount > 1 ? "s" : ""}
                </Link>
              ) : null}
              <Link
                href={backHref}
                className={buttonVariants({ variant: "outline" })}
              >
                {backLabel}
              </Link>
            </>
          }
        />
        {/* A reading of the list opens here only as its comparison, read only: another mode would render its old
            editable review (the resolver sends those addresses to the table), so none is offered. */}
        {readsItemList ? null : (
          <TakeoffReviewModeSwitch
            mode={currentReviewMode}
            onModeChange={setReviewMode}
          />
        )}
      </ProductionRibbon>

      <div
        id="takeoff-review-mode-panel"
        role="tabpanel"
        aria-labelledby={`takeoff-review-mode-${currentReviewMode}-tab`}
        className="space-y-4"
      >
      <TakeoffPagesAlreadyInEstimateBanner read={pagesInEstimate} items={items} applied={hasAlreadyBeenApplied}
        jobHref={(earlier) => takeoffReviewHref({ projectId, jobId: earlier.id, versionId: earlier.estimate_version_id })} />
      {/* Lot 3: a plan sent whose comparison changed since names the lines it sent, to review. */}
      <TakeoffSendContextNotice context={sendReview.context?.send_context} items={items} />

      {!versionId && <p className="text-sm text-muted-foreground">
        <strong>{TAKEOFF_CROSS_JOB_COMPARISON_LABEL}</strong>{" · "}{TAKEOFF_COMPARISON_DEFERRED} Les règles portent sur les mesures de ce métré.
      </p>}

      {jobLevel === "C" && <LazyTakeoffVectorViewer key={jobId} jobId={jobId} planSetId={jobPlanSetId} attestedPlan={!versionId}
        editDeductions={canEdit && jobStatus === "completed"} reviewQuery={searchParams.toString()} surfaceLabels={items}
        calibrationDisabled={hasDirtyOrSaving}
        onCalibrationSaved={canEdit && jobStatus === "completed" ? async () => {
          const detail = await fetchTakeoffJobWithAllItems(jobId);
          const fresh = new Map(detail.items.data.map(item => [item.id, item]));
          setItems(previous => previous.map(item => item._dirty || item._saving ? item : { ...item, ...fresh.get(item.id) }));
        } : undefined} />}
      <TakeoffUnmeasuredQuantities messages={unmeasuredQuantities} />
      {jobLevel === "C" && (
        <ConfidenceHeader globalConfidence={globalConfidence} items={items} />
      )}

      {currentReviewMode === "assisted" ? (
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
      ) : currentReviewMode === "validation" ? (
        <LazyValidationReviewPanel
          items={items}
          dpgfSummary={dpgfCompareData?.summary ?? null}
          dpgfLoading={dpgfCompareLoading}
          dpgfError={dpgfCompareError}
          hasDirtyOrSaving={hasDirtyOrSaving}
          hasSaveErrors={hasSaveErrors}
          requiresLocalizedProof={jobLevel === "C"}
          onOpenEvidencePanel={handleOpenEvidencePanel}
          onVerifyItem={canEdit ? handleMarkVerified : undefined}
          onExcludeItem={canEdit ? (itemId) => handleExcludeItems([itemId]) : undefined}
          onIncludeItem={canEdit ? (itemId) => handleIncludeItems([itemId]) : undefined}
          onOpenDpgfExceptions={versionId ? openDpgfExceptions : undefined}
          onOpenDetailedReview={() => openProductionReview("items")}
          readiness={readiness}
          onOpenApplyWizard={handleOpenApplyWizard}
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
          dpgfCompareLoading={dpgfCompareLoading || (dpgfCompareDetail === null && dpgfCompareError === null)}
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
      {currentReviewMode === "production" ? (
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
      /> : null}

      {applyWizardOpen && !versionId ? <TakeoffSendDialog open={applyWizardOpen} jobId={jobId} isAdmin={isAdmin} jobLevel={jobLevel}
        targetedReviewHref={targetedReviewHref} onOpenChange={setApplyWizardOpen} onSent={handleApplied} /> : null}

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
    </div>
  );
}
