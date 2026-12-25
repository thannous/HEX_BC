"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import useSWR from "swr";

import { useToast } from "@/components/feedback/toast-provider";
import { uiString } from "@/components/i18n/ui-copy";
import { LoadingState } from "@/components/layout/loading-state";
import type { TakeoffApplyWizardSubmitPayload } from "@/components/takeoff/TakeoffApplyWizard";
import { ExclusionReasonDialog } from "@/components/takeoff/review/ExclusionReasonDialog";
import { QuantityEntryDialog } from "@/components/takeoff/review/QuantityEntryDialog";
import { QuestionsWaiting } from "@/components/takeoff/review/questions/QuestionsWaiting";
import { useQuestionList } from "@/components/takeoff/review/questions/useQuestionList";
import { TakeoffPageSurfaceBases } from "@/components/takeoff/review/TakeoffPageSurfaceBases";
import { TakeoffPagesAlreadyInEstimateBanner, pagesToShow, useTakeoffJobPageContributions } from "@/components/takeoff/review/TakeoffPagesAlreadyInEstimate";
import { TakeoffReviewPolicyPanel, importantReviewItemIds, reviewPostsToCheck, reviewSourceGaps, useTakeoffReviewContext,
} from "@/components/takeoff/review/TakeoffReviewPolicyPanel";
import { TakeoffRulesRecoveryNote, useTakeoffRulesRecovery } from "@/components/takeoff/review/TakeoffRulesRecovery";
import { SEND_CONTEXT_CHANGED_LABEL, TakeoffSendContextNotice, sendContextChangedItemIds } from "@/components/takeoff/review/TakeoffSendContextNotice";
import { TakeoffUnmeasuredQuantities, takeoffUnmeasuredQuantityMessages } from "@/components/takeoff/review/TakeoffUnmeasuredQuantities";
import { TargetedReviewBulkInclude, type IncludeReviewResult } from "@/components/takeoff/review/TargetedReviewBulkInclude";
import { TargetedReviewDecision } from "@/components/takeoff/review/TargetedReviewDecision";
import { TargetedReviewFilterBar } from "@/components/takeoff/review/TargetedReviewFilters";
import {
  useTargetedPanelTitles, TargetedReviewCoveragePoint, TargetedReviewQuestions, TargetedReviewSend, TargetedReviewStrip,
  TargetedReviewWorkspace, targetedCoverageCount, useTargetedPanels, type TargetedCoveragePoint,
} from "@/components/takeoff/review/TargetedReviewFrame";
import { TargetedReviewLines } from "@/components/takeoff/review/TargetedReviewLines";
import { hasToEnter, parseQuantity, replaceAddress, reviewQuantityInput, type TargetedLine } from "@/components/takeoff/review/targeted-review-entry";
import { useItemListSend } from "@/components/takeoff/item-send/useItemListSend";
import { useTakeoffApplyConfirm, useTakeoffLowConfidenceThreshold } from "@/components/takeoff/review/useTakeoffReviewSupport";
import { VerificationJustificationDialog } from "@/components/takeoff/review/VerificationJustificationDialog";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WorkspaceNotes, bareKeyMayDecide, type WorkspaceNotesEntry } from "@/components/workspace";
import { useUserContext } from "@/lib/auth/user-context";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { TAKEOFF_ALREADY_SENT_MESSAGE, TAKEOFF_CROSS_JOB_COMPARISON_DEFERRED, TAKEOFF_CROSS_JOB_COMPARISON_LABEL } from "@/lib/takeoff/apply-readiness";
import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { fetchTakeoffDpgfSummary, fetchTakeoffReview, isTakeoffApiError, patchTakeoffItems, saveTakeoffPageBasis } from "@/lib/takeoff/client";
import { hasBlockingTakeoffDpgfExceptions } from "@/lib/takeoff/dpgf-review-guards";
import { hasBlockingTakeoffAnomaly } from "@/lib/takeoff/guards";
import { isUndecidedHypothesis, takeoffHypothesisCause } from "@/lib/takeoff/hypothesis";
import { fetchMeasureReview } from "@/lib/takeoff/item-table-client";
import type { PageSurfaceBasis } from "@/lib/takeoff/page-surface-basis";
import { takeoffPreparationSchema } from "@/lib/takeoff/preparation";
import { requiresEquippedSurface } from "@/lib/takeoff/quantity-policy";
import type { QuantityEntryCategory } from "@/lib/takeoff/quantity-entry";
import type { QuantityReductionTarget } from "@/lib/takeoff/quantity-reductions";
import { takeoffItemDetailHref, takeoffReviewHref } from "@/lib/takeoff/review-href";
import type { DetailScaleWarning } from "@/lib/takeoff/review-context-contracts";
import { isSquareMetreUnit } from "@/lib/takeoff/vectors/room-outline-summary";
import { withRuleStates } from "@/lib/takeoff/rules/rule-states";
import { requiresAcceptanceReason } from "@/lib/takeoff/rules/verification";
import {
  LOT_VALUE_PREFIX,
  filterTargetedReview,
  readTargetedReviewFilters,
  takeoffPricingIndex,
  targetedReviewFacts,
  targetedReviewSubNetworkNames,
  writeTargetedReviewFilters,
  type TargetedReviewFilters,
} from "@/lib/takeoff/targeted-review-filters";
import { acceptanceOf, duplicateExclusionReason, targetedReviewLines, zoneOverlapGuidance } from "@/lib/takeoff/targeted-review";
import { TAKEOFF_ITEM_BATCH_MAX, type TakeoffItemBulkSelection, type TakeoffItemPatchField, type TakeoffJobDetailResponse,
  type TakeoffJobItem } from "@/lib/takeoff/types";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { isUnselectedVectorReading } from "@/lib/takeoff/vectors/alternatives";
import { plural } from "@/lib/text/plural";
import { asRecord } from "@/lib/value-guards";

import styles from "./targeted-review.module.css";

// Targeted review of a takeoff job (TI-664 step 4), an atelier screen (docs/design/workspace.md), sibling of the item's
// detail: only the lines the apply guard rejects or finds uncertain (lib/takeoff/targeted-review.ts), one decision at a
// time, each saved at once and read back with the rule state of its partners (PATCH rule_states). At the left, the
// lines and their filters (TI-701, D13: the view, « Gros montants », « Hypothèses », « Non chiffré », network or lot,
// level or zone, plan and revision; kept in the address), and under them « Couverture », its points told by one note
// over the plan. On the table, the plan and its vector reading (TI-662, level C), the line in focus. At the right, as
// wide as the member keeps it, its reasons, the Z1/Z2 duplicate (length counted twice,
// the other zone's line) and its decisions: exclude (E, with a reason), correct (direct entry, Q or F2), accept (V),
// include (I), enter a quantity the plan cannot show (with what it rests on, TI-686 D12: QuantityEntryDialog). The
// sending is the strip's one action. Level C lays all of it in the vector reading's own frame (its workshop), which
// draws the plan, its tools and its panels; other levels, and the time it loads, in the review's own.

const TakeoffApplyWizard = dynamic(
  () => import("@/components/takeoff/TakeoffApplyWizard").then((module) => module.TakeoffApplyWizard),
  { ssr: false, loading: () => <LoadingState label="Chargement des options d’application…" /> }
);
// Lot 2 M2: a takeoff of the affaire without a version is sent through its own preview (destination chosen there).
const TakeoffSendDialog = dynamic(
  () => import("@/components/takeoff/takeoff-send/TakeoffSendDialog").then((module) => module.TakeoffSendDialog),
  { ssr: false }
);
// Lazy rather than dynamic: the review's own frame stands in while it loads (Suspense), the lines mounted once.
const TakeoffVectorViewer = lazy(() => import("@/components/takeoff/review/TakeoffVectorViewer")
  .then((module) => ({ default: module.TakeoffVectorViewer })));

type Job = TakeoffJobDetailResponse["job"];
const SEND_STATUS_ID = "targeted-review-send-status";
// What holds the send for a moment, not something the member settles: neutral notes, which leave in « Plan seul ».
const LOADING_JOB = "Chargement du métré…";
const READ_ONLY_SENTENCE = "Ce métré est accessible en lecture seule.";
const SAVING = "Enregistrement en cours…";
const LOADING_DPGF = "Chargement du rapprochement DPGF…";
const PASSING_SEND_STATES: ReadonlySet<string> = new Set([LOADING_JOB, SAVING, LOADING_DPGF]);
const DECISION_WIDTH = { initial: 420, min: 340, max: 720 };
const NO_LOCATION = "Aucun emplacement repéré pour cette ligne sur cette page.";

/** Scrolls a line into view, clear of the filters pinned above the rows (« nearest » alone leaves it under them). */
function revealLine(id: string) {
  const row = document.getElementById(`targeted-line-${id}`);
  if (!row) return;
  row.scrollIntoView?.({ block: "nearest" });
  const filters = row.closest("[data-targeted-lines]")?.querySelector("[data-targeted-filters]");
  const hidden = filters ? filters.getBoundingClientRect().bottom - row.getBoundingClientRect().top : 0;
  let scroller = row.parentElement;
  while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
  if (hidden > 0 && scroller) scroller.scrollTop -= hidden;
}

/** Whether an element can take the focus now: in the page, in no folded panel (hidden), drawn. */
function canTakeFocus(element: HTMLElement) {
  return element.isConnected && element.closest("[hidden], [inert]") === null
    && (typeof element.checkVisibility !== "function" || element.checkVisibility());
}

export function TakeoffTargetedReview({ jobId, versionId, projectId, canEdit = true, viewerKey = "", drawingCheck = false }: Readonly<{
  jobId: string; versionId: string | null; projectId: string; canEdit?: boolean;
  /** The member and their tenant: the activity of this analysis's request is theirs alone. */
  viewerKey?: string;
  /** Whether « Contrôle du dessin » is offered here: the company has it, and this member may ask. */
  drawingCheck?: boolean;
}>) {
  const titles = useTargetedPanelTitles();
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
  /** The line opened from a doubt of the drawing check, which the list may not hold: it does while in focus, until it is accepted. */
  const [openedId, setOpenedId] = useState<string | null>(null);
  // Where the line in focus was last seen in the list: its index and the line that followed it (or preceded it, last).
  const [position, setPosition] = useState<{ index: number; nextId: string | null }>({ index: 0, nextId: null });
  const [exclusion, setExclusion] = useState<{ itemId: string; reason: string; key: number; expectedEvaluation?: string | null } | null>(null);
  const [draft, setDraft] = useState<{ itemId: string; text: string } | null>(null);
  // The line V is being justified for (TI-685, TI-686 D9), read live from the lines: a quantity retained from the dialog
  // comes back with its new results.
  const [justification, setJustification] = useState<{ itemId: string } | null>(null);
  // A quantity to enter waiting for what it rests on (TI-686 D12): saved only with its category.
  const [pendingEntry, setPendingEntry] = useState<{
    itemId: string;
    quantity: number;
    done: string;
    expectedEvaluation?: string | null;
    reductionTarget?: QuantityReductionTarget;
    initialCategory?: QuantityEntryCategory;
    initialNote?: string;
    key?: string;
  } | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  // The note over the plan is drawn by the loading frame, then by the reading's: unfolded in the one, it is in the other.
  const notesUnfolded = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const questionsAsked = searchParams.get("questions");
  const panels = useTargetedPanels(rootRef, searchParams.get("surface") ? searchParams.toString() : null, selectedId !== null, questionsAsked !== null);
  const setPanel = panels.set;
  // What the plan leaves to name, counted in the strip: the same reading as the panel's (questions/useReviewQuestions.tsx).
  const { data: questions, error: questionsError } = useQuestionList(jobId, job?.level === "C");
  const hasQuestions = questions ? questions.questions.length + questions.answered.length + questions.aside.length > 0 : Boolean(questionsError);
  // The decision column's width, kept from line to line (main's « Largeur du détail »).
  const [decisionWidth, setDecisionWidth] = useState(DECISION_WIDTH.initial);
  const endResize = { label: "Largeur du détail", value: decisionWidth, min: DECISION_WIDTH.min, max: DECISION_WIDTH.max, onChange: setDecisionWidth };
  const [providerMeta, setProviderMeta] = useState<Record<string, unknown> | null>(null);
  const [unmeasuredQuantities, setUnmeasuredQuantities] = useState<string[]>([]);
  const listRef = useRef<HTMLUListElement | null>(null);
  const shownLine = useRef<string | null>(null);
  // The list mounts again when the reading's frame takes over from the review's own: it takes back a focus nothing
  // holds, without scrolling (the browser would bring the list's top under the pinned filters, its first lines with it),
  // and shows the line in focus (an address's line, on a cold load, is chosen while the reading still loads) once the
  // frame has laid its panels out.
  const attachList = useCallback((node: HTMLUListElement | null) => {
    listRef.current = node;
    if (!node) return;
    if (document.activeElement === null || document.activeElement === document.body) node.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => { if (shownLine.current) revealLine(shownLine.current); });
    return () => cancelAnimationFrame(frame);
  }, []);
  const quantityRef = useRef<HTMLInputElement>(null);
  // TI-682 lot D: the pages of this takeoff another takeoff already brought into the estimate (a warning, no decision).
  // Read again once applied here: the estimate then holds this takeoff's lines.
  const pagesInEstimate = useTakeoffJobPageContributions(jobId, versionId, { applied: job?.status === "applied" });

  useEffect(() => {
    const controller = new AbortController();
    void fetchTakeoffReview(jobId, { signal: controller.signal }).then((detail) => {
      setJob(detail.job);
      setItems(detail.items.data);
      setProviderMeta(detail.result?.provider_meta ?? null);
      setUnmeasuredQuantities(takeoffUnmeasuredQuantityMessages(detail.result?.warnings));
    }, (error: unknown) => {
      if (!controller.signal.aborted) setLoadError(userErrorMessage(error, "Impossible de charger le métré."));
    });
    return () => controller.abort();
  }, [jobId]);

  useEffect(() => {
    if (!versionId) return;
    const controller = new AbortController();
    setDpgf((previous) => ({ ...previous, loading: true }));
    // The application refuses DPGF links still to settle: read as the review reads them.
    void fetchTakeoffDpgfSummary(jobId, { version_id: versionId, view: "all" }, { signal: controller.signal }).then((response) => {
      if (controller.signal.aborted) return;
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
    if (loaded) listRef.current?.focus({ preventScroll: true });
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
  const detailScaleIds = useMemo(() => new Set(scaleWarnings.keys()), [scaleWarnings]);
  const review = useMemo(() => targetedReviewLines(items, threshold, level, [...importantIds, ...scaleWarnings.keys()], openedId),
    [items, level, threshold, importantIds, scaleWarnings, openedId]);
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
  const subNetworks = useMemo(() => targetedReviewSubNetworkNames(review.lines), [review.lines]);
  // The line being edited is never hidden (TI-721's rule): a quantity typed, a dialog open, a decision being saved, or
  // a line opened on purpose while in focus.
  const editingId = draft?.itemId ?? pendingEntry?.itemId ?? justification?.itemId ?? exclusion?.itemId
    ?? (selectedId !== null && saving.has(selectedId) ? selectedId : null);
  const keepId = editingId ?? (selectedId !== null && pinnedId === selectedId ? selectedId : null);
  const filtered = useMemo(() => filterTargetedReview(facts, filters, { available, kept: keepId }), [available, facts, filters, keepId]);
  const visible = useMemo(() => {
    const byId = new Map(review.lines.map((line) => [line.item.id, line]));
    return pricingPending ? [] : filtered.visible.map((id) => byId.get(id) as TargetedLine);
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
    // From a doubt, a line of its sheet is next if there is one: the other doubts are there.
    const { item: chosen } = visible[selectedIndex], beside = chosen.id === openedId && visible.find(({ item }) => item !== chosen
      && item.source_page === chosen.source_page && item.source_file_name === chosen.source_file_name);
    const nextId = (beside || visible[selectedIndex + 1] || visible[selectedIndex - 1])?.item.id ?? null;
    if (position.index !== selectedIndex || position.nextId !== nextId) setPosition({ index: selectedIndex, nextId });
  } else if (job && !pricingPending && !(selectedId && saving.has(selectedId))) {
    const next = (visible.some((line) => line.item.id === position.nextId) ? position.nextId : null)
      ?? visible[Math.min(position.index, visible.length - 1)]?.item.id ?? null;
    if (next !== selectedId) setSelectedId(next);
  }
  // Keep the focused line in view when the job loads or the user moves the selection (and when the list mounts again).
  useEffect(() => {
    shownLine.current = selectedId;
    if (selectedId) revealLine(selectedId);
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
  if (openedId !== null && selectedId !== openedId) setOpenedId(null);
  const current: TargetedLine | null = review.lines.find((line) => line.item.id === selectedId) ?? null;
  const guidance = current ? zoneOverlapGuidance(current.item) : null;
  // Accepted before the check, a line whose doubt is wrong is accepted again: nothing else would answer it.
  const isDoubted = current !== null && current.item.id === openedId;
  const acceptance = current ? acceptanceOf(isDoubted ? { ...current.item, is_verified: false } : current.item, level) : null;
  const justifiedItem = justification ? items.find((item) => item.id === justification.itemId) ?? null : null;
  const enteredItem = pendingEntry ? items.find((item) => item.id === pendingEntry.itemId) ?? null : null;

  const applied = job?.status === "applied";
  const readOnly = !canEdit || !job || job.status !== "completed";
  // One decision at a time: a partner's guidance is read from the answer of the decision before it, never guessed.
  const busy = saving.size > 0;

  const patchDecisions = useCallback(async (request: Parameters<typeof patchTakeoffItems>[1]) => {
    const response = await patchTakeoffItems(jobId, request);
    if (response.rule_states_refresh_required) {
      const detail = await fetchTakeoffReview(jobId);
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
        // Another doubt may have been opened while this line was being saved: it keeps its own.
        if (fields.is_verified) setOpenedId((opened) => (opened === item.id ? null : opened));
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
      const detail = await fetchTakeoffReview(jobId).catch(() => {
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

  // Where the keys act after a decision or a cancelled entry: the list when it can take the focus; folded away (under
  // 64rem one sheet shows at a time), the open « Décision », a named pane of the frame that shows the line the keys act
  // on; else the plan's canvas. Each is a pane of the frame (F6 goes on from it) where bare keys decide; never the field
  // or the button the focus came from: a field refuses bare keys. The selected line is kept in view by revealLine: the
  // focus itself never scrolls the list.
  const workTarget = useCallback(() => {
    const list = listRef.current;
    if (list && canTakeFocus(list)) return list;
    const frame = rootRef.current?.querySelector<HTMLElement>("[data-workspace]");
    const decision = frame?.querySelector<HTMLElement>('[data-workspace-panel="poste"]');
    if (decision && canTakeFocus(decision) && decision.querySelector("h2 [aria-expanded=true]")) return decision;
    return frame?.querySelector<HTMLElement>(":scope > [role=region][tabindex='-1']") ?? rootRef.current;
  }, []);
  const focusList = useCallback(() => workTarget()?.focus({ preventScroll: true }), [workTarget]);
  const requestFocusList = () => setTimeout(focusList, 0);
  // The field takes the focus once the entry has rendered (an effect, never an animation frame: a page the browser
  // does not paint would hold it). Until then (entryFocus set), the keys typed on the list go to the entry. The
  // decision panel opens to show it.
  const entryFocus = useRef<"select" | "end" | null>(null);
  const startEntry = useCallback((text: string | null) => {
    if (!current || readOnly || busy) return;
    entryFocus.current = text === null ? "select" : "end";
    setPanel("poste", true);
    setDraft({ itemId: current.item.id, text: text ?? reviewQuantityInput(current.item) });
  }, [busy, current, readOnly, setPanel]);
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
  }, [current, decide, draft, focusList]);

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

  /** A doubt of the drawing check opens its line: nothing is filled in nor saved, the member decides it as any other. */
  function openDoubtedLine(itemId: string) {
    // Decided since the doubt was read, here or by a colleague, the line has no place in this review: the focus would fall on another one.
    if (!targetedReviewLines(items, threshold, level, [], itemId).lines.some(({ item }) => item.id === itemId)) {
      toast.info({ title: "Cette ligne a été décidée depuis.", description: "Si son doute reste affiché, rechargez la page." });
      return false;
    }
    focusPlanItem(itemId);
    setOpenedId(itemId);
    // Under 64rem, its sheet gives the plan back; wider, the decision is beside it.
    if (panels.layout === "overlay") setPanel("check", false);
    else setPanel("poste", true);
    requestFocusList();
    return true;
  }

  // The line the keys now act on, said once: the list says it itself while it holds the focus (its active option);
  // from anywhere else (« Décision » under 64rem), this polite status in the panel does.
  const [lineAnnouncement, setLineAnnouncement] = useState("");
  const move = (delta: number) => {
    if (visible.length === 0) return;
    const index = selectedIndex < 0 ? 0 : Math.min(visible.length - 1, Math.max(0, selectedIndex + delta));
    setLineAnnouncement(document.activeElement === listRef.current ? ""
      : `Ligne ${index + 1} sur ${visible.length} : ${visible[index].item.designation}`);
    chooseReviewLine(visible[index].item.id);
    setDraft(null);
  };

  // E, V, Q (or F2), a digit and the arrows act on the line in focus, from the work of this screen (or a focus lost to the page
  // after a decision removed its button): the frame's rule for bare keys says from where, as on every tool screen.
  const onKeyDown = (event: KeyboardEvent) => {
    // While the questions are asked, no line shows: no key decides one unseen. Asked by the address, they hide nothing
    // before their list is read, nor when it holds none.
    if ((level === "C" && panels.open.questions && hasQuestions) || exclusion || justifiedItem || enteredItem || wizardOpen || !bareKeyMayDecide(event, rootRef.current)) return;
    const target = event.target as HTMLElement;
    const key = event.key;
    const entry = current && draft?.itemId === current.item.id && entryFocus.current !== null
      && (target === listRef.current || target === rootRef.current || target === document.body || target === workTarget()) ? draft : null;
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
    } else if (key === "F2" || key === "q" || key === "Q") {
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
  // Escape on the list cancels an entry under way, as it always did, and nothing else: the reading's frame would fold
  // the panel it is pressed in. Handled here, before the frame; marked, so the document's listener leaves it.
  const onListKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>) => {
    if (event.key !== "Escape" || event.target !== event.currentTarget) return;
    keyHandler.current(event.nativeEvent);
    event.preventDefault();
  };

  // Sent: the hook says it in a toast and lands in the estimate table; the review only records it.
  const handleApplied = useCallback(() => {
    setWizardOpen(false);
    setJob((previous) => (previous ? { ...previous, status: "applied" } : previous));
  }, []);
  const apply = useTakeoffApplyConfirm({ jobId, versionId, onApplied: handleApplied });
  // A plan read against the list of items is sent item by item (lot 4): today's send refuses it, so it is not offered.
  const reviewHref = takeoffReviewHref({ projectId, jobId, versionId });
  const reminder = level === "C" ? <QuestionsWaiting jobId={jobId} projectId={projectId} /> : null;
  const itemListSend = useItemListSend({ projectId, jobId, viewerKey, onSent: handleApplied,
    reminder: level === "C" ? <QuestionsWaiting jobId={jobId} projectId={projectId} postsHref={reviewHref} /> : null });
  // One recovery for the screen, above the reading's Suspense: the loading frame's note and the reading's are the same
  // state, so a recompute under way is never offered a second time (F7).
  const recovery = useTakeoffRulesRecovery({ jobId, items, disabled: readOnly || busy,
    beginRevision: () => ++mutationRevision.current,
    getRevision: () => mutationRevision.current,
    onRefreshed: (detail) => { setItems(detail.items.data); setLineErrors({}); setDpgfRead((value) => value + 1); } });
  // Opened before the job was known as read against the list: today's send, which refuses it, is closed.
  useEffect(() => { if (itemListSend.itemList) setWizardOpen(false); }, [itemListSend.itemList]);

  const included = items.filter((item) => !item.is_excluded);
  const applyBlocker = !canEdit ? READ_ONLY_SENTENCE
    : !job ? LOADING_JOB
    : applied ? TAKEOFF_ALREADY_SENT_MESSAGE
      : job.status !== "completed" ? "Le métré doit être terminé avant l’envoi."
        : saving.size > 0 ? SAVING
          : included.length === 0 ? "Incluez au moins une ligne avant l’envoi."
            : included.some(hasBlockingTakeoffAnomaly) ? "Désignation vide ou quantité nulle : à corriger dans la revue complète."
            : !review.guard.passed ? `${plural(review.guard.blocked_items.length, "ligne")} à trancher avant l’envoi.`
              // Lot 2 M2: no DPGF reconciliation to wait for without a version (the send's preview refuses a DPGF draft).
              : !versionId ? null
                : dpgf.loading ? LOADING_DPGF
                  : dpgf.error ? "Rapprochement DPGF indisponible : rechargez la revue avant l’application."
                    : dpgf.blocking ? "Des rapprochements DPGF restent à trancher dans la revue complète." : null;

  const targetedHref = (otherJobId: string, itemId: string) =>
    takeoffReviewHref({ projectId, jobId: otherJobId, versionId, targeted: true, line: itemId });
  const focusIds = current ? [current.item.id, ...(guidance?.partners ?? []).filter((partner) => partner.job_id === jobId).map((partner) => partner.item_id)] : [];

  // « Voir la couverture »: the panel opens (in a narrow frame, over the others), its heading takes the focus and the
  // point the note named scrolls into view, once the panel is drawn open.
  const [coverageRequest, setCoverageRequest] = useState<{ target: string; count: number } | null>(null);
  const showCoverage = (target: string) => {
    setPanel("coverage", true);
    setCoverageRequest((previous) => ({ target, count: (previous?.count ?? 0) + 1 }));
  };
  useEffect(() => {
    if (!coverageRequest) return;
    const panel = rootRef.current?.querySelector<HTMLElement>('[data-workspace-panel="coverage"]');
    panel?.querySelector<HTMLElement>("h2 button")?.focus({ preventScroll: true });
    panel?.querySelector(coverageRequest.target)?.scrollIntoView?.({ block: "nearest" });
  }, [coverageRequest]);

  if (loadError) {
    return (
      <div className="flex h-full items-start justify-center overflow-auto p-8">
        <Alert variant="danger" className="max-w-xl">{loadError}</Alert>
      </div>
    );
  }

  const strip = (
    <TargetedReviewStrip job={job ? { name: job.source_file_name ?? "Métré", version: job.version_number ?? null } : null}
      pendingRetention={Boolean(pendingRetention)}
      reviewHref={reviewHref} metresHref={`/dashboard/affaires/${projectId}/takeoff`}
      questions={hasQuestions ? <TargetedReviewQuestions count={questions?.questions.length ?? null} open={panels.open.questions}
        onOpen={() => setPanel("questions", true)} /> : null}
      send={<TargetedReviewSend itemList={itemListSend.itemList} canSendItems={itemListSend.canSend} blocked={applyBlocker !== null}
        statusId={SEND_STATUS_ID} onSendItems={itemListSend.open} onSendTable={() => { apply.setError(null); setWizardOpen(true); }} />} />
  );
  const sendContext = reviewContext.context?.send_context;
  // What « Couverture » holds that the member should see, each with its sentence and its place in the panel.
  const pagesShown = pagesToShow(pagesInEstimate.data, items, applied);
  const unlinked = reviewContext.context?.unlinked_item_ids.length ?? 0;
  const sourceGaps = reviewSourceGaps(items).length;
  const postsToCheck = reviewPostsToCheck(reviewContext.context).length;
  const pagesPoint = '[data-coverage-point="pages"]';
  const coveragePoints: TargetedCoveragePoint[] = [
    ...(sendContext?.changed ? [{ key: "send", sentence: `${SEND_CONTEXT_CHANGED_LABEL}.`, target: '[data-coverage-point="send"]' }] : []),
    ...(pagesShown.pages.length > 0 ? [{ key: "pages", target: pagesPoint, sentence: pagesShown.pages.length > 1
      ? `${pagesShown.pages.length} pages de ce métré sont déjà au devis.` : "1 page de ce métré est déjà au devis." }]
      : pagesShown.unidentified > 0 ? [{ key: "unidentified", target: pagesPoint, sentence:
        `${plural(pagesShown.unidentified, "ligne")} de ce métré sans plan ni page : non comparée${pagesShown.unidentified > 1 ? "s" : ""}.` }]
        : []),
    ...(pagesInEstimate.error ? [{ key: "pages-error", target: pagesPoint, sentence: "Vérification des pages déjà au devis indisponible." }] : []),
    ...(unmeasuredQuantities.length > 0 ? [{ key: "unmeasured", target: '[data-coverage-point="unmeasured"]', sentence:
      unmeasuredQuantities.length > 1 ? `${unmeasuredQuantities.length} quantités à vérifier.` : "1 quantité à vérifier." }] : []),
    ...(unlinked > 0 ? [{ key: "unlinked", target: '[data-review-policy="unlinked"]',
      sentence: `${plural(unlinked, "ligne sans rattachement chiffré", "lignes sans rattachement chiffré")} : contrôle recommandé.` }] : []),
    ...(sourceGaps > 0 ? [{ key: "gaps", target: '[data-coverage-point="gaps"]',
      sentence: `${plural(sourceGaps, "écart", "écarts")} entre les lectures vectorielle et ChatGPT.` }] : []),
    ...(postsToCheck > 0 ? [{ key: "posts", target: '[data-coverage-point="posts"]',
      sentence: `${plural(postsToCheck, "poste du devis à contrôler", "postes du devis à contrôler")}.` }] : []),
  ];
  const coverageCount = targetedCoverageCount(coveragePoints);
  // What stops the send offered here: the estimate table's blockers where the table send is offered; a plan sent item by
  // item has another gesture (its own dialog checks it), so none of the table's stands beside it, but a member who only
  // reads still reads why nothing is offered.
  const sendBlocker = itemListSend.itemList ? (canEdit ? null : READ_ONLY_SENTENCE) : applyBlocker;
  // A blocker that names the complete review links to it, at every width (the strip's link leaves a phone).
  const blockerInReview = sendBlocker?.endsWith("dans la revue complète.") === true;
  // One note over the plan: the most important sentence, the others behind « n autres points ».
  const notes: WorkspaceNotesEntry[] = [
    ...(reviewContext.error ? [{ key: "context-error", kind: "error" as const, content: reviewContext.error }] : []),
    ...(returnReview && retainedLine && lineErrors[retainedLine.id] && current?.item.id !== retainedLine.id
      ? [{ key: "retained-error", kind: "error" as const, content: lineErrors[retainedLine.id] }] : []),
    ...(returnReview && retainedLine ? [{ key: "contribution", kind: "contribution" as const, content: (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {pendingRetention && retainedLine.is_verified && returnRow?.justification.length && !returnRow.needs_justification
            ? <span>La contribution est justifiée. Le poste reste à retenir.</span>
            : returnReview.reason === "justification_required" && <span>Le poste attend la justification de ses contributions.</span>}
          {retainedLine.is_verified && returnRow?.needs_justification && !readOnly &&
            <Button size="xs" variant="ghost" disabled={busy} onClick={async () => {
              if (await decide(retainedLine, { is_verified: false }, "Ligne rouverte pour justification", retainedLine.rules_evaluated_at ?? null)) {
                chooseReviewLine(retainedLine.id); setPinnedId(retainedLine.id);
              }
            }}>Rouvrir la contribution pour la justifier à nouveau</Button>}
          <Link className="underline underline-offset-4" href={takeoffItemDetailHref({ projectId, jobId, itemId: returnReview.item_id,
            planKey: returnReview.plan_id, page: returnRow?.page, answerId: returnReview.answer_id, versionId: returnVersion ?? versionId })}>Revenir au poste</Link>
        </span>
    ) }] : []),
    // What stops the send, wherever its button is. What the member settles before sending is a warning, so it stays in
    // « Plan seul » beside the disabled send; a passing state (loading, saving) is neutral and leaves.
    ...(sendBlocker ? [{ key: "send", kind: "blocker" as const, id: SEND_STATUS_ID,
      tone: PASSING_SEND_STATES.has(sendBlocker) ? "neutral" as const : "warning" as const, content: <>
        <span className="min-w-0">{sendBlocker}</span>
        {blockerInReview ? <Link className="shrink-0 underline underline-offset-4" href={reviewHref}>Ouvrir la revue complète</Link> : null}
        {/* Its way out, when lines wait for their rules: beside what it unblocks, never folded behind it. */}
        {recovery.shown ? <TakeoffRulesRecoveryNote recovery={recovery} /> : null}
      </> }] : []),
    ...(recovery.shown && !sendBlocker ? [{ key: "rules", kind: "info" as const, content: <TakeoffRulesRecoveryNote recovery={recovery} /> }] : []),
    ...(coveragePoints.length > 0 ? [{ key: "coverage", kind: "info" as const, tone: "warning" as const,
      content: <TargetedReviewCoveragePoint points={coveragePoints} onShow={showCoverage} /> }] : []),
    ...(itemListSend.itemList ? [{ key: "item-send", kind: "info" as const, content: <>
        <span data-testid="item-send-review-notice">{itemListSend.notice}</span>
        {/* The strip's « Revue complète » leaves a phone: the complete review stays one link away at every width. */}
        <Link className="shrink-0 underline underline-offset-4 sm:hidden" href={reviewHref}>Ouvrir la revue complète</Link>
      </> }] : []),
    // An affaire without a version reads where its comparison happens, whether or not something blocks the send. A plan
    // sent item by item has its own note instead.
    ...(itemListSend.itemList || versionId ? [] : [{ key: "comparison", kind: "info" as const, content: (
      <span>
        <strong className="font-medium">{TAKEOFF_CROSS_JOB_COMPARISON_LABEL}</strong>{TAKEOFF_CROSS_JOB_COMPARISON_DEFERRED}
      </span>
    ) }]),
  ];

  // Its bands' headings under the panel's own: h3.
  const coverage = (
    <div className={styles.coverage}>
      <div data-coverage-point="send" className="empty:hidden"><TakeoffSendContextNotice context={sendContext} items={items} headingLevel={3} /></div>
      {job ? (
        <div data-coverage-point="pages" className="empty:hidden">
          <TakeoffPagesAlreadyInEstimateBanner read={pagesInEstimate} items={items} applied={applied} headingLevel={3}
            jobHref={(earlier) => takeoffReviewHref({ projectId, jobId: earlier.id, versionId: earlier.estimate_version_id })} />
        </div>
      ) : null}
      <div data-coverage-point="unmeasured" className="empty:hidden"><TakeoffUnmeasuredQuantities messages={unmeasuredQuantities} items={items} /></div>
      {/* The amounts' error is a note of its own over the plan. */}
      <TakeoffReviewPolicyPanel items={items} providerMeta={providerMeta} context={reviewContext.context} error={null}
        hasDestination={versionId !== null} onFocusItem={focusPlanItem} />
    </div>
  );

  const lines = (
    <TargetedReviewLines lines={visible} selectedId={selectedId} keptId={filtered.kept} openedId={openedId} saving={saving} contextChangedIds={contextChangedIds}
      detailScaleIds={detailScaleIds} listRef={attachList} onListKeyDown={onListKeyDown}
      status={!job ? "job" : pricingPending ? "pricing" : visible.length > 0 ? null : counts.all === 0 ? "empty" : "filtered"}
      onChoose={(itemId) => {
        chooseReviewLine(itemId); setDraft(null); focusList();
        if (panels.layout === "overlay") panels.set("poste", true);
      }}
      filters={<TargetedReviewFilterBar filters={filters} result={filtered} available={available} pricingPending={pricingPending}
        large={pricing.large} largeToReview={facts.filter((line) => line.large).length} lots={lots} subNetworks={subNetworks}
        onChange={setFilters} />}
      tools={<>
        <TakeoffPageSurfaceBases items={items} busy={busy} readOnly={readOnly} onSave={saveSurfaceBasis} />
        {!readOnly ? <TargetedReviewBulkInclude displayed={displayedToInclude} estimated={estimatesToInclude}
          withoutEstimate={job !== null && !versionId} disabled={busy} fallbackFocus={workTarget} onInclude={includeSelection} /> : null}
        {keptLine ? (
          <p role="status" className="m-0 text-xs text-muted-foreground">
            {`« ${keptLine.item.designation} » est hors filtres, affichée ${
              editingId === keptLine.item.id ? "pendant sa modification" : "tant qu’elle est ouverte"}.`}
          </p>
        ) : null}
      </>} />
  );

  const decision = <>
    <TargetedReviewDecision line={current} loaded={loaded} fromMeasure={!!answerId && !!contribution} isDoubted={isDoubted} level={level} guidance={guidance}
      acceptance={acceptance} detailScaleWarnings={current ? scaleWarnings.get(current.item.id) : undefined}
      busy={busy} readOnly={readOnly} showSourceEvidence={versionId === null} error={current ? lineErrors[current.item.id] ?? null : null} jobId={jobId}
      draft={current && draft?.itemId === current.item.id ? draft.text : null} quantityRef={quantityRef}
      onDraft={(text) => { if (current) setDraft({ itemId: current.item.id, text }); }}
      onCancelEntry={() => { entryFocus.current = null; setDraft(null); focusList(); }}
      onLeaveEntry={(text) => { if (current && text === reviewQuantityInput(current.item)) setDraft(null); }}
      onSaveUnit={(unit) => current ? decide(current.item, { unit }, "Unité corrigée") : Promise.resolve(false)}
      onCommit={commitQuantity} onStartEntry={() => startEntry(null)}
      onExclude={() => openExclusion(guidance?.remove_line ? duplicateExclusionReason(guidance) : "", guidance?.remove_line === true)}
      onAccept={() => { accept(); focusList(); }}
      onInclude={() => { include(); focusList(); }}
      onReduce={(to, reductionTarget) => {
        if (!current) return;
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
  </>;

  const linesCount = job && !pricingPending ? visible.length : null;
  // `withWork` false: the frame a level C review shows while the reading's frame loads. Its lines and its decision wait
  // for that frame rather than mount twice: what was begun in the loading frame (the unit's dialog, a quantity being
  // typed, the focus) would vanish when the reading's frame took over.
  const ownFrame = (canvas: string | null, withWork: boolean) => (
    <TargetedReviewWorkspace panels={panels} strip={strip} notice={<WorkspaceNotes notes={notes} unfolded={notesUnfolded} />} linesCount={linesCount} endResize={endResize}
      lines={withWork ? lines : <p className="m-0 text-sm text-muted-foreground">Chargement des lignes…</p>}
      coverage={coverage} coverageCount={coverageCount} canvas={canvas}
      decision={withWork ? decision : <p className="m-0 text-sm text-muted-foreground">Chargement de la décision…</p>} />
  );

  return (
    <div ref={rootRef} tabIndex={-1} className={styles.root}>
      {/* The line the arrows reach, said wherever the focus is: never inside « Décision », which a sheet may fold. */}
      <p role="status" className="sr-only">{lineAnnouncement}</p>
      {level === "C" ? (
        // The lines and the decision wait for the reading's frame rather than mount twice: the keys and the address
        // follow one list, and a dialog or an entry opened on the decision is never lost to the frame's arrival.
        <Suspense fallback={ownFrame("Chargement de la lecture vectorielle…", false)}>
          <TakeoffVectorViewer key={jobId} jobId={jobId} planSetId={job?.plan_set_id ?? null} projectId={projectId} focusItemIds={focusIds} attestedPlan={!versionId}
            editDeductions={!readOnly} initialSurfaceId={searchParams.get("surface")}
            surfaceReportTarget={returnReview && returnRow?.id && postSurfaceId ? {
              surfaceId: postSurfaceId, answerId: returnReview.answer_id, contributionId: returnRow.id,
            } : undefined}
            roomReportTarget={current ? (() => {
              const unit = current.item.unit ?? null;
              const disabledReason = readOnly
                ? uiString("Lecture seule : aucune saisie n’est permise sur cette revue.")
                : !isSquareMetreUnit(unit)
                  ? uiString("Unité du poste incompatible ({unit}) : le report attend des m².").replace("{unit}", unit ?? "")
                  : null;
              return {
                posteLabel: current.item.designation,
                unit,
                canReport: !busy && disabledReason === null,
                disabledReason,
                onReport: (payload) => {
                  setDraft(null);
                  setPendingEntry({
                    itemId: current.item.id,
                    quantity: payload.areaM2,
                    done: uiString("Quantité reportée depuis les pièces"),
                    expectedEvaluation: current.item.rules_evaluated_at ?? undefined,
                    initialCategory: "documented_calculation",
                    initialNote: payload.proof,
                    key: crypto.randomUUID(),
                  });
                },
              };
            })() : undefined}
            reviewQuery={writeTargetedReviewFilters(new URLSearchParams(searchParams.toString()), filters).toString()}
            surfaceLabels={items} focusRevision={focusRevision}
            // A zone located from the surfaces' report shows its deductions, which live in the settings.
            onLocateSurface={(itemId) => { focusPlanItem(itemId, true); setPanel("settings", true); }}
            calibrationDisabled={busy}
            onCalibrationSaved={!readOnly ? async () => {
              const detail = await fetchTakeoffReview(jobId);
              mutationRevision.current += 1;
              setItems(detail.items.data);
              setDpgfRead(value => value + 1);
            } : undefined}
            onRoomOutlineSaved={!readOnly ? async () => {
              const detail = await fetchTakeoffReview(jobId);
              mutationRevision.current += 1;
              setItems(detail.items.data);
              setDpgfRead(value => value + 1);
            } : undefined}
            workshop={{ root: rootRef, postLabel: current?.item.designation ?? "", panels, topEnd: strip, notes, notesUnfolded,
              posts: lines, poste: decision, endResize, noLocation: current ? NO_LOCATION : null,
              names: { posts: { title: titles.posts, count: linesCount ?? undefined },
                poste: { title: titles.poste, landmark: "complementary" } },
              startPanels: [{ panelKey: "coverage", title: titles.coverage, count: coverageCount, control: panels.control("coverage"),
                children: coverage }],
              // Under 64rem, the first column has the height for its headings only: the check stands beside them, over the decision.
              check: drawingCheck && !readOnly ? { title: titles.check, open: panels.open.check, atEnd: panels.layout === "overlay", control: panels.control("check"), itemList: itemListSend.itemList, openLine: openDoubtedLine } : undefined,
              questions: { open: panels.open.questions, control: panels.control("questions"), postsHref: itemListSend.itemList ? reviewHref : null, asked: questionsAsked === null ? undefined : { aside: questionsAsked === "ecartes", sheet: searchParams.get("feuille") } } }} />
        </Suspense>
      ) : ownFrame(job ? "Pas de tracé pour ce niveau : la preuve est dans le panneau de décision." : null, true)}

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
        <QuantityEntryDialog key={pendingEntry.key ?? pendingEntry.itemId} quantity={pendingEntry.quantity} unit={enteredItem.unit} busy={busy} equippedSurface={requiresEquippedSurface(enteredItem)}
          initialCategory={pendingEntry.initialCategory} initialNote={pendingEntry.initialNote}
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

      {itemListSend.dialog}
      {wizardOpen && job && !versionId ? (
        <TakeoffSendDialog open={wizardOpen} jobId={jobId} isAdmin={isAdmin} jobLevel={level} onOpenChange={setWizardOpen} reminder={reminder}
          onSent={handleApplied} onLinesChanged={() => void fetchTakeoffReview(jobId).then((detail) => setItems(detail.items.data),
            () => setItems((previous) => previous.map((line) => line.rules_evaluated_at ? { ...line, rules_stale: true } : line)))} />
      ) : null}
      {wizardOpen && job && versionId ? (
        <TakeoffApplyWizard open={wizardOpen} jobId={jobId} versionId={versionId}
          targetVersionLabel={job.version_number ? `V${job.version_number}` : null}
          includedCount={included.length}
          isSubmitting={apply.submitting} submitError={apply.error} submitErrorGuard={apply.errorGuard} onOpenChange={setWizardOpen}
          onConfirm={(payload: TakeoffApplyWizardSubmitPayload) => apply.confirm(payload)} items={items}
          sourceFileName={job.source_file_name} jobLevel={level} confidenceThreshold={threshold} isAdmin={isAdmin}
          reminder={reminder} onReturnToReview={() => setWizardOpen(false)} dpgfReviewHref={takeoffReviewHref({ projectId, jobId, versionId, reviewMode: "production", view: "dpgf" })} />
      ) : null}
    </div>
  );
}
