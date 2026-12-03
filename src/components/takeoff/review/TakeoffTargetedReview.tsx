"use client";

import type { QuantityReductionTarget } from "@/lib/takeoff/quantity-reductions";
import { useItemListSend } from "@/components/takeoff/item-send/useItemListSend";
import { TakeoffUnmeasuredQuantities, takeoffUnmeasuredQuantityMessages } from "@/components/takeoff/review/TakeoffUnmeasuredQuantities";

import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { isUnselectedVectorReading } from "@/lib/takeoff/vectors/alternatives";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Target } from "lucide-react";

import { LoadingState } from "@/components/layout/loading-state";
import { QuantityEntryDialog, quantityText } from "@/components/takeoff/review/QuantityEntryDialog";
import { TakeoffPageSurfaceBases } from "@/components/takeoff/review/TakeoffPageSurfaceBases";
import { TakeoffReviewPolicyPanel, importantReviewItemIds, useTakeoffReviewContext } from "@/components/takeoff/review/TakeoffReviewPolicyPanel";
import { SEND_CONTEXT_CHANGED_LABEL, TakeoffSendContextNotice, sendContextChangedItemIds } from "@/components/takeoff/review/TakeoffSendContextNotice";
import { TargetedReviewBulkInclude, type IncludeReviewResult } from "@/components/takeoff/review/TargetedReviewBulkInclude";
import { TargetedReviewFilterBar } from "@/components/takeoff/review/TargetedReviewFilters";
import { TakeoffPagesAlreadyInEstimateBanner, useTakeoffJobPageContributions } from "@/components/takeoff/review/TakeoffPagesAlreadyInEstimate";
import { TargetedReviewUnit } from "@/components/takeoff/review/TargetedReviewUnit";
import { TakeoffRulesRecovery } from "@/components/takeoff/review/TakeoffRulesRecovery";
import { VerificationJustificationDialog } from "@/components/takeoff/review/VerificationJustificationDialog";
import { acceptanceReasonRule, requiresAcceptanceReason } from "@/lib/takeoff/rules/verification";
import { ExclusionReasonDialog } from "@/components/takeoff/review/ExclusionReasonDialog";
import { TAKEOFF_COMPARISON_DEFERRED, TAKEOFF_CROSS_JOB_COMPARISON_LABEL } from "@/lib/takeoff/apply-readiness";
import { useTakeoffApplyConfirm, useTakeoffLowConfidenceThreshold } from "@/components/takeoff/review/useTakeoffReviewSupport";
import useSWR from "swr";
import { fetchMeasureReview } from "@/lib/takeoff/item-table-client";
import { takeoffItemDetailHref, takeoffReviewHref } from "@/lib/takeoff/review-href";
import type { TakeoffApplyWizardSubmitPayload } from "@/components/takeoff/TakeoffApplyWizard";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/feedback/toast-provider";
import { useUserContext } from "@/lib/auth/user-context";
import { fetchTakeoffDpgfComparison, fetchTakeoffJobWithAllItems, isTakeoffApiError, patchTakeoffItems, saveTakeoffPageBasis } from "@/lib/takeoff/client";
import { hasBlockingTakeoffDpgfExceptions } from "@/lib/takeoff/dpgf-review-guards";
import { quantityEntryLabel } from "@/lib/takeoff/quantity-entry";
import { requiresEquippedSurface } from "@/lib/takeoff/quantity-policy";
import type { PageSurfaceBasis } from "@/lib/takeoff/page-surface-basis";
import { APPLY_GUARD_REASON_LABELS, hasBlockingTakeoffAnomaly } from "@/lib/takeoff/guards";
import { lineConfidence } from "@/lib/takeoff/quantity-review-policy";
import type { DetailScaleWarning } from "@/lib/takeoff/review-context-contracts";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { TAKEOFF_RULE_LABELS, ZONE_OVERLAP_DIFFERENCE_LABELS } from "@/lib/takeoff/rules/labels";
import { withRuleStates } from "@/lib/takeoff/rules/rule-states";
import { takeoffPreparationSchema } from "@/lib/takeoff/preparation";
import {
  LOT_VALUE_PREFIX,
  TARGETED_REVIEW_CATEGORY_LABELS,
  filterTargetedReview,
  readTargetedReviewFilters,
  takeoffPricingIndex,
  targetedReviewFacts,
  writeTargetedReviewFilters,
  type TargetedReviewFilters,
} from "@/lib/takeoff/targeted-review-filters";
import {
  acceptanceOf,
  duplicateExclusionReason,
  targetedReviewLines,
  zoneCoverageGuidance,
  zoneOverlapGuidance,
  type TargetedReviewLine,
  type ZoneOverlapGuidance,
} from "@/lib/takeoff/targeted-review";
import { TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS, isUndecidedHypothesis, takeoffHypothesisCause } from "@/lib/takeoff/hypothesis";
import { exclusionReasonText } from "@/lib/takeoff/comparison-selection";
import { TAKEOFF_ITEM_BATCH_MAX, type TakeoffItemBulkSelection, type TakeoffItemPatchField, type TakeoffJobDetailResponse,
  type TakeoffJobItem } from "@/lib/takeoff/types";
import { cn } from "@/lib/utils";
import { asRecord } from "@/lib/value-guards";

// Targeted review of a takeoff job (TI-664 step 4), a « tool » screen (TI-658 « Mise en page outil »): only the lines
// the apply guard rejects or finds uncertain (lib/takeoff/targeted-review.ts), one decision at a time, each saved at
// once and read back with the rule state of its partners (PATCH rule_states). Left: the lines and their filters
// (TI-701, D13: the view, « Gros montants », « Hypothèses », « Non chiffré », network or lot, level or zone, plan and
// revision; kept in the address), the application at the bottom. Centre: the plan and its vector reading (TI-662), the line in
// focus. Right: its reasons, the Z1/Z2 duplicate (length counted twice, the other zone's line) and its decisions:
// exclude (E, with a reason), correct (direct entry or F2), accept (V), enter a quantity the plan cannot show (with
// what it rests on, TI-686 D12: QuantityEntryDialog).

const TakeoffApplyWizard = dynamic(
  () => import("@/components/takeoff/TakeoffApplyWizard").then((module) => module.TakeoffApplyWizard),
  { ssr: false, loading: () => <LoadingState label="Chargement des options d’application…" /> }
);
// Lot 2 M2: a takeoff of the affaire without a version is sent through its own preview (destination chosen there).
const TakeoffSendDialog = dynamic(
  () => import("@/components/takeoff/takeoff-send/TakeoffSendDialog").then((module) => module.TakeoffSendDialog),
  { ssr: false }
);
const LazyTakeoffVectorViewer = dynamic(
  () => import("@/components/takeoff/review/TakeoffVectorViewer").then((mod) => ({ default: mod.TakeoffVectorViewer })),
  { ssr: false, loading: () => <LoadingState label="Chargement de la lecture vectorielle…" /> }
);

type Job = TakeoffJobDetailResponse["job"];
type Line = TargetedReviewLine<TakeoffJobItem>;

const RIGHT_MIN = 340;
const metres = (value: number) => `${new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3 }).format(value)} m`;

/** A shortcut shown on its button; the button names it with aria-keyshortcuts, so it is not read twice. */
function Kbd({ children }: Readonly<{ children: React.ReactNode }>) {
  return <kbd aria-hidden="true" className="ml-1.5 rounded border border-border bg-surface-subtle px-1 font-mono text-[10px] text-muted-foreground">{children}</kbd>;
}

/**
 * The address with other parameters, in place: no navigation, nothing read again. The history state stays the
 * router's own, so the router takes no part (with another state it would restore the page, and drop a navigation
 * under way); a browser that refuses (too many writes in a row) leaves the address as it was.
 */
function replaceAddress(change: (params: URLSearchParams) => URLSearchParams, pathname = window.location.pathname) {
  // Scheduled on this page and run after a navigation away: the next page's address is not this page's.
  if (window.location.pathname !== pathname) return;
  const query = change(new URLSearchParams(window.location.search)).toString();
  const next = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
  if (next === `${window.location.pathname}${window.location.search}${window.location.hash}`) return;
  try {
    window.history.replaceState(window.history.state, "", next);
  } catch {
    // The address is a convenience: the page holds the filters and the line.
  }
}

/** A quantity as the field shows it: fr-FR decimal comma, no grouping. */
function quantityInput(value: number) {
  return String(value).replace(".", ",");
}

/**
 * A quantity a plan cannot show: the rule says so, and so does an hypothesis that arrived excluded for it (TI-682),
 * even before its rules were computed.
 */
function hasToEnter(item: TakeoffJobItem) {
  const nonObservable = asRecord(asRecord(item.metadata)?.rule_inputs)?.non_observable;
  return requiresEquippedSurface(item) || (typeof nonObservable === "string" && nonObservable.length > 0)
    || (item.rule_results ?? []).some((entry) => entry.rule === "non_observable")
    || (item.is_excluded && item.exclusion_reason === TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable);
}

function reviewQuantityInput(item: TakeoffJobItem) {
  return requiresEquippedSurface(item) && !item.rule_results?.some(entry => entry.code === "AREA_EQUIPPED_ENTERED")
    ? "" : quantityInput(item.quantity);
}

/** A typed quantity: a positive number, with a comma or a dot. */
function parseQuantity(text: string) {
  const value = Number(text.trim().replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) / 1000 : null;
}

export function TakeoffTargetedReview({ jobId, versionId, projectId, canEdit = true, viewerKey = "" }: Readonly<{
  jobId: string; versionId: string | null; projectId: string; canEdit?: boolean;
  /** The member and their tenant: the activity of this analysis's request is theirs alone. */
  viewerKey?: string;
}>) {
  const toast = useToast();
  const searchParams = useSearchParams();
  const { profile } = useUserContext();
  const isAdmin = profile?.tenant_role === "admin";
  const threshold = useTakeoffLowConfidenceThreshold();

  const [job, setJob] = useState<Job | null>(null);
  const [items, setItems] = useState<TakeoffJobItem[]>([]);
  const answerId = searchParams.get("reponse");
  const contribution = searchParams.get("contribution");
  const returnVersion = searchParams.get("devis");
  const postSurfaceId = searchParams.get("surfacePoste");
  const retainedLine = contribution ? items.find(item => item.id === contribution) : null;
  const retention = useSWR(answerId && retainedLine ? ["targeted-measure", viewerKey, projectId, answerId, retainedLine.updated_at] : null,
    () => fetchMeasureReview(projectId, answerId!), { shouldRetryOnError: false });
  const returnRow = retention.data?.rows.find(row => row.id === contribution);
  const returnReview = returnRow ? retention.data : null;
  const pendingRetention = returnReview && (returnReview.reason === null || returnReview.reason === "justification_required");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dpgf, setDpgf] = useState<{ loading: boolean; error: string | null; blocking: boolean }>({ loading: true, error: null, blocking: false });
  // Read again after each saved decision: a quantity or an exclusion can open or close a DPGF gap.
  const [dpgfRead, setDpgfRead] = useState(0);
  const [saving, setSaving] = useState<ReadonlySet<string>>(new Set());
  const savingRef = useRef(new Set<string>());
  const mutationRevision = useRef(0);
  const [lineErrors, setLineErrors] = useState<Record<string, string>>({});
  // The filters and the line in focus live in the address (TI-701): a reload or a shared link shows the same lines.
  // Written in place, so the review is not navigated again; read once, the page holds them.
  const [filters, setFilters] = useState<TargetedReviewFilters>(() => readTargetedReviewFilters(new URLSearchParams(searchParams.toString())));
  const filtersWithResolvedFocus = useRef<TargetedReviewFilters | null>(filters);
  const addressedLine = searchParams.get("surface") ?? searchParams.get("line");
  const [selectedId, setSelectedId] = useState<string | null>(addressedLine);
  const [focusRevision, setFocusRevision] = useState(0);
  // A line opened on purpose (its link, a partner, a post): listed while in focus, even when the filters drop it.
  const [pinnedId, setPinnedId] = useState<string | null>(addressedLine);
  // Where the line in focus was last seen in the list: its index and the line that followed it (or preceded it, last).
  const [position, setPosition] = useState<{ index: number; nextId: string | null }>({ index: 0, nextId: null });
  const [exclusion, setExclusion] = useState<{ itemId: string; reason: string; key: number; expectedEvaluation?: string | null } | null>(null);
  const [draft, setDraft] = useState<{ itemId: string; text: string } | null>(null);
  // The line V is being justified for (TI-685, TI-686 D9), read live from the lines: a quantity retained from the dialog
  // comes back with its new results.
  const [justification, setJustification] = useState<{ itemId: string } | null>(null);
  // A quantity to enter waiting for what it rests on (TI-686 D12): saved only with its category.
  const [pendingEntry, setPendingEntry] = useState<{ itemId: string; quantity: number; done: string; expectedEvaluation?: string | null; reductionTarget?: QuantityReductionTarget } | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightWidth, setRightWidth] = useState(420);
  const resize = useRef<{ x: number; width: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [providerMeta, setProviderMeta] = useState<Record<string, unknown> | null>(null);
  const [unmeasuredQuantities, setUnmeasuredQuantities] = useState<string[]>([]);
  const listRef = useRef<HTMLUListElement>(null);
  const quantityRef = useRef<HTMLInputElement>(null);
  // TI-682 lot D: the pages of this takeoff another takeoff already brought into the estimate (a warning, no decision).
  // Read again once applied here: the estimate then holds this takeoff's lines.
  const pagesInEstimate = useTakeoffJobPageContributions(jobId, versionId, { applied: job?.status === "applied" });

  useEffect(() => {
    const controller = new AbortController();
    void fetchTakeoffJobWithAllItems(jobId, { signal: controller.signal }).then((detail) => {
      setJob(detail.job);
      setItems(detail.items.data);
      setProviderMeta(detail.result?.provider_meta ?? null);
      setUnmeasuredQuantities(takeoffUnmeasuredQuantityMessages(detail.result?.warnings));
    }, (error: unknown) => {
      if (!controller.signal.aborted) setLoadError(isTakeoffApiError(error) || error instanceof Error ? error.message : "Impossible de charger le métré.");
    });
    return () => controller.abort();
  }, [jobId]);

  useEffect(() => {
    if (!versionId) return;
    const controller = new AbortController();
    setDpgf((previous) => ({ ...previous, loading: true }));
    // The application refuses DPGF links still to settle: read as the review reads them.
    void fetchTakeoffDpgfComparison(jobId, { version_id: versionId, page_size: 1, view: "all" }, { signal: controller.signal }).then((response) => {
      setDpgf({ loading: false, error: null, blocking: hasBlockingTakeoffDpgfExceptions(response.summary) });
    }, (error: unknown) => {
      if (!controller.signal.aborted) {
        setDpgf({ loading: false, error: isTakeoffApiError(error) ? error.message : "Impossible de valider le rapprochement DPGF.", blocking: false });
      }
    });
    return () => controller.abort();
  }, [dpgfRead, jobId, versionId]);

  // The keys act from the list once the lines are there.
  const loaded = job !== null;
  useEffect(() => {
    if (loaded) listRef.current?.focus();
  }, [loaded]);

  const level = job?.level ?? null;
  const reviewContext = useTakeoffReviewContext(jobId, items);
  const importantIds = useMemo(() => importantReviewItemIds(reviewContext.context), [reviewContext.context]);
  const contextChangedIds = useMemo(() => sendContextChangedItemIds(reviewContext.context?.send_context), [reviewContext.context]);
  const scaleWarnings = useMemo(() => {
    const byId = new Map(items.map(item => [item.id, item]));
    const byItem = new Map<string, DetailScaleWarning["details"]>();
    for (const { overview, details } of reviewContext.context?.detail_scale_warnings ?? []) {
      for (const detail of details) {
        for (const id of detail.item_ids) {
          const item = byId.get(id);
          if (!item || item.is_excluded || item.source_page !== overview.page || isTakeoffCountUnit(item.unit)) continue;
          const warnings = byItem.get(id) ?? [];
          warnings.push(detail);
          byItem.set(id, warnings);
        }
      }
    }
    return byItem;
  }, [items, reviewContext.context]);
  const review = useMemo(() => targetedReviewLines(items, threshold, level, [...importantIds, ...scaleWarnings.keys()]),
    [items, level, threshold, importantIds, scaleWarnings]);
  const counts = useMemo(() => ({
    all: review.lines.length,
    uncertain: review.lines.filter((line) => line.tier === "uncertain").length,
  }), [review.lines]);
  // TI-701: the amounts and unpriced lines from the review context, the plans and pages from the preparation.
  const pricing = useMemo(() => takeoffPricingIndex(reviewContext.context, items), [items, reviewContext.context]);
  // The amounts and the lots arrive with the review context: their filters wait for it, never shown unapplied.
  const pricingPending = versionId !== null && reviewContext.context === null && reviewContext.error === null
    && (filters.large || filters.unpriced || filters.network.some((value) => value.startsWith(LOT_VALUE_PREFIX)));
  const preparation = useMemo(() => {
    const parsed = takeoffPreparationSchema.safeParse(asRecord(asRecord(providerMeta)?.preparation_snapshot)?.preparation);
    return parsed.success ? parsed.data : null;
  }, [providerMeta]);
  const sources = useMemo(() => preparation?.sources ?? [], [preparation]);
  const facts = useMemo(() => targetedReviewFacts(review.lines, { pricing, sources }), [pricing, review.lines, sources]);
  const available = useMemo(() => ({ large: pricing.large.ids.size > 0, unpriced: pricing.available, hypotheses: true }), [pricing]);
  const lots = useMemo(() => new Map([...pricing.lots.values()].map((lot) => [lot.id, lot.title])), [pricing]);
  // The line being edited is never hidden (TI-721's rule): a quantity typed, a dialog open, a decision being saved, or
  // a line opened on purpose while in focus.
  const editingId = draft?.itemId ?? pendingEntry?.itemId ?? justification?.itemId ?? exclusion?.itemId
    ?? (selectedId !== null && saving.has(selectedId) ? selectedId : null);
  const keepId = editingId ?? (selectedId !== null && pinnedId === selectedId ? selectedId : null);
  const filtered = useMemo(() => filterTargetedReview(facts, filters, { available, kept: keepId }), [available, facts, filters, keepId]);
  const visible = useMemo(() => {
    const byId = new Map(review.lines.map((line) => [line.item.id, line]));
    return pricingPending ? [] : filtered.visible.map((id) => byId.get(id) as Line);
  }, [filtered.visible, pricingPending, review.lines]);
  const keptLine = filtered.kept ? visible.find((line) => line.item.id === filtered.kept) ?? null : null;
  const displayedToInclude = filtered.ignored.length > 0 ? [] : visible.flatMap((line) =>
    line.item.id !== filtered.kept && line.arrival && !hasToEnter(line.item) ? [line.item] : []);
  const estimatesToInclude = preparation?.objective === "estimate" ? review.lines.flatMap((line) =>
    (line.arrival || isUndecidedHypothesis(line.item)) && takeoffHypothesisCause(line.item) === "estimated"
      && !hasToEnter(line.item) ? [line.item] : []) : [];

  // The line in focus: none chosen, the first line; a decided line leaves the list: the line that followed it (or, gone
  // too, the one now at its place); a line being saved keeps it. Settled while rendering, so the screen shows the lines
  // with their focus: an effect ran after they were shown and replaced a line clicked meanwhile (TI-719).
  const selectedIndex = visible.findIndex((line) => line.item.id === selectedId);
  if (job && selectedIndex >= 0) {
    const nextId = visible[selectedIndex + 1]?.item.id ?? visible[selectedIndex - 1]?.item.id ?? null;
    if (position.index !== selectedIndex || position.nextId !== nextId) setPosition({ index: selectedIndex, nextId });
  } else if (job && !pricingPending && !(selectedId && saving.has(selectedId))) {
    const next = (visible.some((line) => line.item.id === position.nextId) ? position.nextId : null)
      ?? visible[Math.min(position.index, visible.length - 1)]?.item.id ?? null;
    if (next !== selectedId) setSelectedId(next);
  }
  // Keep the focused line in view when the job loads or the user moves the selection.
  useEffect(() => {
    if (selectedId) document.getElementById(`targeted-line-${selectedId}`)?.scrollIntoView?.({ block: "nearest" });
  }, [job, selectedId]);
  // A filter can move focus. Commit both to the same address before paint so an immediate reload opens the visible line.
  useLayoutEffect(() => {
    const filtersChanged = filters !== filtersWithResolvedFocus.current;
    if (!job || pricingPending) {
      // Keep the incoming line until the loaded rows determine focus.
      if (filtersChanged) {
        replaceAddress((params) => writeTargetedReviewFilters(params, filters));
        filtersWithResolvedFocus.current = null;
      }
      return;
    }
    const pathname = window.location.pathname;
    const writeAddress = () => replaceAddress((params) => {
      const next = filtersChanged ? writeTargetedReviewFilters(params, filters) : params;
      if (selectedId) next.set("line", selectedId);
      else next.delete("line");
      return next;
    }, pathname);
    if (filtersChanged) {
      filtersWithResolvedFocus.current = filters;
      writeAddress();
      return;
    }
    // Holding down an arrow key writes only the final line.
    const timer = window.setTimeout(writeAddress, 300);
    return () => window.clearTimeout(timer);
  }, [filters, job, pricingPending, selectedId]);
  // A line opened on purpose stays listed while it is in focus, not once the focus left it.
  if (pinnedId !== null && job && selectedId !== pinnedId && !pricingPending) setPinnedId(null);
  const current: Line | null = review.lines.find((line) => line.item.id === selectedId) ?? null;
  const guidance = current ? zoneOverlapGuidance(current.item) : null;
  const acceptance = current ? acceptanceOf(current.item, level) : null;
  const justifiedItem = justification ? items.find((item) => item.id === justification.itemId) ?? null : null;
  const enteredItem = pendingEntry ? items.find((item) => item.id === pendingEntry.itemId) ?? null : null;

  const applied = job?.status === "applied";
  const readOnly = !canEdit || !job || job.status !== "completed";
  // One decision at a time: a partner's guidance is read from the answer of the decision before it, never guessed.
  const busy = saving.size > 0;

  const patchDecisions = useCallback(async (request: Parameters<typeof patchTakeoffItems>[1]) => {
    const response = await patchTakeoffItems(jobId, request);
    if (response.rule_states_refresh_required) {
      const detail = await fetchTakeoffJobWithAllItems(jobId);
      setItems(detail.items.data);
    } else {
      const saved = new Map(response.results.flatMap((result) => result.success ? [[result.item_id, result.item] as const] : []));
      setItems((previous) => withRuleStates(previous.map((line) => saved.get(line.id) ?? line), response.rule_states));
    }
    return response;
  }, [jobId]);

  const decide = useCallback(async (item: TakeoffJobItem, fields: TakeoffItemPatchField, done: string, expectedEvaluation?: string | null) => {
    if (savingRef.current.size > 0) return false;
    mutationRevision.current += 1;
    savingRef.current.add(item.id);
    setSaving(new Set(savingRef.current));
    setLineErrors((previous) => {
      const next = { ...previous };
      delete next[item.id];
      return next;
    });
    try {
      if (expectedEvaluation === null) throw new Error("Rechargez les règles avant cette décision.");
      const response = await patchDecisions({ items: [{ item_id: item.id, updated_at: item.updated_at, fields,
        ...(expectedEvaluation ? { expected_rules_evaluated_at: expectedEvaluation } : {}) }] });
      const result = response.results[0];
      if (!result?.success) {
        if (fields.reduction_target) {
          // A different retained sheet can invalidate this action while its saved rule still looks current.
          setItems((previous) => previous.map((line) => line.id === item.id ? { ...line, rules_stale: true } : line));
        }
        setLineErrors((previous) => ({ ...previous, [item.id]: result?.error ?? "Enregistrement refusé." }));
      } else {
        toast.success({ title: done, durationMs: 2000 });
        setDpgfRead((value) => value + 1);
      }
      return result?.success === true;
    } catch (error) {
      setLineErrors((previous) => ({ ...previous, [item.id]: isTakeoffApiError(error) ? error.message : "Échec de l’enregistrement ou de sa relecture. Rechargez la revue." }));
      setItems((previous) => previous.map((line) => line.rules_evaluated_at ? { ...line, rules_stale: true } : line));
      return false;
    } finally {
      savingRef.current.delete(item.id);
      setSaving(new Set(savingRef.current));
    }
  }, [patchDecisions, toast]);

  async function saveSurfaceBasis(pageId: string, expectedRevision: string | null, declaration: PageSurfaceBasis["declaration"]) {
    if (readOnly || savingRef.current.size > 0) throw new Error("Une décision est en cours. Réessayez après son enregistrement.");
    mutationRevision.current += 1;
    savingRef.current.add(pageId);
    setSaving(new Set(savingRef.current));
    try {
      const saved = await saveTakeoffPageBasis(jobId, pageId, expectedRevision, declaration);
      const detail = await fetchTakeoffJobWithAllItems(jobId).catch(() => {
        setItems(previous => previous.map(item => item.rules_evaluated_at ? { ...item, rules_stale: true } : item));
        throw new Error("Déclaration enregistrée. Rechargez la revue pour relire les règles et les quantités.");
      });
      setItems(detail.items.data);
      setLineErrors({});
      setDpgfRead(value => value + 1);
      toast.success({ title: saved.reopened === 0 ? "Déclaration enregistrée"
        : saved.reopened === 1 ? "Déclaration enregistrée · 1 ligne rouverte" : `Déclaration enregistrée · ${saved.reopened} lignes rouvertes` });
    } finally {
      savingRef.current.delete(pageId);
      setSaving(new Set(savingRef.current));
    }
  }

  const includeSelection = async (selection: TakeoffItemBulkSelection, candidates: readonly TakeoffJobItem[]): Promise<IncludeReviewResult> => {
    if (readOnly || savingRef.current.size > 0) return { refused: [], error: "La revue a changé. Rechargez-la avant d’inclure ces lignes." };
    mutationRevision.current += 1;
    const candidateIds = new Set(candidates.map((item) => item.id));
    savingRef.current = candidateIds;
    setSaving(candidateIds);
    const refused: IncludeReviewResult["refused"] = [];
    let succeeded = 0;
    try {
      for (let offset = 0; offset < candidates.length; offset += TAKEOFF_ITEM_BATCH_MAX) {
        const batch = candidates.slice(offset, offset + TAKEOFF_ITEM_BATCH_MAX);
        try {
          const response = await patchDecisions({ selection, items: batch.map((item) => ({ item_id: item.id,
            updated_at: item.updated_at, fields: { is_excluded: false, exclusion_reason: null } })) });
          const results = new Map(response.results.map((entry) => [entry.item_id, entry]));
          for (const item of batch) {
            const entry = results.get(item.id);
            if (entry?.success) succeeded += 1;
            else refused.push({ id: item.id, error: entry?.error ?? "La confirmation de cette ligne est indisponible. Rechargez la revue." });
          }
        } catch (error) {
          const message = isTakeoffApiError(error) ? error.message : "L’inclusion ou sa relecture a échoué. Rechargez la revue.";
          for (const item of candidates.slice(offset)) refused.push({ id: item.id, error: message });
          break;
        }
      }
      setLineErrors((previous) => ({ ...Object.fromEntries(Object.entries(previous).filter(([id]) => !candidateIds.has(id))),
        ...Object.fromEntries(refused.map(({ id, error }) => [id, error])) }));
      if (succeeded > 0) {
        setDpgfRead((value) => value + 1);
        toast.success({ title: succeeded === 1 ? "1 ligne incluse" : `${succeeded} lignes incluses`, durationMs: 2000 });
      }
      return { refused, error: null };
    } finally {
      savingRef.current = new Set();
      setSaving(savingRef.current);
    }
  };

  const focusList = () => listRef.current?.focus();
  const requestFocusList = () => setTimeout(focusList, 0);
  // The field takes the focus once the entry has rendered (an effect, never an animation frame: a page the browser
  // does not paint would hold it). Until then (entryFocus set), the keys typed on the list go to the entry. The
  // decision panel opens to show it.
  const entryFocus = useRef<"select" | "end" | null>(null);
  const startEntry = useCallback((text: string | null) => {
    if (!current || readOnly || busy) return;
    entryFocus.current = text === null ? "select" : "end";
    setRightOpen(true);
    setDraft({ itemId: current.item.id, text: text ?? reviewQuantityInput(current.item) });
  }, [busy, current, readOnly]);
  useEffect(() => {
    const input = quantityRef.current;
    if (!draft || !entryFocus.current || !input) return;
    input.focus();
    if (entryFocus.current === "select") input.select();
    else input.setSelectionRange(input.value.length, input.value.length);
    entryFocus.current = null;
  }, [draft]);

  const commitQuantity = useCallback(() => {
    if (!current || !draft || draft.itemId !== current.item.id) return;
    const value = parseQuantity(draft.text);
    if (value === null) {
      setLineErrors((previous) => ({ ...previous, [current.item.id]: "Quantité invalide : un nombre positif est attendu." }));
      return;
    }
    if (requiresEquippedSurface(current.item) && value < 0.0005) {
      setLineErrors(previous => ({ ...previous, [current.item.id]: "Saisissez une surface réellement équipée supérieure à zéro." }));
      return;
    }
    const toEnter = hasToEnter(current.item);
    setDraft(null);
    // A quantity the plan cannot show is entered: typed here, it is attested even when equal to the proposed one, with
    // what it rests on (TI-686 D12), asked before anything is saved.
    if (toEnter) {
      setPendingEntry({ itemId: current.item.id, quantity: value, done: "Quantité saisie" });
      return;
    }
    focusList();
    // An unchanged quantity is saved only to compute rules left to compute again (any save does).
    if (value === current.item.quantity && !current.item.rules_stale) return;
    void decide(current.item, { quantity: value }, "Quantité corrigée");
  }, [current, decide, draft]);

  const openExclusion = useCallback((reason = "", guided = false) => {
    if (!current || readOnly || busy) return;
    setExclusion({ itemId: current.item.id, reason, key: Date.now(),
      ...(guided ? { expectedEvaluation: current.item.rules_evaluated_at ?? null } : {}) });
  }, [busy, current, readOnly]);

  const accept = useCallback(() => {
    if (!current || readOnly || busy || !acceptance?.enabled) return;
    if (requiresAcceptanceReason(current.item.rule_results)) {
      setJustification({ itemId: current.item.id });
      return;
    }
    void decide(current.item, { is_verified: true }, "Ligne acceptée", current.item.rules_evaluated_at ?? undefined);
  }, [acceptance, busy, current, decide, readOnly]);

  // TI-682 D11: an hypothesis arrives excluded; including it is its reviewer's decision.
  const include = useCallback(() => {
    if (!current || readOnly || busy || (!current.arrival && !isUndecidedHypothesis(current.item) && !isUnselectedVectorReading(current.item)) || hasToEnter(current.item)) return;
    void decide(current.item, { is_excluded: false, exclusion_reason: null }, "Ligne incluse");
  }, [busy, current, decide, readOnly]);

  function chooseReviewLine(itemId: string) {
    setSelectedId(itemId);
    setFocusRevision((revision) => revision + 1);
    replaceAddress((params) => {
      if (params.has("surface") && params.get("surface") !== itemId) {
        params.delete("surface");
        params.delete("zoneDeduite");
        params.set("line", itemId);
      }
      return params;
    });
  }

  function focusPlanItem(itemId: string, fromDeduction = false) {
    entryFocus.current = null;
    setDraft(null);
    if (fromDeduction) setSelectedId(itemId);
    else chooseReviewLine(itemId);
    setPinnedId(itemId);
  }

  const move = (delta: number) => {
    if (visible.length === 0) return;
    const index = selectedIndex < 0 ? 0 : Math.min(visible.length - 1, Math.max(0, selectedIndex + delta));
    chooseReviewLine(visible[index].item.id);
    setDraft(null);
  };

  // E, V, F2, a digit and the arrows act on the line in focus, from this screen (or a focus lost to the page after a
  // decision removed its button), never from a field, a dialog or the dashboard's own bar.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || exclusion || justifiedItem || enteredItem || wizardOpen) return;
    const target = event.target as HTMLElement;
    if (target !== document.body && !rootRef.current?.contains(target)) return;
    if (target.closest("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
    const key = event.key;
    const entry = current && draft?.itemId === current.item.id && entryFocus.current !== null
      && (target === listRef.current || target === document.body) ? draft : null;
    if (entry) {
      // An entry started from the list whose field has not taken the focus yet: the keys typed meanwhile are its own.
      if (key === "Enter") {
        event.preventDefault();
        commitQuantity();
        return;
      }
      if (key === "Escape") {
        event.preventDefault();
        entryFocus.current = null;
        setDraft(null);
        return;
      }
      if (/^[0-9.,]$/.test(key)) {
        event.preventDefault();
        // F2 selects the quantity: the first key replaces it, as in the field.
        setDraft({ ...entry, text: entryFocus.current === "select" ? key : entry.text + key });
        entryFocus.current = "end";
        return;
      }
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      move(key === "ArrowDown" ? 1 : -1);
    } else if (key === "e" || key === "E") {
      event.preventDefault();
      openExclusion(guidance?.remove_line ? duplicateExclusionReason(guidance) : "", guidance?.remove_line === true);
    } else if (key === "v" || key === "V") {
      event.preventDefault();
      accept();
    } else if (key === "i" || key === "I") {
      event.preventDefault();
      include();
    } else if (key === "F2") {
      event.preventDefault();
      startEntry(null);
    } else if (/^[0-9]$/.test(key)) {
      event.preventDefault();
      startEntry(key);
    }
  };

  const keyHandler = useRef(onKeyDown);
  keyHandler.current = onKeyDown;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandler.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  // Sent: the hook says it in a toast and lands in the estimate table; the review only records it.
  const handleApplied = useCallback(() => {
    setWizardOpen(false);
    setJob((previous) => (previous ? { ...previous, status: "applied" } : previous));
  }, []);
  const apply = useTakeoffApplyConfirm({ jobId, versionId, onApplied: handleApplied });
  // A plan read against the list of items is sent item by item (lot 4): today's send refuses it, so it is not offered.
  const itemListSend = useItemListSend({ projectId, jobId, viewerKey, onSent: handleApplied });
  // Opened before the job was known as read against the list: today's send, which refuses it, is closed.
  useEffect(() => { if (itemListSend.itemList) setWizardOpen(false); }, [itemListSend.itemList]);

  const included = items.filter((item) => !item.is_excluded);
  const applyBlocker = !canEdit ? "Ce métré est accessible en lecture seule."
    : !job ? "Chargement du métré…"
    : applied ? "Ce métré a déjà été appliqué au chiffrage."
      : job.status !== "completed" ? "Le métré doit être terminé avant l’application."
        : saving.size > 0 ? "Enregistrement en cours…"
          : included.length === 0 ? "Incluez au moins une ligne avant l’envoi."
            : included.some(hasBlockingTakeoffAnomaly) ? "Corrigez les anomalies bloquantes (désignation vide, quantité nulle) dans la revue complète."
            : !review.guard.passed ? `${review.guard.blocked_items.length} ligne${review.guard.blocked_items.length > 1 ? "s" : ""} à trancher avant l’application.`
              // Lot 2 M2: no DPGF reconciliation to wait for without a version (the send's preview refuses a DPGF draft).
              : versionId && dpgf.loading ? "Chargement du rapprochement DPGF…"
                : dpgf.error ? "Rapprochement DPGF indisponible : rechargez la revue avant l’application."
                  : dpgf.blocking ? "Des rapprochements DPGF restent à trancher dans la revue complète." : null;

  const reviewHref = takeoffReviewHref({ projectId, jobId, versionId });
  const targetedHref = (otherJobId: string, itemId: string) =>
    takeoffReviewHref({ projectId, jobId: otherJobId, versionId, targeted: true, line: itemId });
  const focusIds = current ? [current.item.id, ...(guidance?.partners ?? []).filter((partner) => partner.job_id === jobId).map((partner) => partner.item_id)] : [];
  const rightMax = 720;
  const clampRight = (value: number) => Math.min(rightMax, Math.max(RIGHT_MIN, value));

  if (loadError) {
    return (
      <div className="flex h-full items-start justify-center overflow-auto p-8">
        <Alert variant="danger" className="max-w-xl">{loadError}</Alert>
      </div>
    );
  }

  return (
    <div ref={rootRef} tabIndex={-1} className="flex h-full min-h-0 flex-col bg-surface-subtle focus:outline-none max-xl:overflow-y-auto">
      {itemListSend.element}
      <header className="flex h-11 shrink-0 items-center gap-3 border-b border-border bg-surface px-4 max-sm:h-auto max-sm:min-h-11 max-sm:flex-wrap max-sm:gap-y-1 max-sm:py-2">
        <h1 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Target aria-hidden="true" className="size-4 text-primary" />
          Revue ciblée
        </h1>
        <span className="min-w-0 truncate text-xs text-muted-foreground max-sm:basis-1/2 max-sm:grow" title={job?.source_file_name ?? undefined}>
          {job?.source_file_name ?? "Métré"}{job?.version_number ? ` · V${job.version_number}` : ""}{level ? ` · niveau ${level}` : ""}
        </span>
        {job ? (
          <span className="flex items-center gap-1.5">
            <Badge size="sm" variant={counts.all - counts.uncertain > 0 ? "danger" : "success"}>
              {counts.all - counts.uncertain} rejetée{counts.all - counts.uncertain > 1 ? "s" : ""}
            </Badge>
            <Badge size="sm" variant={counts.uncertain > 0 ? "warning" : "neutral"}>
              {counts.uncertain} incertaine{counts.uncertain > 1 ? "s" : ""}
            </Badge>
            {pendingRetention && <Badge size="sm" variant="warning">1 poste à retenir</Badge>}
          </span>
        ) : null}
        <nav aria-label="Métré" className="ml-auto flex items-center gap-2">
          <Link href={reviewHref} className={buttonVariants({ variant: "outline", size: "xs" })}>Revue complète</Link>
          <Link href={`/dashboard/affaires/${projectId}/takeoff`} className={buttonVariants({ variant: "ghost", size: "xs" })}>Métrés</Link>
        </nav>
      </header>
      {returnReview && retainedLine && <div className="space-y-1 border-b border-border px-4 py-2 text-sm">
        {pendingRetention && retainedLine.is_verified && returnRow?.justification.length && !returnRow.needs_justification
          ? <p role="status">La contribution est justifiée. Le poste reste à retenir.</p>
          : returnReview.reason === "justification_required" && <p>Le poste attend la justification de ses contributions.</p>}
        {retainedLine.is_verified && returnRow?.needs_justification && !readOnly &&
          <Button size="sm" variant="outline" disabled={busy} onClick={async () => {
            if (await decide(retainedLine, { is_verified: false }, "Ligne rouverte pour justification", retainedLine.rules_evaluated_at ?? null)) {
              chooseReviewLine(retainedLine.id); setPinnedId(retainedLine.id);
            }
          }}>Rouvrir la contribution pour la justifier à nouveau</Button>}
        {lineErrors[retainedLine.id] && current?.item.id !== retainedLine.id && <p role="alert">{lineErrors[retainedLine.id]}</p>}
        <Link className="block underline" href={takeoffItemDetailHref({ projectId, jobId, itemId: returnReview.item_id,
          planKey: returnReview.plan_id, page: returnRow?.page, answerId: returnReview.answer_id, versionId: returnVersion ?? versionId })}>Revenir au poste</Link>
      </div>}
      {job ? (
        <TakeoffPagesAlreadyInEstimateBanner read={pagesInEstimate} items={items} applied={applied} className="mx-4 mt-2"
          jobHref={(earlier) => takeoffReviewHref({ projectId, jobId: earlier.id, versionId: earlier.estimate_version_id })} />
      ) : null}
      <TakeoffSendContextNotice context={reviewContext.context?.send_context} items={items} className="mx-4 mt-2" />
      <TakeoffReviewPolicyPanel items={items} providerMeta={providerMeta} context={reviewContext.context} error={reviewContext.error} hasDestination={versionId !== null}
        onFocusItem={focusPlanItem} />
      <TakeoffUnmeasuredQuantities messages={unmeasuredQuantities} />
      <TakeoffPageSurfaceBases items={items} busy={busy} readOnly={readOnly} onSave={saveSurfaceBasis} />
      <TakeoffRulesRecovery jobId={jobId} items={items} disabled={readOnly || busy}
        beginRevision={() => ++mutationRevision.current}
        getRevision={() => mutationRevision.current}
        onRefreshed={(detail) => { setItems(detail.items.data); setLineErrors({}); setDpgfRead((value) => value + 1); }} />

      <div className="flex min-h-0 flex-1 max-xl:flex-none max-xl:flex-col">
        {leftOpen ? (
          <aside aria-label="Lignes à revoir" className="flex w-[340px] shrink-0 flex-col border-r border-border bg-surface max-xl:w-full max-xl:border-r-0 max-xl:border-b">
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Lignes à revoir</span>
              <IconButton label="Replier les lignes" size="icon-xs" variant="ghost" icon={<PanelLeftClose />} onClick={() => { setLeftOpen(false); rootRef.current?.focus(); }} />
            </div>
            <TargetedReviewFilterBar filters={filters} result={filtered} available={available} pricingPending={pricingPending}
              large={pricing.large} largeToReview={facts.filter((line) => line.large).length} lots={lots} onChange={setFilters} />
            {!readOnly ? <TargetedReviewBulkInclude displayed={displayedToInclude} estimated={estimatesToInclude}
              disabled={busy} fallbackFocus={() => listRef.current} onInclude={includeSelection} /> : null}
            {job && !versionId ? (
              <p className="shrink-0 border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
                Un devis chiffré doit être rattaché au métré pour présélectionner des lignes.
              </p>
            ) : null}
            {keptLine ? (
              <p role="status" className="shrink-0 border-b border-border bg-warning-light px-3 py-1.5 text-xs text-foreground-secondary">
                {`« ${keptLine.item.designation} » ne correspond pas aux filtres : elle reste affichée ${
                  editingId === keptLine.item.id ? "pendant sa modification" : "tant qu’elle est ouverte"}.`}
              </p>
            ) : null}
            {!job ? (
              <p className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground"><Spinner aria-label="Chargement" />Chargement des lignes…</p>
            ) : pricingPending ? (
              <p className="flex items-center gap-2 px-3 py-3 text-xs text-muted-foreground"><Spinner aria-label="Chargement" />Chargement des montants…</p>
            ) : visible.length === 0 ? (
              <p role="status" className="px-3 py-3 text-sm text-muted-foreground">
                {counts.all === 0 ? "Aucune recommandation affichée. Vérifiez aussi la couverture du périmètre attendu." : "Aucune ligne pour ces filtres."}
              </p>
            ) : null}
            <ul ref={listRef} role="listbox" aria-label="Lignes à trancher" tabIndex={0} aria-keyshortcuts="ArrowUp ArrowDown E V F2 I"
              aria-activedescendant={current && !pricingPending ? `targeted-line-${current.item.id}` : undefined}
              className="min-h-0 flex-1 divide-y divide-border-subtle overflow-y-auto focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring max-xl:max-h-72">
              {visible.map((line) => {
                const selected = line.item.id === selectedId;
                const first = line.rule_failures[0];
                const hypothesis = isUndecidedHypothesis(line.item);
                return (
                  <li key={line.item.id} id={`targeted-line-${line.item.id}`} role="option" aria-selected={selected}
                    className={cn("cursor-pointer px-3 py-2 text-xs", selected ? "bg-primary/10" : "hover:bg-surface-subtle")}
                    onClick={() => { chooseReviewLine(line.item.id); setDraft(null); focusList(); }}>
                    <span className="flex items-start gap-2">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground" title={line.item.designation}>{line.item.designation}</span>
                        {line.arrival ? <span className="block text-muted-foreground">{TARGETED_REVIEW_CATEGORY_LABELS[line.arrival.category]}</span> : null}
                        <span className="block text-muted-foreground">
                          {line.item.id === filtered.kept ? <Badge size="sm" variant="outline" className="mr-1">Hors filtres</Badge> : null}
                          {contextChangedIds.has(line.item.id) ? <Badge size="sm" variant="warning" className="mr-1">{SEND_CONTEXT_CHANGED_LABEL}</Badge> : null}
                          {line.arrival ? line.arrival.reason : first ? TAKEOFF_RULE_LABELS[first.rule]
                            : hypothesis ? "Hypothèse non présélectionnée"
                            : line.tier === "uncertain" ? (scaleWarnings.has(line.item.id) ? "Échelle du plan de détail" : "Confiance moyenne")
                              : line.reasons.map((reason) => APPLY_GUARD_REASON_LABELS[reason]).join(" · ")}
                          {line.rule_failures.length > 1 ? ` + ${line.rule_failures.length - 1}` : ""}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-mono tabular-nums text-foreground">
                          {reviewQuantityInput(line.item) === "" ? "À saisir" : `${quantityText(line.item.quantity)} ${line.item.unit}`}
                        </span>
                        {saving.has(line.item.id) ? <Spinner aria-label="Enregistrement" className="ml-auto size-3" />
                          : <Badge size="sm" variant={line.tier === "rejected" ? "danger" : "warning"}>{line.tier === "rejected" ? "Rejetée" : line.arrival ? "À inclure" : hypothesis ? "Hypothèse" : "Incertaine"}</Badge>}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
            <div className="shrink-0 space-y-1.5 border-t border-border bg-surface p-3">
              <p className="text-[11px] text-muted-foreground">
                <Kbd>↑</Kbd><Kbd>↓</Kbd> ligne · <Kbd>E</Kbd> exclure · <Kbd>F2</Kbd> corriger · <Kbd>V</Kbd> accepter · <Kbd>Échap</Kbd> annuler
              </p>
              <Button className="w-full" size="lg" disabled={applyBlocker !== null} onClick={() => {
                if (itemListSend.itemList) { itemListSend.open(); return; }
                apply.setError(null); setWizardOpen(true);
              }}>
                Envoyer au tableau de chiffrage
              </Button>
              <p role="status" className="text-xs text-muted-foreground">
                {!versionId && <><strong>{TAKEOFF_CROSS_JOB_COMPARISON_LABEL}</strong>{" · "}</>}
                {applyBlocker ?? (versionId ? "Choisissez la section et vérifiez l’aperçu d’impact ; contrôlez aussi le périmètre attendu."
                  : `${TAKEOFF_COMPARISON_DEFERRED} L’aperçu de l’envoi choisit la destination et y vérifie les doublons entre métrés.`)}
              </p>
            </div>
          </aside>
        ) : (
          <div className="flex w-10 shrink-0 flex-col items-center border-r border-border bg-surface pt-1 max-xl:w-full max-xl:items-end max-xl:border-r-0 max-xl:border-b max-xl:px-3">
            <IconButton label="Déplier les lignes" size="icon-xs" variant="ghost" icon={<PanelLeftOpen />} onClick={() => { setLeftOpen(true); requestFocusList(); }} />
          </div>
        )}

        <main aria-label="Plan et lecture vectorielle" className="flex min-w-0 flex-1 flex-col max-xl:flex-none">
          <div className="flex min-h-10 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs text-muted-foreground">
            {current ? (
              <span className="min-w-0 truncate">
                <span className="font-medium text-foreground">{current.item.designation}</span>
                {current.item.source_file_name ? ` · ${current.item.source_file_name}` : ""}
                {current.item.source_page !== null ? ` · p. ${current.item.source_page}` : ""}
              </span>
            ) : <span>Aucune ligne choisie.</span>}
          </div>
          <div className="min-h-0 flex-1">
            {level === "C" ? (
              <LazyTakeoffVectorViewer key={jobId} jobId={jobId} planSetId={job?.plan_set_id ?? null} focusItemIds={focusIds} attestedPlan={!versionId}
                editDeductions={!readOnly} initialSurfaceId={searchParams.get("surface")}
                surfaceReportTarget={returnReview && returnRow?.id && postSurfaceId ? {
                  surfaceId: postSurfaceId, answerId: returnReview.answer_id, contributionId: returnRow.id,
                } : undefined}
                reviewQuery={writeTargetedReviewFilters(new URLSearchParams(searchParams.toString()), filters).toString()}
                surfaceLabels={items} focusRevision={focusRevision} onLocateSurface={(itemId) => focusPlanItem(itemId, true)}
                fill
                calibrationDisabled={busy}
                onCalibrationSaved={!readOnly ? async () => {
                  const detail = await fetchTakeoffJobWithAllItems(jobId);
                  mutationRevision.current += 1;
                  setItems(detail.items.data);
                  setDpgfRead(value => value + 1);
                } : undefined} />
            ) : (
              <p className="flex h-full items-center justify-center px-8 text-center text-sm text-muted-foreground max-xl:py-6">
                {job ? "Pas de lecture vectorielle pour ce niveau : la preuve se trouve dans le panneau de décision." : null}
              </p>
            )}
          </div>
        </main>

        {rightOpen ? (
          <>
            <div role="separator" aria-orientation="vertical" aria-label="Largeur du détail" tabIndex={0}
              aria-valuenow={Math.round(rightWidth)} aria-valuemin={RIGHT_MIN} aria-valuemax={rightMax}
              className="hidden w-1.5 shrink-0 cursor-col-resize bg-border hover:bg-primary/40 focus-visible:bg-primary/60 focus-visible:outline-none xl:block"
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                resize.current = { x: event.clientX, width: rightWidth };
              }}
              onPointerMove={(event) => { if (resize.current) setRightWidth(clampRight(resize.current.width - (event.clientX - resize.current.x))); }}
              onPointerUp={() => { resize.current = null; }}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft") { event.preventDefault(); setRightWidth((value) => clampRight(value + 40)); }
                if (event.key === "ArrowRight") { event.preventDefault(); setRightWidth((value) => clampRight(value - 40)); }
              }} />
            <section aria-label="Décision sur la ligne"
              className="flex w-full min-w-0 shrink-0 flex-col bg-surface max-xl:border-t max-xl:border-border xl:w-(--decision-width)"
              style={{ "--decision-width": `${rightWidth}px` } as CSSProperties}>
              <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
                <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Décision</span>
                <IconButton label="Replier le détail" size="icon-xs" variant="ghost" icon={<PanelRightClose />} className="ml-auto" onClick={() => { setRightOpen(false); focusList(); }} />
              </div>
              {current ? (
                <LineDecision key={current.item.id} fromMeasure={!!answerId && !!contribution} line={current} level={level} guidance={guidance} acceptance={acceptance}
                  detailScaleWarnings={scaleWarnings.get(current.item.id)}
                  busy={busy} readOnly={readOnly} showSourceEvidence={versionId === null} error={lineErrors[current.item.id] ?? null} jobId={jobId}
                  draft={draft?.itemId === current.item.id ? draft.text : null} quantityRef={quantityRef}
                  onDraft={(text) => setDraft({ itemId: current.item.id, text })}
                  onCancelEntry={() => { entryFocus.current = null; setDraft(null); focusList(); }}
                  onLeaveEntry={(text) => { if (text === reviewQuantityInput(current.item)) setDraft(null); }}
                  onSaveUnit={(unit) => decide(current.item, { unit }, "Unité corrigée")}
                  onCommit={commitQuantity} onStartEntry={() => startEntry(null)}
                  onExclude={() => openExclusion(guidance?.remove_line ? duplicateExclusionReason(guidance) : "", guidance?.remove_line === true)}
                  onAccept={() => { accept(); focusList(); }}
                  onInclude={() => { include(); focusList(); }}
                  onReduce={(to, reductionTarget) => {
                    // A reduced quantity to enter is entered too: with what it rests on (TI-686 D12).
                    if (hasToEnter(current.item)) {
                      setPendingEntry({ itemId: current.item.id, quantity: to, done: "Longueur retirée",
                        expectedEvaluation: current.item.rules_evaluated_at ?? null, reductionTarget });
                      return;
                    }
                    focusList();
                    void decide(current.item, { quantity: to, reduction_target: reductionTarget }, "Longueur retirée", current.item.rules_evaluated_at ?? null);
                  }}
                  onSelectPartner={(itemId) => { focusPlanItem(itemId); focusList(); }}
                  partnerListed={(itemId) => review.lines.some((line) => line.item.id === itemId)}
                  partnerHref={targetedHref} />
              ) : (
                <p className="px-3 py-3 text-sm text-muted-foreground">{job ? "Choisissez une ligne à revoir." : null}</p>
              )}
            </section>
          </>
        ) : (
          <div className="flex w-10 shrink-0 flex-col items-center border-l border-border bg-surface pt-1 max-xl:w-full max-xl:items-end max-xl:border-l-0 max-xl:border-t max-xl:px-3">
            <IconButton label="Déplier le détail" size="icon-xs" variant="ghost" icon={<PanelRightOpen />} onClick={() => { setRightOpen(true); focusList(); }} />
          </div>
        )}
      </div>

      {justifiedItem ? (
        <VerificationJustificationDialog item={justifiedItem} busy={busy} error={lineErrors[justifiedItem.id] ?? null}
          onClose={() => { setJustification(null); requestFocusList(); }}
          onRetainPrinted={(quantity) => {
            // D17: the printed surface is saved first; the rules are computed again with it, then V is offered again.
            void decide(justifiedItem, { quantity }, "Surface écrite retenue", justifiedItem.rules_evaluated_at ?? null);
          }}
          onConfirm={(value) => {
            void decide(justifiedItem, { is_verified: true, verification_justification: value }, "Ligne acceptée avec justification",
              justifiedItem.rules_evaluated_at ?? null);
            setJustification(null);
            requestFocusList();
          }} />
      ) : null}
      {pendingEntry && enteredItem ? (
        <QuantityEntryDialog quantity={pendingEntry.quantity} unit={enteredItem.unit} busy={busy} equippedSurface={requiresEquippedSurface(enteredItem)}
          onClose={() => { setPendingEntry(null); requestFocusList(); }}
          onConfirm={(value) => {
            // Entering an hypothesis's quantity with what it rests on is the decision that includes it (TI-682 D11).
            void decide(enteredItem, { quantity: pendingEntry.quantity, quantity_entry: value, reduction_target: pendingEntry.reductionTarget,
              ...(isUndecidedHypothesis(enteredItem) || takeoffArrivalReview(enteredItem)?.category === "hypothesis"
                ? { is_excluded: false, exclusion_reason: null } : {}) }, pendingEntry.done,
              pendingEntry.expectedEvaluation);
            setPendingEntry(null);
            requestFocusList();
          }} />
      ) : null}
      {exclusion ? (
        <ExclusionReasonDialog key={exclusion.key} open count={1} defaultReason={exclusion.reason}
          onOpenChange={(open) => { if (!open) { setExclusion(null); requestFocusList(); } }}
          onConfirm={(reason) => {
            const item = items.find((entry) => entry.id === exclusion.itemId);
            if (item) void decide(item, { is_excluded: true, exclusion_reason: reason }, "Ligne exclue", exclusion.expectedEvaluation);
          }} />
      ) : null}

      {wizardOpen && job && !versionId ? (
        <TakeoffSendDialog open={wizardOpen} jobId={jobId} isAdmin={isAdmin} jobLevel={level} onOpenChange={setWizardOpen}
          onSent={handleApplied} />
      ) : null}
      {wizardOpen && job && versionId ? (
        <TakeoffApplyWizard open={wizardOpen} jobId={jobId} versionId={versionId}
          targetVersionLabel={job.version_number ? `V${job.version_number}` : null}
          includedCount={included.length}
          isSubmitting={apply.submitting} submitError={apply.error} submitErrorGuard={apply.errorGuard} onOpenChange={setWizardOpen}
          onConfirm={(payload: TakeoffApplyWizardSubmitPayload) => apply.confirm(payload)} items={items}
          sourceFileName={job.source_file_name} jobLevel={level} confidenceThreshold={threshold} isAdmin={isAdmin}
          onReturnToReview={() => setWizardOpen(false)} dpgfReviewHref={takeoffReviewHref({ projectId, jobId, versionId, reviewMode: "production", view: "dpgf" })} />
      ) : null}
    </div>
  );
}

type LineDecisionProps = {
  fromMeasure: boolean;
  line: Line;
  level: string | null;
  guidance: ZoneOverlapGuidance | null;
  acceptance: ReturnType<typeof acceptanceOf> | null;
  detailScaleWarnings?: DetailScaleWarning["details"];
  busy: boolean;
  readOnly: boolean;
  showSourceEvidence: boolean;
  error: string | null;
  jobId: string;
  draft: string | null;
  quantityRef: React.RefObject<HTMLInputElement | null>;
  onDraft: (text: string) => void;
  onCancelEntry: () => void;
  /** The field lost the focus: an entry left unchanged ends (a field passed through by Tab keeps nothing). */
  onLeaveEntry: (text: string) => void;
  onSaveUnit: (unit: string) => Promise<boolean>;
  onCommit: () => void;
  onStartEntry: () => void;
  onExclude: () => void;
  onAccept: () => void;
  /** Includes the selected line without accepting its controls. */
  onInclude: () => void;
  onReduce: (quantity: number, target: QuantityReductionTarget) => void;
  onSelectPartner: (itemId: string) => void;
  partnerListed: (itemId: string) => boolean;
  partnerHref: (jobId: string, itemId: string) => string;
};

function LineDecision({ line, fromMeasure, level, guidance, acceptance, detailScaleWarnings, busy, readOnly, showSourceEvidence, error, jobId, draft, quantityRef, onDraft, onCancelEntry,
  onLeaveEntry, onSaveUnit, onCommit, onStartEntry, onExclude, onAccept, onInclude, onReduce, onSelectPartner, partnerListed, partnerHref }: Readonly<LineDecisionProps>) {
  const { item } = line;
  const toEnter = line.rule_failures.some((failure) => failure.rule === "non_observable") || hasToEnter(item);
  const equipped = requiresEquippedSurface(item);
  const quantity = reviewQuantityInput(item);
  const otherReasons = line.reasons.filter((reason) => reason !== "rule_failed");
  const hypothesis = isUndecidedHypothesis(item);
  const alternative = isUnselectedVectorReading(item);
  // A reading not retained is excluded: nothing of it is counted, so no coverage is asked of it.
  const coverage = alternative ? null : zoneCoverageGuidance(item);
  const disabled = busy || readOnly;
  const confidence = lineConfidence(item);
  // The failed rules are shown below with their reason; the confidence lists the others (the doubts of its reading).
  const confidenceReasons = confidence.reasons.filter(reason => !line.rule_failures.some(failure => failure.reason === reason)
    && !item.rule_results?.some(failure => failure.code === "AREA_PRINTED_BASIS_TO_DECLARE" && failure.reason === reason));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-3 text-sm max-xl:wrap-anywhere">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-foreground">{item.designation}</h2>
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Badge size="sm" variant={line.tier === "rejected" ? "danger" : "warning"}>{line.tier === "rejected" ? "Rejetée" : line.arrival ? "À inclure" : hypothesis ? "Hypothèse" : "Incertaine"}</Badge>
            {line.arrival ? <span>{TARGETED_REVIEW_CATEGORY_LABELS[line.arrival.category]}</span> : null}
            <span>Confiance {({ high: "élevée", medium: "moyenne", low: "faible" } as const)[confidence.level]}</span>
            {item.source_page !== null ? <span>· p. {item.source_page}</span> : null}
            {item.is_verified ? <Badge size="sm" variant="info">Acceptée</Badge> : null}
          </p>
          {confidenceReasons.length > 0 ? (
            <ul aria-label="Raisons du niveau de confiance" className="list-disc space-y-0.5 pl-5 text-xs text-foreground-secondary">
              {confidenceReasons.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          ) : null}
          {showSourceEvidence && item.evidence ? <p className="text-xs text-foreground-secondary">{item.evidence}</p> : null}
        </div>

        <div className="space-y-1">
          <label htmlFor={`targeted-quantity-${item.id}`} className="text-xs font-medium text-foreground-secondary">
            {equipped ? "Surface réellement équipée" : toEnter ? "Quantité à saisir" : "Quantité"}
          </label>
          <div className="flex items-center gap-2 max-sm:flex-wrap">
            <Input id={`targeted-quantity-${item.id}`} ref={quantityRef} size="sm" inputMode="decimal" className="w-32 font-mono tabular-nums"
              value={draft ?? quantity} readOnly={draft === null || disabled} aria-describedby={`targeted-quantity-hint-${item.id}`}
              onFocus={() => { if (draft === null && !disabled) onStartEntry(); }}
              onChange={(event) => onDraft(event.target.value)}
              onBlur={(event) => onLeaveEntry(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === "Enter") { event.preventDefault(); onCommit(); }
                if (event.key === "Escape") { event.preventDefault(); onCancelEntry(); }
              }} />
            <TargetedReviewUnit designation={item.designation} unit={item.unit} busy={busy} error={error} save={onSaveUnit}
              disabled={disabled || (draft !== null && draft !== quantity)} />
            {/* Pressing it keeps the focus in the field: its blur would end an unchanged entry before the click (Codex #162). */}
            {draft !== null ? (
              <Button size="xs" onMouseDown={(event) => event.preventDefault()} onClick={onCommit} disabled={disabled} aria-keyshortcuts="Enter">
                Enregistrer<Kbd>Entrée</Kbd>
              </Button>
            ) : null}
          </div>
          {item.quantity_entry_category ? (
            <p className="text-xs text-foreground-secondary">{`Saisie : ${quantityEntryLabel(item.quantity_entry_category, item.quantity_entry_note)}`}</p>
          ) : null}
          <p id={`targeted-quantity-hint-${item.id}`} className="text-xs text-muted-foreground">
            {equipped
              ? "Saisissez la surface réellement équipée, puis indiquez le document ou le calcul qui la justifie."
              : toEnter
              ? "Le plan ne montre pas cette quantité : saisissez-la ou confirmez celle-ci (Entrée), puis dites ce qui la fonde. Accepter (V) ne la règle pas."
              : item.rules_stale
                ? "Règles à recalculer : Entrée, même sans changer la quantité, relance le calcul."
                : "Saisie directe (un chiffre) ou F2, puis Entrée ; Échap annule. Les règles sont recalculées à l’enregistrement."}
          </p>
        </div>

        <section aria-label="Raisons" className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Raisons</h3>
          {detailScaleWarnings?.length ? (
            <Alert variant="warning">
              <AlertTitle>Échelle du plan de détail</AlertTitle>
              <ul className="mt-1 space-y-1 break-words">
                {detailScaleWarnings.map(({ file_name, page, reason }) => (
                  <li key={JSON.stringify([file_name, page, reason])}>
                    {file_name} (p. {page}) · {reason === "no_scale" ? "Échelle manquante" : "Échelle ambiguë (plusieurs échelles lues)"}
                  </li>
                ))}
              </ul>
              <p className="mt-1">Vous pouvez poursuivre la revue et appliquer le métré au devis.</p>
            </Alert>
          ) : null}
          {line.arrival || hypothesis || alternative ? (
            <p className="text-foreground-secondary">{line.arrival?.reason ?? (item.exclusion_reason ? exclusionReasonText(item.exclusion_reason) : null)}</p>
          ) : line.tier === "uncertain" && !detailScaleWarnings?.length ? (
            <p className="text-foreground-secondary">Confiance moyenne : contrôlez la ligne, puis acceptez-la (V) ou corrigez-la.</p>
          ) : null}
          {otherReasons.map((reason) => (
            <p key={reason} className="text-foreground-secondary">{APPLY_GUARD_REASON_LABELS[reason]}</p>
          ))}
          <ul className="space-y-2">
            {line.rule_failures.map((failure) => (
              <li key={failure.rule} className="rounded-md border border-danger-border bg-danger-light px-2 py-1.5">
                <p className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-foreground">{TAKEOFF_RULE_LABELS[failure.rule]}</span>
                  {!fromMeasure && <code className="rounded bg-surface px-1 font-mono text-[11px] text-muted-foreground">{failure.code}</code>}
                </p>
                <p className="mt-0.5 text-xs text-foreground-secondary">{failure.reason}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{alternative ? "Lecture non retenue au devis." : failure.acceptable
                  ? acceptanceReasonRule(failure) ? "Accepter (V) exige un motif." : "Accepter (V) lève cet échec."
                  : failure.code === "DN_NETWORK_MATERIAL_BLOCKED" ? "Bloqué : V ne lève pas cet échec. Forçage administrateur uniquement."
                    : failure.code === "SCALE_DIMENSION_SCOPE_UNLOCATED" ? "Surface à situer sur le plan pour retenir la quantité."
                    : "À saisir : accepter (V) ne lève pas cet échec."}</p>
              </li>
            ))}
          </ul>
        </section>

        {guidance && guidance.kind !== "resolved" ? (
          <section aria-label="Doublon entre zones" className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Doublon entre zones</h3>
            {guidance.stale ? (
              <p role="status" className="text-xs text-warning">
                Règles à recalculer : ce doublon a peut-être déjà été réglé (longueur retirée, ligne exclue). Rien n’est proposé avant le nouveau calcul.
              </p>
            ) : null}
            {guidance.kind === "unregistered" ? (
              <p className="text-xs text-foreground-secondary">Les plans du niveau ne se superposent pas : aucun tronçon commun n’a pu être mesuré. Acceptez la ligne (V) une fois vérifiée, ou excluez-la.</p>
            ) : (
              <p className="text-foreground-secondary">
                {guidance.kind === "candidate" ? "Longueur commune à comparer" : guidance.kind !== "pair" ? "Longueur dessinée par les autres lignes"
                  : guidance.reduction_uncertain || guidance.partners.some((partner) => partner.differs) ? "Longueur dessinée au même endroit" : "Longueur comptée deux fois"} :{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">{metres(guidance.overlap_m ?? 0)}</span>
              </p>
            )}
            {guidance.kind !== "unregistered" && guidance.partners.some((partner) => partner.differs) ? (
              <p className="text-xs text-foreground-secondary">
                Une autre page dessine ce tronçon au même endroit avec une autre lecture : même tronçon mal lu sur l’une des pages,
                ou deux tuyaux distincts. {alternative ? "Comparez les tracés avant de retenir cette lecture."
                  : "Corrigez ou excluez la ligne mal lue ; si ce sont deux tuyaux, acceptez (V) une fois vérifié."}
              </p>
            ) : null}
            {guidance.kind !== "unregistered" && guidance.kind !== "candidate" && !guidance.reduction_uncertain && guidance.partners.some((partner) => partner.plan === "enlarged") ? (
              <p className="text-xs text-foreground-secondary">
                Cette ligne est sur le plan d’ensemble : le plan agrandi fait foi dans son périmètre. La longueur
                commune se retire de cette ligne, pas de celle du plan agrandi.
              </p>
            ) : null}
            {guidance.kind !== "unregistered" && guidance.kind !== "candidate" && guidance.partners.some((partner) => partner.plan === "overview") ? (
              <p className="text-xs text-foreground-secondary">
                Cette ligne est sur le plan agrandi, qui fait foi dans son périmètre : la correction revient à la
                ligne du plan d’ensemble.
              </p>
            ) : null}
            {guidance.kind === "candidate" ? <p className="text-xs text-foreground-secondary">Lecture non retenue : comparez les plans avant d’inclure cette ligne dans le devis.</p> : null}
            {guidance.partners.length > 0 ? (
              <ul aria-label="Lignes des autres zones" className="space-y-1">
                {guidance.partners.map((partner) => (
                  <li key={partner.item_id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1 text-xs">
                    <Badge size="sm" variant="outline">{partner.zone ?? "Autre page"}</Badge>
                    <span className="min-w-0 flex-1 truncate" title={partner.designation}>{partner.designation}</span>
                    {partner.plan ? <Badge size="sm" variant="outline">{partner.plan === "enlarged" ? "Plan agrandi" : "Plan d’ensemble"}</Badge> : null}
                    {partner.differs ? (
                      <Badge size="sm" variant="warning">
                        Lu autrement : {partner.differs.map((difference) => ZONE_OVERLAP_DIFFERENCE_LABELS[difference]).join(", ")}
                      </Badge>
                    ) : null}
                    <span className="shrink-0 font-mono tabular-nums">{metres(partner.overlap_m)}</span>
                    {partner.job_id === jobId ? (
                      partnerListed(partner.item_id)
                        ? <Button size="xs" variant="link" onClick={() => onSelectPartner(partner.item_id)}>Voir</Button>
                        : <span className="shrink-0 text-muted-foreground">Hors de cette liste</span>
                    ) : (
                      <Link href={partnerHref(partner.job_id, partner.item_id)} className="shrink-0 text-primary underline-offset-4 hover:underline">
                        Ouvrir {partner.zone ?? "l’autre zone"}
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
            {guidance.reduction_uncertain ? (
              <p className="text-xs text-foreground-secondary">Vérifiez les quantités des lignes concernées : une réduction enregistrée peut déjà couvrir cette longueur.</p>
            ) : guidance.kind === "group" ? (
              <p className="text-xs text-foreground-secondary">
                Groupe de {guidance.group_size} lignes : une correction de quantité ne règle pas un groupe. Chaque ligne se tranche :
                {guidance.remove_line
                  ? " celle-ci est entièrement dessinée sur d’autres zones, retirez-la du métré."
                  : ` ${metres(guidance.own_m ?? 0)} de celle-ci ne sont dessinés sur aucune autre zone : ne l’excluez pas, acceptez-la (V) une fois vérifiée.`}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {guidance.reduce_to !== null && guidance.reduction_target ? (
                <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onReduce(guidance.reduce_to!, guidance.reduction_target!)}>
                  Retirer {metres(guidance.overlap_m ?? 0)} (→ {quantityText(guidance.reduce_to)} {item.unit})
                </Button>
              ) : null}
              {guidance.remove_line ? (
                <Button size="sm" variant="secondary" disabled={disabled} onClick={onExclude} aria-keyshortcuts="E">Retirer la ligne<Kbd>E</Kbd></Button>
              ) : null}
            </div>
          </section>
        ) : null}

        {coverage ? (
          <section aria-label="Couverture des plans agrandis" className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Couverture des plans agrandis</h3>
            {coverage.stale ? (
              <p role="status" className="text-xs text-warning">Règles à recalculer : rien n’est proposé avant le nouveau calcul.</p>
            ) : null}
            <p className="text-foreground-secondary">
              Longueur encore comptée que le plan agrandi ne dessine pas :{" "}
              <span className="font-mono font-semibold tabular-nums text-foreground">{metres(coverage.uncovered_m)}</span>
            </p>
            <p className="text-xs text-foreground-secondary">
              Cette ligne est sur le plan d’ensemble : à indice cohérent, le plan agrandi fait foi dans son périmètre. Retirez cette
              longueur si le tronçon n’existe pas ; acceptez (V) la ligne s’il existe et manque au plan agrandi.
                {coverage.whole ? " Rien ne resterait de cette ligne : excluez-la si le tronçon n’existe pas." : ""}
            </p>
            {coverage.reduce_to !== null && coverage.reduction_target ? (
              <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onReduce(coverage.reduce_to!, coverage.reduction_target!)}>
                Retirer {metres(coverage.uncovered_m)} (→ {quantityText(coverage.reduce_to)} {item.unit})
              </Button>
            ) : null}
          </section>
        ) : null}

        {!fromMeasure && <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Résultats des règles (JSON)</summary>
          <pre className="mt-1 max-h-64 overflow-auto rounded-md border border-border bg-surface-subtle p-2 font-mono text-[11px] leading-snug">
            {JSON.stringify({ rule_results: item.rule_results ?? [], rules_stale: item.rules_stale ?? false, rules_evaluated_at: item.rules_evaluated_at ?? null }, null, 2)}
          </pre>
        </details>}
      </div>

      <div className="shrink-0 space-y-2 border-t border-border bg-surface p-3">
        {error ? <Alert variant="danger" className="px-3 py-2 text-xs">{error}</Alert> : null}
        {readOnly ? <p className="text-xs text-muted-foreground">Ce métré est accessible en lecture seule.</p> : null}
        <div role="toolbar" aria-label="Décisions" className="flex flex-wrap gap-2">
          <Button size="sm" variant="danger" disabled={disabled} onClick={onExclude} aria-keyshortcuts="E">Exclure<Kbd>E</Kbd></Button>
          <Button size="sm" variant="outline" disabled={disabled} onClick={onStartEntry} aria-keyshortcuts="F2">{toEnter ? "Saisir" : "Corriger"}<Kbd>F2</Kbd></Button>
          {(line.arrival || hypothesis || alternative) && !toEnter ? (
            <Button size="sm" variant="secondary" disabled={disabled} onClick={onInclude} aria-keyshortcuts="I">Inclure<Kbd>I</Kbd></Button>
          ) : null}
          <Button size="sm" variant="primary" disabled={disabled || !acceptance?.enabled} onClick={onAccept} aria-keyshortcuts="V">Accepter<Kbd>V</Kbd></Button>
        </div>
        {acceptance && !acceptance.enabled && acceptance.reason && level !== null ? (
          <p className="text-xs text-muted-foreground">{acceptance.reason}</p>
        ) : null}
      </div>
    </div>
  );
}
