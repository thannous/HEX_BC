"use client";

import { choiceKey, planRequest, shownPlanOf } from "./item-detail-plan-choice";
import { WrittenQuantityReview } from "./WrittenQuantityReview";
import { itemDpgfProposal, sameItemDpgfProposal } from "@/lib/takeoff/item-dpgf-proposal";

import useSWR from "swr";
import { fetchMeasureReview } from "@/lib/takeoff/item-table-client";
import { EntryScopeActions } from "@/components/takeoff/item-table/EntryScopeActions";
import { RemoveManualPoste } from "@/components/takeoff/item-detail/RemoveManualPoste";
import { AddManualPosteDialog, type AddedManualPoste, type ManualPostePlan } from "@/components/takeoff/AddManualPosteDialog";
import { MeasureRetention, useMeasureRetentionTool } from "./MeasureRetention";
import { canEnterUnmeasuredBimSurvey, itemPlansRetained, type ItemQuantityChoice } from "@/lib/takeoff/item-table";

import { Plus } from "lucide-react";
import { Fragment, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode, type KeyboardEvent as ReactKeyboardEvent } from "react";

import type { BreadcrumbItem } from "@/components/layout/breadcrumbs";
import { RevisionPanel } from "@/components/takeoff/contribution-revision/RevisionPanel";
import { useContributionRevisions } from "@/components/takeoff/contribution-revision/useContributionRevisions";
import { useRevisionMarksReader } from "@/components/takeoff/contribution-revision/useRevisionMarksReader";
import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountSymbolReviewProvider, useGuidingSymbols } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { CountSymbolReviewReader } from "@/components/takeoff/count-marks/CountSymbolReview";
import { CountMarksPanel } from "@/components/takeoff/count-marks/CountMarksPanel";
import { COUNT_MARKS_PANEL_ID } from "@/components/takeoff/count-marks/countMarksContext";
import { CountMarksScope, type CountMarksAnswer } from "@/components/takeoff/count-marks/CountMarksScope";
import { NewPosteOnPlanProvider, usePendingPointing, type NewPosteOnPlan } from "@/components/takeoff/count-marks/NewPosteOnPlan";
import { MANUAL_POSTE_REASON } from "@/lib/takeoff/manual-poste-contracts";
import { CountSymbolSearchLayer, CountSymbolSearchScope, type SymbolCountScopeRead } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { IdenticalSymbolsLayer } from "@/components/takeoff/identical-symbols/IdenticalSymbolsLayer";
import { AlreadyTakenLayer, useAlreadyTaken } from "@/components/takeoff/item-detail/AlreadyTakenLayer";
import { PosteHighlightLayer, usePosteHighlight, usePosteHighlightSelection, usePosteHighlightSummary } from "@/components/takeoff/item-detail/PosteHighlightLayer";
import { ItemDetailPlanAim, planDocument, type ItemDetailPlanAimRequest } from "@/components/takeoff/item-detail/ItemDetailPlanAim";
import { PlanPageTurnerContext, type PlanPageTurner } from "@/components/takeoff/item-detail/planPageTurner";
import type { ItemCountScope } from "@/components/takeoff/item-table/ItemQuantityChoice";
import { PipeProposalLayer } from "./PipeProposalLayer";
import { AnnotationScope } from "@/components/takeoff/plan-annotations/AnnotationScope";
import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandScaleControl } from "@/components/takeoff/hand-measures/HandScaleControl";
import { PlanPickWindows, PlanShapesLayer, PlanShapesScope } from "@/components/takeoff/plan-shapes";
import { HandMeasuresPanel } from "@/components/takeoff/hand-measures/HandMeasuresPanel";
import { PlanAreasLayer } from "@/components/takeoff/item-detail/PlanAreasLayer";
import { HandMeasuresScope, type HandMeasurePrefill, type HandMeasuresRetain, type HandMeasuresTarget } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import type { HandMeasuresUnavailable } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { PlanLayersOverlay } from "@/components/takeoff/plan-layers/PlanLayersOverlay";
import { SharedBandsBar } from "@/components/takeoff/shared-bands/SharedBandsBar";
import { SharedBandsLayer } from "@/components/takeoff/shared-bands/SharedBandsLayer";
import { SharedBandsScope } from "@/components/takeoff/shared-bands/SharedBandsScope";
import { useReadingBandSignal } from "@/components/takeoff/shared-bands/useReadingBandSignal";
import { PlanLayersScope, type PlanLayersSheetTarget } from "@/components/takeoff/plan-layers/PlanLayersScope";
import { handMeasureOf, handMeasureRetain, handMeasuresOffered, handMeasuresUnavailableReason } from "@/lib/takeoff/plan-traces/hand-measures";
import type { VectorLengthOffer } from "@/lib/takeoff/vector-length-offer";
import { useReadingLength } from "@/components/takeoff/item-detail/ItemDetailReadingLength";
import {
  PosteVerticalLinksDialog, PosteVerticalPartSection, useVerticalLinksCounts,
} from "@/components/takeoff/item-detail/PosteVerticalLinks";
import { formatRubricQuantity, posteVerticalMeasure, RUBRIC_POSTE_SENTENCES } from "@/lib/takeoff/vertical-register-poste";
import type { PosteVerticalPartResult } from "@/lib/takeoff/vertical-register-poste-server";
import { isTakeoffCountUnit, toUnitToken } from "@/lib/takeoff/units";
import { MeasureItemOnPlan } from "./MeasureItemOnPlan";
import { PostePreselection, usePreselectionChoice, type PreselectionChoice } from "./PostePreselection";
import { ItemDetailPlanLayers } from "./ItemDetailPlanLayers";
import { ItemDetailPlanHost, WithItemPlan, type ItemPlanWorkspace } from "./ItemDetailPlanHost";
import { itemDetailPlanText } from "./ItemDetailPlanSearch";
import { ItemDetailEvidencePane, itemDetailTag } from "@/components/takeoff/item-detail/ItemDetailEvidencePane";
import { ItemDetailHandAnalysis } from "@/components/takeoff/item-detail/ItemDetailHandAnalysis";
import { useHandAnalysisPlans, type HandAnalysisOpened } from "@/components/takeoff/HandAnalysisOpenControl";
import { useItemDetailWayBack } from "@/components/takeoff/item-detail/itemDetailWayBack";
import { ItemDetailActionsMenu } from "@/components/takeoff/item-detail/ItemDetailActionsMenu";
import { ITEM_DETAIL_WINDOW_ICONS as ICONS } from "@/components/takeoff/item-detail/itemDetailWindowIcons";
import { ItemDetailPosteWindow } from "@/components/takeoff/item-detail/ItemDetailPosteWindow";
import {
  DETAIL_PANELS, itemDetailEndZones, itemDetailWindows, ItemDetailWindowTabsScope, WINDOW_IDS,
} from "@/components/takeoff/item-detail/ItemDetailEndColumn";
import { useRoomToolHref } from "@/components/takeoff/item-detail/useRoomToolHref";
import { useReviewPlanMenu } from "./useReviewPlanMenu";
import { ItemDetailPostesPanel, itemDetailPosteSign, type ItemDetailPosteRow } from "@/components/takeoff/item-detail/ItemDetailPostesPanel";
import {
  ItemDetailKeys, ItemDetailNarrowFacts, ItemDetailPerimeterMenu, PosteScopes, ItemDetailPlanBars, ItemDetailPlanOnlyTrail, ItemDetailPlanRail, ItemDetailPlanTabs, ItemDetailPlanToolbar, ItemDetailTrail, ItemDetailWindowsRail, PlanAnnotationLayer,
  PLAN_REGION, type ItemDetailPerimeterChoice, type ItemDetailPerimeterKey,
} from "@/components/takeoff/item-detail/ItemDetailWorkspaceParts";
import { ReviewFindingsWindowContext, useReviewFindingsWindowValue } from "@/components/takeoff/item-detail/reviewFindingsWindow";
import { isRightRefusal, useCompletions } from "@/components/takeoff/item-detail/useCompletions";
import {
  ItemDetailPlanFrame,
  ItemDetailPlanMessage,
  itemDetailPlanPdfSource,
  type useItemDetailPlan,
  type ItemDetailDocumentState,
  type ItemDetailPlanResolution,
} from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import {
  READING_ITEM_STATE, TAKEOFF_TOOL_GESTURES, TAKEOFF_TOOL_NOT_FOUND, UNKNOWN_ITEM_STATE, useTakeoffToolView, type TakeoffToolActions, type TakeoffToolPrefill, type TakeoffToolViews,
} from "@/components/takeoff/takeoff-tool-view";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import {
  useWorkspacePanels, Workspace, WORKSPACE_PANE_ATTRIBUTE, WorkspaceNote, WorkspacePanel, workspaceContent,
} from "@/components/workspace";
import { useWorkspaceFreeArea } from "@/components/takeoff/workshop/useWorkspaceFreeArea";
import { SurveyOrigin } from "@/components/mobile/SurveyOrigin";
import { cn } from "@/lib/utils";
import {
  itemDetailHref, itemDetailPerimeterParams, ITEM_TABLE_PARAM_PREFIX, type ItemDetailPerimeter, itemTablePageOffset, itemTableReturnHref, type ItemDetailAddress,
} from "@/lib/takeoff/item-detail-address";
import { ItemDetailPlanError, isPassingPlanFailure, type ItemDetailReader } from "@/lib/takeoff/item-detail-client";
import type { ItemDetailPlanRequest } from "@/lib/takeoff/item-detail-contracts";
import {
  ItemDetailQueue,
  chooseItemDetailPlan,
  itemDetailAfterRemoval,
  itemDetailChoiceAddress,
  itemDetailGestureOffer,
  itemDetailNavigation,
  itemDetailOpeningPage,
  itemDetailPagesOfInterest,
  itemDetailPosition,
  itemTotalPlanCount,
  type ItemDetailLine,
  type ItemDetailLineRead,
  type ItemDetailObservation,
  ITEM_NEVER_READ_HAND_MESSAGE,
  ITEM_NEVER_READ_MESSAGE,
  type ItemDetailOfferedGesture,
  type ItemDetailPlanChoice,
} from "@/lib/takeoff/item-detail";
import { isItemDetailFieldTarget, itemDetailKeyAction, type ItemDetailKeyAction, type ItemDetailKeyGesture } from "@/lib/takeoff/item-detail-keys";
import { ITEM_DETAIL_OUTCOME_LABELS, formatItemDetailDate, itemDetailGestureRefusalLabel, itemDetailPlanErrorLabel } from "@/lib/takeoff/item-detail-labels";
import type { AnalysisReview } from "@/lib/takeoff/analysis-review";
import { hasExplicitNetFloorBasis } from "@/lib/takeoff/surface-deduction-contracts";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { atelierRoomToolHref } from "@/lib/takeoff/atelier-proof";
import { locatableObservations } from "@/lib/takeoff/count-mark-locate-contracts";
import { ITEM_DECISION_LABELS, describeItemLineState, formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { itemTableAddressParams, readItemTableAddress, withItemTableParams } from "@/lib/takeoff/item-table-query";

import { readerIdentity } from "./readerIdentity";
import styles from "./item-detail.module.css";

/**
 * The detail of an item on its plan (lot 5, second depth of the review): in the same review space as the table, the
 * item's result on its plan in the centre, the frozen filtered queue of the table on the left, the evidence, state,
 * source, decisions and history on the right. It opens a measured item, an answer without a quantity (« not found »,
 * with the pages searched and no point), and an item never measured (« À mesurer », the plan resolved from the dossier).
 *
 * The address is the state. A move inside replaces it in place (`history.replaceState`, which the router follows: no
 * history entry per arrow), naming what is shown so that every address written parses and opens the same view again; the
 * way back gives the table's address with the item shown in focus (`onBack`). The keyboard of the list may ask for a
 * review gesture (`onGesture`); its confirmation and its command are the table's, and the server decides them again.
 *
 * Everything the detail shows belongs to its member (`viewerKey`) and affaire: another one starts from nothing. Its list
 * belongs to its reader, the perimeter's: another reader (another perimeter) reads its list afresh, in place, the item,
 * its plan and the panels kept.
 */

const NO_OBSERVATIONS: readonly ItemDetailObservation[] = [];

/** A gesture asked on what the detail shows (`key`: the item and the reading shown when it was asked). */
export type ItemDetailGestureRequest = {
  quantityChoice?: ItemQuantityChoice; gesture: ItemDetailKeyGesture; line: ItemDetailLine; initial: string | null; key: string;
  surveyOnly?: boolean;
  /**
   * Asked by another part of the page (the assistant's card, its written or spoken tools, WebMCP), never by a key or a
   * button of the detail: the values the confirmation starts with, which the dialog checks.
   */
  prefill?: TakeoffToolPrefill;
  /**
   * « Retenir » of the hand measures: the member's own total of the tracés on this plan, the entry's quantity, unit, scope
   * (this plan), its « Calcul documenté » and the tool's note prefilled, every one still the member's to change. Without a
   * plan (« Liaisons verticales »), the entry's scope is chosen as for any entry.
   */
  measure?: HandMeasurePrefill & { planKey?: string };
};

/**
 * What the detail shows, for the page that confirms its gestures: the item and its reading (`key`), the item's line as
 * last read, and the gestures the one rule offers on it now. Null while nothing of an item is shown.
 */
export type ItemDetailShown = { key: string; line: ItemDetailLine; offered: readonly ItemDetailOfferedGesture[]; countScope: ItemCountScope;
  unmeasuredSurvey: boolean };

/**
 * How the page opens another address of the item, pushed to the history so that the browser's way back returns to the
 * one left: another perimeter (« Périmètre ») or another plan (« Changer de plan »), the analysis it names (`analysis`)
 * loaded first. The screen stays: the same item, the same plan where it is the same, only the list read again.
 */
export type ItemDetailOpenAddress = (href: string, analysis?: { planKey: string; jobId: string }) => void;

const OFFERED_GESTURES = ["accept_measured", "set_aside", "enter_quantity", "include_entry"] as const satisfies readonly ItemDetailOfferedGesture[];

type Props = {
  viewerKey?: string;
  projectId: string;
  /** « Compter les objets » is open to the company: « Actions » leads there from the sheet shown. */
  objectsOffered?: boolean;
  address: ItemDetailAddress;
  reader: ItemDetailReader;
  /** The query of the page (the table's parameters and the page's own), kept by every move and by the way back. */
  tableQuery: string;
  onBack: (href: string) => void;
  /**
   * Where the way back leads when it is not the list of postes (the suivi a review came from): the trail's parent step
   * is named and linked so. A plain press on it goes through `onBack` all the same.
   */
  returnTo?: { label: string; href: string } | null;
  /**
   * Where the page stands: said in the shell's status bar from 64rem, under it a compact trail at the start of the top
   * row. Its parent step is the screen's way back (`onBack`).
   */
  trail?: BreadcrumbItem[];
  onReviewItemShown?: (itemId: string) => void;
  /** False when the screen refuses the request (what is shown changed since); anything else when it opened it. */
  onGesture?: (request: ItemDetailGestureRequest) => boolean | void;
  /** Called once the address was replaced in place, for a parent that does not follow the router's search parameters. */
  onAddressChange?: (href: string) => void;
  analysis?: AnalysisReview;
  hrefForAddress?: (address: ItemDetailAddress) => string;
  /** « Aperçu de l’envoi » in a review, as the end rail (`rail`, from 64rem) or the list's heading (`icon`) lays it. */
  reviewAction?: (look: "rail" | "icon") => ReactNode;
  reviewFindings?: ReactNode;
  /** How many ouvrages repérés the review lists: what the button of their window counts. */
  reviewFindingsCount?: number;
  openNonFound?: boolean;
  /**
   * A read of the affaire refused (the table's, a plan's resolution, the journal): the page withdraws the detail, as the
   * table withdraws itself. Returns whether it was a refusal.
   */
  onRefused?: (caught: unknown) => boolean;
  /**
   * Changes after each command of the page: the command's item (`itemId`, whichever item is shown when the command ends)
   * is read again and its line kept, the journal shown read again; nothing moves.
   */
  refresh?: { version: number; itemId: string; uncertain?: boolean } | null;
  onMeasureChanged?: (itemId: string, uncertain?: boolean) => void;
  /** Told what the detail shows each time it changes (another item, reading, line read again or right). */
  onShown?: (shown: ItemDetailShown | null) => void;
  /** One of the page's confirmations is open, or its decision is being saved. */
  confirming?: boolean;
  /** What the page's last decision did (« Poste accepté. »), shown over the plan with the detail's own notes. */
  decisionNotice?: { tone: "success" | "info" | "danger"; text: string } | null;
  /** An entry's scope gesture was applied (attached, withdrawn, replaced): what it did, in the history's words. */
  onScopeApplied?: (done: string) => void;
  /**
   * A review's way to the item's other plans (« Changer de plan »): the item's line over the whole affaire, which the
   * review's list (read on its one plan) does not hold.
   */
  otherPlans?: { read: (itemId: string) => Promise<ItemDetailLineRead | null> };
  /** How the page opens another perimeter or plan of the item; « Périmètre » and « Changer de plan » are offered with it. */
  openAddress?: ItemDetailOpenAddress;
  /** What the page says of an address it is opening (the analysis loading, or why it could not). */
  openingNotice?: string | null;
  /** Called after the user adds a manual poste from the detail (« Nouveau poste ») so the caller can refresh its list. */
  onPosteAdded?: (added: AddedManualPoste) => void;
  /** After « Supprimer ce poste »: the poste the detail opens next (none: back to the list), for the caller to read its list. */
  onPosteRemoved?: (removed: { itemId: string; label: string; nextItemId: string | null }) => void;
};

type Load = { state: "loading" } | { state: "ready" } | { state: "missing" } | { state: "error" };
/** An item read outside the list's pages; `carried`, the line the previous list showed, kept while this list is read. */
type Outside = ItemDetailLineRead & { line: ItemDetailLine; carried?: boolean };

/** The pause before the plan is read once more on its own, after a failure that may pass. */
const PLAN_READ_AGAIN_AFTER_MS = 1_000;

// Under 64rem, columns and sheets as before: the list open, what frames the review folded, the rest as the frame folds it.
const NARROW_PANELS = { postes: true, findings: false, cadre: false } as const;
// From 64rem, windows against the end rail: the post at first, and the quote's contribution where the plan has one (the
// only place to act on a plan already sent); the others one press away.
const WINDOW_PANELS = { postes: false, poste: true, findings: false, cadre: false, apport: true } as const;

export function TakeoffItemDetail(props: Props) {
  const { projectId, viewerKey, address } = props;
  return (
    <CountSymbolReviewProvider key={JSON.stringify([projectId, viewerKey])} itemId={address.itemId}>
      <ItemDetailView {...props} />
    </CountSymbolReviewProvider>
  );
}

const neverRefused = () => false;
/**
 * The detail's screen. Its list belongs to its reader (the perimeter's): what the list reads (its pages, an item read
 * again, the journal) names the reader, so that a reply for another perimeter's list is never kept. Its plan belongs to
 * the item and the reading shown alone, whatever the list: another perimeter keeps it.
 */
const DETAIL_SCREEN = "detail";
const COUNT_CONFIRMATION_TARGET = "poste-detail-preuve";

function useToolPlanIdentity(itemId: string, planRequest: string, page: number, documentKey: string | null,
  answerId?: string, answerRevision?: string) {
  return useMemo(() => ({ itemId, planRequest, page, documentKey, answerId, answerRevision }),
    [itemId, planRequest, page, documentKey, answerId, answerRevision]);
}

/** The list scoped to a plan, or over the whole affaire (`planKey` null), from its first page: no analysis's. */
function tableQueryForPlan(tableQuery: string, planKey: string | null) {
  return withItemTableParams(tableQuery, itemDetailPerimeterParams(planKey ? { kind: "plan", planKey } : { kind: "affaire" }));
}

function analysisQueue(analysis: AnalysisReview | undefined) {
  const initial = new ItemDetailQueue();
  if (analysis) initial.add(analysis.initial);
  return initial;
}

function ItemDetailView({ projectId, viewerKey, address, reader, tableQuery, onBack, returnTo, trail, onReviewItemShown, onGesture, onMeasureChanged, onAddressChange, onRefused = neverRefused,
  refresh = null, onShown, confirming = false, analysis, hrefForAddress: givenHrefForAddress, reviewAction, reviewFindings, reviewFindingsCount, openNonFound = false, decisionNotice = null,
  onScopeApplied, otherPlans, openAddress, openingNotice = null, onPosteAdded, onPosteRemoved, objectsOffered }: Props) {
  const version = refresh?.version ?? 0;
  // The list of the perimeter's reader: another reader (another perimeter, analysis or member) starts its list afresh,
  // in place (see the reset below), so that the plan, the panels and the windows stay. An analysis's opening holds its
  // list as it was opened: it starts the list the first time this view shows it (`seeded`); shown again later in the
  // visit (the selector or the browser's way back), its list is read anew, decisions taken meanwhile included.
  const [listOf, setListOf] = useState(() => ({ reader, queue: analysisQueue(analysis),
    seeded: new Set(analysis ? [analysis] : []) as ReadonlySet<AnalysisReview> }));
  const seed = analysis && !listOf.seeded.has(analysis) ? analysis : undefined;
  const queue = listOf.reader === reader ? listOf.queue : analysisQueue(seed);
  const listScreen = `${DETAIL_SCREEN}:${readerIdentity(reader)}`;
  const [revision, setRevision] = useState(0);
  const [load, setLoad] = useState<Load>({ state: analysis ? "ready" : "loading" });
  const [outside, setOutside] = useState<Outside | null>(null);
  /** The table's page read with the item asked: the queue shown beside an item outside the filter. */
  const [anchor, setAnchor] = useState<number | null>(analysis?.initial.page.offset ?? null);
  const [notice, setNotice] = useState("");
  /** The « Poste sélectionné » panel as the member left it; opened again when the evidence is asked for (Entrée, a link). */
  // « Liste des postes » open at first at every width (the list holds the keyboard); « Poste sélectionné » follows the frame's default until
  // the screen or the member chooses. The frame's folds stay apart from these choices.
  // Whether the workspace is narrower than 64rem (the frame says, as it lays itself out): from 64rem the tools are in
  // the start rail and every panel is a window against the end rail; under it, nothing changes.
  const [narrow, setNarrow] = useState(false);
  const panels = useWorkspacePanels(DETAIL_PANELS, narrow ? NARROW_PANELS : WINDOW_PANELS);
  const screen = useRef<HTMLDivElement>(null);
  const setPanel = panels.set;
  const [focusEvidence, setFocusEvidence] = useState(false);
  const [freeArea, insets] = useWorkspaceFreeArea();
  const [showNonFound, setShowNonFound] = useState(openNonFound);
  const [documentState, setDocumentState] = useState<ItemDetailDocumentState>(null);
  const list = useRef<HTMLUListElement>(null);
  const evidence = useRef<HTMLHeadingElement>(null);
  /** Changes with each navigation the member asks for: a move still waiting for a page does not act after another. */
  const navigation = useRef(0);
  /** The list read again for another perimeter: its read leaves the focus where the member has it (the selector). */
  const keepFocus = useRef(false);
  /** The member's right to decide, as the latest read of the table answered it (a page, an item read alone or again). */
  const [rights, setRights] = useState<boolean | null>(analysis?.initial.canReview ?? null);

  // The queue: the table's page that holds the item, as the table filtered it; an item outside the filter (a link of the
  // radar) is read alone and shown beside it. Read once per item not yet in the queue.
  const itemId = address.itemId;
  const found = queue.find(itemId);
  const outsideHere = outside?.line.itemId === itemId ? outside : null;
  useEffect(() => {
    if (queue.find(itemId) || (outsideHere && !outsideHere.carried)) return;
    const done = beginList({ screen: listScreen, item: itemId });
    setLoad({ state: "loading" });
    void reader.readQueue({ kind: "focus", itemId }).then(async (page) => {
      if (!done.ownScreen()) return;
      setRights(page.canReview);
      if (!done.current()) return;
      queue.add(page);
      setAnchor(page.page.offset);
      if (page.page.focusFound && queue.find(itemId)) {
        setOutside(null);
        setLoad({ state: "ready" });
        setRevision((value) => value + 1);
        return;
      }
      const alone = await reader.readLine(itemId);
      if (!done.ownScreen()) return;
      if (alone) setRights(alone.canReview);
      if (!done.current()) return;
      setOutside(alone?.line ? { ...alone, line: alone.line } : null);
      setLoad({ state: alone?.line ? "ready" : "missing" });
      setRevision((value) => value + 1);
    }).catch((caught: unknown) => {
      // A refusal of the member's right is the screen's at once, whatever item is shown now.
      if (isRightRefusal(caught)) {
        if (done.ownScreen()) onRefused(caught);
        return;
      }
      if (!done.current()) return;
      if (!onRefused(caught)) setLoad({ state: "error" });
    });
    // `outside` is read, not followed: an item shown outside the filter is not read again. The list's screen follows the
    // reader, which is followed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId, queue, reader]);

  // After a command of the page, the command's item (the member may have moved on since) is read again in the table's
  // scope and replaces its line where it stands, kept by item: the queue's membership, its order and the page shown do not
  // move. An item no longer in the list (or in the plan's scope) is cleared of what was read of it; the right the reply
  // carries governs the gestures, whatever happens to the item. Reads of different items live until they end: only a later
  // read of the same item, or the end of this screen, makes a reply obsolete. A save of an answer's counted marks (lot 5)
  // reads its item again the same way.
  const [fresh, setFresh] = useState<Record<string, ItemDetailLineRead | null>>({});
  const [unconfirmed, setUnconfirmed] = useState<Record<string, "reading" | "failed">>({});
  const rereads = useRef<Record<string, number>>({});
  // Another reader: its list is read afresh, in place. The item stays shown as the previous list read it (`carried`), its
  // plan, reading and page with it, until this list reads it; what the previous list read of other items is dropped.
  if (listOf.reader !== reader) {
    const before = listOf.queue.find(itemId);
    const beforePage = before?.page ?? (anchor !== null ? listOf.queue.page(anchor) : null);
    const beforeLine = fresh[itemId]?.line ?? before?.page.page.lines[before.index] ?? outsideHere?.line ?? null;
    setListOf({ reader, queue, seeded: seed ? new Set([...listOf.seeded, seed]) : listOf.seeded });
    setLoad({ state: seed ? "ready" : "loading" });
    setOutside(beforeLine && !queue.find(itemId) ? { line: beforeLine, carried: true, canReview: rights ?? false,
      names: { ...(beforePage?.names ?? {}), ...(outside?.names ?? {}) },
      plans: fresh[itemId]?.plans ?? (outsideHere ?? beforePage)?.plans ?? [],
      listRevisionId: fresh[itemId]?.listRevisionId ?? (outsideHere ?? beforePage)?.listRevisionId,
      listOrigin: fresh[itemId]?.listOrigin ?? (outsideHere ?? beforePage)?.listOrigin,
      evidence: beforePage?.evidence } : null);
    setAnchor(seed?.initial.page.offset ?? null);
    setFresh({});
    setRights(seed?.initial.canReview ?? rights);
    setShowNonFound(openNonFound);
    setNotice("");
    setRevision((value) => value + 1);
    keepFocus.current = !analysis;
  }
  const read = found?.page.page.lines[found.index] ?? outsideHere?.line ?? null;
  const gone = itemId in fresh && !fresh[itemId]?.line;
  const storedLine = unconfirmed[itemId] ? null : itemId in fresh ? fresh[itemId]?.line ?? null : read;
  const context = found?.page ?? (anchor !== null ? queue.page(anchor) : null);
  const canReview = rights ?? false;
  const storedEvidence = fresh[itemId]?.evidence?.[itemId] ?? context?.evidence?.[itemId] ?? null;
  const plans = fresh[itemId]?.plans ?? (outsideHere ?? context)?.plans;
  const line = useMemo(() => storedLine && canReview && storedLine.coverage.answered === 0 && plans
    ? { ...storedLine, remeasurePlans: plans.map(({ key }) => key) } : storedLine, [storedLine, canReview, plans]);
  // A notice belongs to the item it was said for.
  const [noticeFor, setNoticeFor] = useState(itemId);
  if (noticeFor !== itemId) {
    setNoticeFor(itemId);
    setNotice("");
  }
  const names = useMemo(() => ({ ...(context?.names ?? {}), ...(outside?.names ?? {}) }), [context, outside]);
  const planNames = useMemo(() => Object.fromEntries((plans ?? []).map(({ key, name }) => [key, name])), [plans]);
  const position = useMemo(() => itemDetailPosition(found?.page.page, found?.index), [found?.page.page, found?.index]);
  const { index: queueIndex, total: navigationTotal, hidden: hideItem, notFound, listTotal, previous, next: hasNext } = useMemo(
    () => itemDetailNavigation(position, analysis?.initial, showNonFound), [position, analysis?.initial, showNonFound]);

  const original = useMemo<ItemDetailPlanChoice>(() => (line ? chooseItemDetailPlan(line, address) : { kind: "none" }), [line, address]);
  const originalKey = `${itemId}|${choiceKey(original)}`;
  const [currentCopy, setCurrentCopy] = useState<{ original: string; plan: string; revision: number } | null>(null);
  const current = currentCopy?.original === originalKey ? currentCopy : null;
  const chosen = useMemo<ItemDetailPlanChoice>(() => current
    ? { kind: "dossier", planKey: current.plan, planName: planNames[current.plan] ?? null, reading: null } : original,
  [current, original, planNames]);
  // A plan is resolved again each time it is opened (another plan, reading or piece), never for a page turned or an item
  // shown on the same plan: the request is read when the plan changes, not followed.
  const key = `${itemId}|${choiceKey(chosen)}|${current?.revision ?? 0}`;
  // What is shown, to which every completion is addressed (the screen: this member and scope, remounted otherwise).
  const begin = useCompletions({ screen: DETAIL_SCREEN, item: itemId, reading: key });
  const beginList = useCompletions({ screen: listScreen, item: itemId, reading: key });
  const measureRefused = useMemo(() => {
    const completion = begin({ screen: DETAIL_SCREEN, item: itemId });
    return (error: unknown) => completion.ownScreen() && onRefused(error);
  }, [begin, itemId, onRefused]);
  const rereadItem = useCallback((target: string, uncertain = false) => {
    if (uncertain) setUnconfirmed(current => ({ ...current, [target]: "reading" }));
    const asked = (rereads.current[target] ?? 0) + 1;
    rereads.current[target] = asked;
    const done = beginList({ screen: listScreen, item: target });
    const latest = () => done.ownScreen() && rereads.current[target] === asked;
    void reader.readLine(target).then((read) => {
      if (!latest()) return;
      setUnconfirmed(current => {
        if (!(target in current)) return current;
        const next = { ...current }; delete next[target]; return next;
      });
      setFresh((current) => ({ ...current, [target]: read }));
      if (read) setRights(read.canReview);
    }).catch((caught: unknown) => {
      if (latest()) setUnconfirmed(current => target in current ? { ...current, [target]: "failed" } : current);
      if (isRightRefusal(caught) ? done.ownScreen() : latest() && done.current()) onRefused(caught);
    });
  }, [beginList, listScreen, onRefused, reader]);
  // An item whose outcome is unknown stays so in another perimeter: this list reads it again.
  const rereadUnconfirmed = useEffectEvent(() => {
    for (const target of Object.keys(unconfirmed)) rereadItem(target, true);
  });
  useEffect(() => {
    if (listOf.reader === reader) rereadUnconfirmed();
  }, [listOf.reader, reader]);
  useEffect(() => {
    if (!refresh) return;
    rereadItem(refresh.itemId, refresh.uncertain);
    // The command's item is read again when the page says a command ended, not when another item is shown; a read under
    // way is never cancelled by another item's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  const request = useRef<ItemDetailPlanRequest | null>(null);
  request.current = planRequest(chosen, itemId);
  /** The reading the server refused for this item (its analysis did not answer it on that plan): shown as a mismatch. */
  const [refusedReading, setRefusedReading] = useState<string | null>(null);
  const choice = useMemo<ItemDetailPlanChoice>(() => (refusedReading === key ? { kind: "mismatch" } : chosen), [chosen, key, refusedReading]);
  const reading = choice.kind === "reading" && choice.current ? choice.reading : null;
  // The page's latest handler of a refusal, without resolving the plan again when it changes.
  const planRefused = useEffectEvent((failure: ItemDetailPlanError) => onRefused(failure));
  const [resolved, setResolved] = useState<{ key: string; resolution: ItemDetailPlanResolution }>({ key: "", resolution: { state: "none" } });
  useEffect(() => {
    const asked = request.current;
    if (!asked) {
      setResolved({ key, resolution: { state: "none" } });
      return;
    }
    const done = begin({ screen: DETAIL_SCREEN, item: itemId, reading: key });
    // Another item, plan or reader ends this opening: its late answer is not shown, its next read never starts.
    let open = true;
    let wait: ReturnType<typeof setTimeout> | undefined;
    /** One read of the plan at a time: a failure that may pass is read once more on its own, then by the member. */
    const read = (again: boolean) => {
      // The item may have changed already: a non-urgent render commits before this effect's cleanup runs.
      if (!open || !done.current()) return;
      setResolved({ key, resolution: { state: "loading" } });
      reader.resolvePlan(asked).then((view) => {
        if (open && done.current()) setResolved({ key, resolution: { state: "ready", view } });
      }).catch((error: unknown) => {
        const failure = error instanceof ItemDetailPlanError ? error : new ItemDetailPlanError(null, null);
        // A refusal of the member's right is the screen's at once, whatever item or reading is shown now.
        if (isRightRefusal(failure)) {
          if (done.ownScreen()) planRefused(failure);
          return;
        }
        if (!open || !done.current()) return;
        if (failure.code === "TAKEOFF_ITEM_DETAIL_READING_NOT_FOUND") {
          setRefusedReading(key);
          setResolved({ key, resolution: { state: "none" } });
          return;
        }
        // The affaire itself gone (its rights and session are refused above): the page withdraws the detail.
        if (failure.status === 404 && failure.code === "NOT_FOUND") {
          planRefused(failure);
          return;
        }
        // Only the reader's own failures are classed: an unknown one is not read again.
        const passing = error instanceof ItemDetailPlanError && isPassingPlanFailure(error);
        if (passing && !again) {
          wait = setTimeout(() => read(true), PLAN_READ_AGAIN_AFTER_MS);
          return;
        }
        // The button goes with this error at its first click (the plan shows loading): one read per click.
        setResolved({ key, resolution: { state: "error", message: itemDetailPlanErrorLabel(failure.code, failure.status, passing),
          retry: passing ? () => { if (open) read(true); } : undefined } });
      });
    };
    read(false);
    return () => {
      open = false;
      clearTimeout(wait);
    };
    // `begin` is stable; `itemId` is part of `key`. Not the reader: a plan resolves on the affaire alone, whatever the list
    // (another perimeter keeps the plan shown).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const resolution: ItemDetailPlanResolution = resolved.key === key ? resolved.resolution
    : request.current ? { state: "loading" } : { state: "none" };
  const view = resolution.state === "ready" ? resolution.view : null;
  const answer = choice.kind === "reading" && choice.current ? choice.reading.answer : null;
  // The count's perimeter and its identical symbols, on the reading shown in any perimeter: its search starts from the
  // current reading's own answer only (`symbolSource`), so an earlier reading offers none.
  const checkCountScope = isTakeoffCountUnit(line?.expectedUnit);
  const loadSymbolSearch = checkCountScope && !!answer;
  const [symbolCountRead, setSymbolCountRead] = useState<(SymbolCountScopeRead & { itemId: string }) | null>(null);
  const updateSymbolCountRead = useCallback((read: SymbolCountScopeRead | null) =>
    setSymbolCountRead(read ? { ...read, itemId } : null), [itemId]);
  const canReviewAnswer = answer?.outcome === "measured" || (answer && reading?.verifiedMarks?.verified);
  const reviewId = canReviewAnswer && !gone && onGesture ? answer?.answerId ?? null : null;
  // Returning from the targeted review starts a new reader. Wait for its review before offering a decision:
  // a freshly justified row can still have exactly the same quantity, decision revision and plan.
  // Another session can change the measured row while the detail stays open: the review is read again when the window
  // regains focus (the application turns that off by default, APP_SWR_CONFIG).
  const measure = useSWR(reviewId && choice.kind === "reading"
    ? ["poste-measure", viewerKey, projectId, reviewId, readerIdentity(reader), choice.reading, line?.targets, version] : null,
    () => fetchMeasureReview(projectId, reviewId!), { shouldRetryOnError: false, revalidateOnFocus: true });
  useEffect(() => { if (isRightRefusal(measure.error)) onRefused(measure.error); }, [measure.error, onRefused]);
  const review = !measure.isValidating && !measure.error && measure.data && measure.data.answer_id === reviewId && measure.data.item_id === itemId
    && choice.kind === "reading" && measure.data.plan_id === choice.planKey ? measure.data : null;
  const decision = choice.kind === "reading" ? choice.reading.decision : null;
  const decisionDisagrees = !!review && (review.effective_decision !== (decision?.kind ?? null)
    || (!!decision && decision.revision !== review.decision_revision));
  useEffect(() => {
    if (decisionDisagrees) rereadItem(itemId);
  }, [decisionDisagrees, review?.revision, rereadItem, itemId]);
  const showPosteDecision = !reviewId || (!!review && !decisionDisagrees);
  const decisionPending = measure.isValidating || decisionDisagrees;
  const decisionMessage = decisionDisagrees ? "La décision sur cette mesure a changé. Relecture du poste…"
    : decisionPending ? "Vérification de la décision sur cette mesure…" : "Impossible de vérifier la décision sur cette mesure.";
  const canRetain = canReview && !!review && (!review.reason || review.reason === "justification_required");
  const historical = choice.kind === "reading" && !choice.current && view?.reading?.jobId === analysis?.jobId
    && view?.document.kind === "attested" ? storedEvidence : null;
  const earlierPages = historical ? [...historical.observations.map(({ page }) => page), ...historical.pages] : [];
  const pagesRead = earlierPages.length ? earlierPages : view?.plan.pagesRead ?? [];
  const opening = itemDetailOpeningPage({ requested: address.page, answer, pagesRead,
    pageCount: view?.plan.pageCount ?? null, observationId: choice.kind === "reading" ? choice.observationId : null });
  const countRead = symbolCountRead?.itemId === itemId ? symbolCountRead : null;
  const countScope: ItemCountScope = !loadSymbolSearch || !answer ? "current"
    : countRead?.historical.includes(answer.answerId) ? "historical"
      : countRead?.answerId === answer.answerId && countRead.page === opening.page && countRead.confirmed ? "current" : "unconfirmed";
  const acceptedCounts = checkCountScope ? line?.readings.filter(({ decision, quantityDecision }) =>
    decision?.kind === "accepted" && quantityDecision?.source === "verified_count") ?? [] : [];
  const retainedScope: ItemCountScope = !acceptedCounts.length ? "current"
    : acceptedCounts.some((reading) => reading.answer && countRead?.historical.includes(reading.answer.answerId)) ? "historical"
      : !answer || countScope === "unconfirmed" ? "unconfirmed" : "current";
  const pagesOfInterest = itemDetailPagesOfInterest(answer, pagesRead);
  const surfaceObservations = view?.document.kind === "attested" && view.reading?.jobId === answer?.jobId
    ? answer?.observations.filter((observation) => observation.page === opening.page && toUnitToken(observation.unit) === "m2") ?? []
    : [];
  const vectorSurfaces = surfaceObservations.filter(({ vectorItemId }) => vectorItemId);
  const contributions = surfaceObservations.filter(({ takeoffItemId, role }) => takeoffItemId && role === "contribution");
  const surface = vectorSurfaces.length === 1 ? vectorSurfaces[0] : null;
  const surfaceId = surface?.vectorItemId ?? surfaceObservations.find((observation) =>
    observation.method === "vector_reading" && observation.takeoffItemId)?.takeoffItemId;
  const surfaceContribution = surface?.role === "alternative" && contributions.length === 1
    && hasExplicitNetFloorBasis(contributions[0].measurementBasis) ? contributions[0] : null;

  // The address the detail shows now (the same function from one render to the next): a move still waiting for a page does
  // not act once another address arrived (the member's, the router's or the page's).
  const hrefForAddress = useCallback((next: ItemDetailAddress) => givenHrefForAddress?.(next) ?? itemDetailHref(projectId, next, tableQuery),
    [givenHrefForAddress, projectId, tableQuery]);
  const shownAddress = hrefForAddress(address);
  const latestAddress = useRef(shownAddress);
  latestAddress.current = shownAddress;
  const replaceAddress = useCallback((next: ItemDetailAddress, planQuery?: URLSearchParams) => {
    const href = planQuery ? itemDetailHref(projectId, next, planQuery) : hrefForAddress(next);
    // A state of its own (not the router's): Next then follows the address (`useSearchParams`) without a navigation. A
    // move still waiting for a page is dropped once the member went back (`navigation`), so it never meets one under way.
    window.history.replaceState(null, "", href);
    onAddressChange?.(href);
  }, [hrefForAddress, onAddressChange, projectId]);
  /** A view of the item shown: what the centre shows is named, so that the address parses and reopens it. */
  const go = useCallback((next: Partial<ItemDetailAddress>, planQuery?: URLSearchParams) => {
    navigation.current += 1;
    const target = { ...address, ...itemDetailChoiceAddress(choice), ...next };
    if (target.itemId !== address.itemId || target.planKey !== address.planKey || target.jobId !== address.jobId
      || target.answerId !== address.answerId || target.versionId !== address.versionId || target.page !== address.page || target.observationId) delete target.marksRevision;
    replaceAddress(target, planQuery);
  }, [address, choice, replaceAddress]);
  // What a click in the lists aims the plan at once its page is drawn (ItemDetailPlanAim): an observation, a post's first.
  const [aim, setAim] = useState<ItemDetailPlanAimRequest | null>(null);
  const aimSerial = useRef(0);
  // « Surbrillance du poste »: the poste's choice, held above the plan's frame, and whether the member wants it shown.
  const highlightSelection = usePosteHighlightSelection(itemId);
  const highlightSummaries = usePosteHighlightSummary();
  const { choice: highlightChoice, change: changeHighlight } = usePosteHighlight();
  // « Déjà pris »: what other postes took on the page shown, read with the sheet's layers while the member shows it.
  const { on: alreadyTakenOn } = useAlreadyTaken();
  // Choosing a poste shows its elements: a highlight turned off on one poste comes back on the next one chosen.
  useEffect(() => { changeHighlight({ on: true }); }, [changeHighlight, itemId]);
  const aimAt = useCallback((aimed: Omit<ItemDetailPlanAimRequest, "serial" | "at">) =>
    setAim({ ...aimed, serial: ++aimSerial.current, at: performance.now() }), []);
  // An ouvrage repéré of the plan shown turns its page in place (AnalysisReviewFindings): it has no coordinates.
  const turnPlanPage = useMemo<PlanPageTurner>(() => {
    const shows = ({ jobId, fileId }: { jobId: string; fileId: string }) => view?.document.kind === "attested"
      && view.plan.planFileId?.toLowerCase() === fileId.toLowerCase() && view.reading?.jobId.toLowerCase() === jobId.toLowerCase();
    return { shows, turn: (target) => { if (shows(target)) go({ page: target.page, observationId: null }); } };
  }, [go, view]);
  const openItem = useCallback((nextItemId: string) => {
    navigation.current += 1;
    aimAt({ itemId: nextItemId, page: null, observationId: null });
    replaceAddress({ itemId: nextItemId, planKey: analysis?.planKey ?? null, jobId: analysis?.jobId ?? null,
      page: null, source: null, answerId: null, observationId: null, versionId: address.versionId });
  }, [address.versionId, aimAt, analysis, replaceAddress]);
  const openItemOnSheet = useCallback((nextItemId: string) => {
    navigation.current += 1;
    replaceAddress({ itemId: nextItemId, planKey: analysis?.planKey ?? view?.plan.key ?? null, jobId: analysis?.jobId ?? null,
      page: opening.page, source: null, answerId: null, observationId: null, versionId: address.versionId });
  }, [address.versionId, analysis, opening.page, replaceAddress, view?.plan.key]);

  const move = useCallback(async (step: -1 | 1) => {
    if (analysis && position && position.index + step >= navigationTotal) return;
    const asked = navigation.current;
    const from = latestAddress.current;
    let next = queue.neighbour(itemId, step);
    if (!next && !queue.find(itemId) && step > 0) {
      // From an item outside the filter, down leads into the queue.
      const first = context?.page.lines[0]?.itemId ?? null;
      if (first) next = { itemId: first };
    }
    if (next && "offset" in next) {
      const done = beginList({ screen: listScreen, item: itemId });
      try {
        const page = await reader.readQueue({ kind: "page", offset: next.offset });
        if (!done.ownScreen()) return;
        setRights(page.canReview);
        // The member went back or elsewhere meanwhile, or another address arrived: the move is dropped.
        if (!done.current() || navigation.current !== asked || latestAddress.current !== from) return;
        queue.add(page);
        setRevision((value) => value + 1);
      } catch (caught) {
        if (isRightRefusal(caught)) {
          if (done.ownScreen()) onRefused(caught);
          return;
        }
        if (!done.current() || navigation.current !== asked) return;
        if (!onRefused(caught)) setNotice("La page suivante des postes n'a pas pu être lue.");
        return;
      }
      next = queue.neighbour(itemId, step);
    }
    if (next && "itemId" in next) openItem(next.itemId);
    else setNotice(step > 0 ? "Dernier poste de la sélection." : "Premier poste de la sélection.");
  }, [analysis, beginList, context, itemId, listScreen, navigationTotal, onRefused, openItem, position, queue, reader]);

  const { back, statusTrail, shownTrail, backs } = useItemDetailWayBack({ projectId, tableQuery, itemId, navigation, onBack, trail, returnTo,
    index: analysis ? null : position?.index ?? null, pageLimit: context?.page.limit ?? 0 });
  // A poste removed leaves the detail for its neighbour in the list, else for the list: never an empty screen. The table's
  // list is read again without it (the frozen queue's next page moved up by one); an analysis' list, read at its revision,
  // offers the neighbour already loaded.
  const posteRemoved = ({ itemId: removed, label }: { itemId: string; label: string }) => {
    const asked = navigation.current;
    const leave = (nextItemId: string | null) => {
      if (onPosteRemoved) onPosteRemoved({ itemId: removed, label, nextItemId });
      else setNotice(`Poste « ${label} » supprimé.`);
      if (navigation.current !== asked) return;
      if (nextItemId) openItem(nextItemId);
      else back();
    };
    if (!analysis && position && context) {
      void itemDetailAfterRemoval({ index: position.index, limit: context.page.limit, removedItemId: removed,
        readPage: (offset) => reader.readQueue({ kind: "page", offset }) }).catch(() => null).then(leave);
      return;
    }
    const near = [queue.neighbour(removed, 1), queue.neighbour(removed, -1)].find((next) => next && "itemId" in next);
    leave(near && "itemId" in near ? near.itemId : null);
  };

  // What is offered on what is shown: the one rule the buttons, the keys and the page's confirmations read.
  const offer = useCallback((requested: ItemDetailOfferedGesture) =>
    itemDetailGestureOffer({ line: line!, choice, canReview: canReview && Boolean(onGesture) }, requested), [canReview, choice, line, onGesture]);
  const gesture = useCallback((requested: ItemDetailKeyGesture, initial: string | null, quantityChoice?: ItemQuantityChoice) => {
    if (!line) return;
    const offered = offer(requested);
    if (!offered.offered) {
      const mention = requested === "accept_measured" && canRetain && offered.reason === "ineligible"
        && (offered.ineligibility === "anomaly" || offered.ineligibility === "dpgf_gap");
      setNotice(itemDetailGestureRefusalLabel(requested, offered) + (mention ? " Ouvrez « Retenir cette mesure »." : ""));
      return;
    }
    onGesture!({ gesture: requested, line, initial, key, ...(quantityChoice ? { quantityChoice } : {}) });
  }, [canRetain, key, line, offer, onGesture]);
  // The detail's moves and confirmations for the page's tools: the latest ones, behind one stable object.
  const { control: retentionControl, retention } = useMeasureRetentionTool(
    answer && canRetain && showPosteDecision && onGesture && choice.kind === "reading"
      && !offer("accept_measured").offered ? review : null,
  );
  // A collapsed « Poste sélectionné » panel (a sheet under 64rem) is opened first; the focus follows once it is shown.
  const showEvidence = () => {
    panels.set("poste", true);
    setFocusEvidence(true);
  };
  const latestActions = useRef<TakeoffToolActions>({ move: () => undefined, prepare: () => false, evidence: () => undefined });
  latestActions.current = {
    move: (step) => void move(step),
    evidence: showEvidence,
    prepare(requested, prefill) {
      if (!line || !onGesture || confirming) return false;
      if (requested === "accept_measured" && retention) {
        return Boolean(retentionControl.current?.prepare(retention.answerId, retention.revision));
      }
      if (!offer(requested).offered) return false;
      if (prefill?.dpgf && (requested !== "enter_quantity" || !sameItemDpgfProposal(prefill.dpgf, itemDpgfProposal(line)))) return false;
      onGesture({ gesture: requested, line, initial: null, key, prefill: prefill ?? {} });
      return true;
    },
  };
  const toolActions = useMemo<TakeoffToolActions>(() => ({
    move: (step) => latestActions.current.move(step),
    prepare: (requested, prefill) => latestActions.current.prepare(requested, prefill),
    evidence: () => latestActions.current.evidence(),
  }), []);

  // The journal of the item shown: a refusal of one of its reads withdraws the detail while that item is shown; a
  // refusal of the member's right, while this screen is the one that read it, whatever item is shown now.
  const historyRefused = useMemo(() => {
    if (!line) return onRefused;
    // The journal is the list reader's (`historyScope`): another perimeter's reader reads its own.
    const done = beginList({ screen: listScreen, item: line.itemId });
    return (caught: unknown) => ((isRightRefusal(caught) ? done.ownScreen() : done.current()) ? onRefused(caught) : true);
  }, [beginList, line, listScreen, onRefused]);

  // The page is told what is shown and what it offers, so that a confirmation never outlives what opened it.
  const offeredNow = line && !gone && choice.kind !== "mismatch" && load.state === "ready"
    ? OFFERED_GESTURES.filter((requested) => offer(requested).offered) : null;
  const offeredKey = offeredNow?.join(",") ?? null;
  const tableAddress = useMemo(() => readItemTableAddress(new URLSearchParams(tableQuery), ITEM_TABLE_PARAM_PREFIX), [tableQuery]);
  const tableScope = tableAddress.scope;
  // A BIM survey's entry is the whole affaire's: offered in that perimeter alone (a plan's or an analysis's list is a plan's).
  const unmeasuredSurvey = Boolean(line && offeredNow && !offeredNow.includes("enter_quantity")
    && tableScope.kind === "affaire" && canReview && onGesture && canEnterUnmeasuredBimSurvey(line));
  const tellShown = useEffectEvent((shown: ItemDetailShown | null) => onShown?.(shown));
  useEffect(() => {
    tellShown(line && offeredNow ? { key, line, offered: offeredNow, countScope, unmeasuredSurvey } : null);
    // `offeredKey` stands for the gestures offered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, line, offeredKey, countScope, unmeasuredSurvey]);
  useEffect(() => () => tellShown(null), []);

  // Escape comes back to the table from the whole « Poste sélectionné » panel, its heading and its tag included, as from the list
  // (Enter gives the evidence the focus). Read from the page, so a dialog opened from the panel keeps its own Escape.
  const onPosteKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
      || event.nativeEvent.isComposing || isItemDetailFieldTarget(event.target) || !(event.target instanceof Element)) return;
    const pane = event.target.closest(`[${WORKSPACE_PANE_ATTRIBUTE}]`);
    if (!pane?.querySelector(`#${COUNT_CONFIRMATION_TARGET}`)) return;
    event.preventDefault();
    back();
  };

  const onListKey = (event: ReactKeyboardEvent<HTMLUListElement>) => {
    const action = itemDetailKeyAction({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
      shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing },
    isItemDetailFieldTarget(event.target) && event.target !== event.currentTarget);
    if (!action) return;
    event.preventDefault();
    if (action.kind === "move") void move(action.step);
    else if (action.kind === "evidence") showEvidence();
    else if (action.kind === "back") back();
    else gesture(action.gesture, action.initial);
  };
  // The same keys read on the document from 64rem (ItemDetailKeys), where the list may be closed; never Échap, which
  // leaves the screen from the list or from « Poste sélectionné » alone. A decision key read there decides on the item the member
  // has under the eyes: with « Poste sélectionné » closed, the first press opens it and decides nothing, the next one decides.
  const onKeyAction = (action: ItemDetailKeyAction) => {
    if (action.kind === "move") void move(action.step);
    else if (action.kind === "evidence") showEvidence();
    else if (action.kind === "gesture") {
      if (panels.open.poste) gesture(action.gesture, action.initial);
      else panels.set("poste", true);
    }
  };
  const shownItemId = line?.itemId;
  useEffect(() => {
    if (!shownItemId || window.location.hash !== `#${COUNT_CONFIRMATION_TARGET}`) return;
    setPanel("poste", true);
    setFocusEvidence(true);
  }, [shownItemId, setPanel]);
  useEffect(() => {
    if (!focusEvidence || panels.open.poste !== true) return;
    setFocusEvidence(false);
    evidence.current?.focus();
  }, [focusEvidence, panels.open.poste]);

  // A guided review owns the focus when it opens another plan in the filtered reader.
  const guidingSymbols = useGuidingSymbols();
  // Under 64rem the list holds the item keys: a folded « Liste des postes » opens before the screen gives it the focus, else the
  // focus would land on a hidden list and the keyboard be left nowhere. The member may fold it again. From 64rem the
  // list is a window, closed at first, and its keys are read from the plan (ItemDetailKeys): the plan takes the focus,
  // or the list where the member has it open.
  const [focusList, setFocusList] = useState(false);
  const focusPostes = useEffectEvent(() => {
    if (guidingSymbols) return;
    // An address that ends on the marks opens their sheet: the list neither folds it nor takes the focus.
    if (narrow && window.location.hash === `#${COUNT_MARKS_PANEL_ID}`) return;
    if (narrow) panels.set("postes", true);
    if (narrow || panels.open.postes) setFocusList(true);
    else screen.current?.querySelector<HTMLElement>(PLAN_REGION)?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (load.state !== "ready") return;
    const keep = keepFocus.current;
    keepFocus.current = false;
    if (!analysis && !keep) focusPostes();
  }, [analysis, load.state]);
  useEffect(() => {
    if (!focusList || panels.open.postes !== true) return;
    setFocusList(false);
    list.current?.focus({ preventScroll: true });
  }, [focusList, panels.open.postes]);

  const { armFor, arm: armPointing, clear: clearArm } = usePendingPointing(itemId, address.page);
  useEffect(() => {
    if (!armFor && (!analysis || document.activeElement !== list.current)) return;
    document.getElementById(`poste-detail-${itemId}`)?.scrollIntoView?.({ block: "nearest" });
  }, [analysis, itemId, found?.index, armFor]);

  // The queue as read so far (`revision` follows its pages), the item outside the filter first.
  const shownLines = revision >= 0 ? [...(outsideHere && !found ? [outsideHere.line] : []), ...(context?.page.lines ?? [])]
    .map((entry) => fresh[entry.itemId]?.line ?? entry) : [];
  // Group by the refreshed answers in one pass. They do not change the order of the frozen queue.
  const visibleLines: ItemDetailLine[] = [];
  const nonFound: ItemDetailLine[] = [];
  for (const entry of shownLines) {
    const current = analysis && entry.readings.find(({ planKey, answer }) =>
      planKey === analysis.planKey && answer?.jobId === analysis.jobId)?.answer;
    if (analysis && (current?.outcome ?? context?.evidence?.[entry.itemId]?.outcome) === "not_found") nonFound.push(entry);
    else visibleLines.push(entry);
  }

  // The counted marks of the reading shown (lot 5): its answer, the items of the queue by their label, and the items of
  // the same reading a mark may be given to. Only the item's current reading: an earlier one's plan is another sheet, and
  // its own marks are not readable by its job yet.
  const earlierReading = choice.kind === "reading" && !choice.current && choice.reading.answer ? choice : null;
  // A reading that is not the poste's current one on its plan, whether or not that current one answered yet: the tools
  // that act on the current reading's copy of the plan (« Mesurer ce poste », the hand measures) are never offered on it.
  const olderReading = choice.kind === "reading" && !choice.current;
  // An earlier reading's own answer, as the server proved it with its plan (the job answered the item there): its marks,
  // read only, on its own copy of the plan.
  const earlierAnswer = earlierReading && view?.reading?.jobId === earlierReading.jobId ? view.reading.answer ?? null : null;
  const earlierJob = earlierReading?.jobId ?? null;
  const marksAnswer = useMemo<CountMarksAnswer | null>(() => (reading?.answer ? { answerId: reading.answer.answerId,
    jobId: reading.answer.jobId, scopePages: [...new Set([...reading.answer.searchedPages, ...reading.answer.unreadablePages])] }
    : earlierAnswer && earlierJob ? { answerId: earlierAnswer.answerId, jobId: earlierJob, scopePages: earlierAnswer.scopePages }
      : null), [earlierAnswer, earlierJob, reading]);
  // What the reading measured for this poste on this plan: « Repères du poste » says it beside its marks.
  const marksMeasure = reading?.answer?.outcome === "measured" && reading.answer.quantity
    ? { quantity: reading.answer.quantity.quantity, unit: reading.answer.quantity.unit } : null;
  const sentJob = reading?.sent ? reading.answer?.jobId : null;
  const symbolSource = address.marksRevision === undefined && canReview && loadSymbolSearch && !sentJob && view?.document.kind === "attested"
    && reading?.answer && view.reading?.answer?.answerId === reading.answer.answerId
    ? { answerId: reading.answer.answerId, page: opening.page } : null;
  const confirmationHref = symbolSource && choice.kind === "reading" && choice.reading.decision?.kind !== "set_aside"
    && line?.reasons.includes("quantity_choice") && tableScope.kind === "affaire"
    ? `${itemDetailHref(projectId, { ...address, ...itemDetailChoiceAddress(choice), page: opening.page,
      answerId: symbolSource.answerId, observationId: null }, tableQueryForPlan(tableQuery, choice.planKey))}#${COUNT_CONFIRMATION_TARGET}`
    : null;
  const viewer = viewerKey ?? String(readerIdentity(reader));
  // The quote's contribution of the reading shown, once sent: the same in every perimeter (the current reading's alone).
  const revisionRead = useContributionRevisions(viewer, projectId, sentJob ? [{ jobId:sentJob, itemId }] : []);
  useEffect(() => {
    if (isRightRefusal(revisionRead.error)) onRefused(revisionRead.error);
  }, [revisionRead.error, onRefused]);
  const versions = sentJob && !isRightRefusal(revisionRead.error) ? revisionRead.data?.[sentJob] : undefined;
  const destination = versions?.find(v=>v.version_id===address.versionId) ?? (!address.versionId && versions?.length===1 ? versions[0] : undefined);
  const revisionItem = destination?.items.find(i=>i.item_id===itemId);
  const revisionEditable = address.marksRevision === undefined
    && !!(canReview && destination?.editable && revisionItem?.current && reading?.unit!=="running" && reading?.unit!=="queued" && reading?.attempt?.unit!=="queued" && reading?.attempt?.unit!=="running");
  const revisionReceipt = revisionEditable ? destination?.receipt_id : null;
  const revisionVersion = destination?.version_id;
  const revisionMarks = useRevisionMarksReader(projectId,sentJob,revisionVersion,revisionReceipt);
  const refreshRevision = revisionRead.mutate;
  const itemLabels = Object.fromEntries(shownLines.map((entry) => [entry.itemId, entry.label]));
  // The item of each answer the detail knows (the answer shown, every reading of the queue loaded): a save names every
  // answer its command changed, with the item when the marks know it (a reattribution's target, another item holding a
  // moved mark), maybe once another item is shown, and each one's item is read again, its acceptance reopened too.
  const answerItems = useRef<Record<string, string>>({});
  for (const entry of shownLines) for (const other of entry.readings) if (other.answer) answerItems.current[other.answer.answerId] = entry.itemId;
  if (marksAnswer) answerItems.current[marksAnswer.answerId] = itemId;
  const [layersRefresh, setLayersRefresh] = useState(0);
  const marksSaved = useCallback((answers: ReadonlyArray<{ answerId: string; itemId: string | null }>) => {
    const items = new Set(answers.flatMap(({ answerId, itemId: named }) => named ?? answerItems.current[answerId] ?? []));
    for (const target of items) rereadItem(target);
    if (sentJob) void refreshRevision();
    setLayersRefresh((value) => value + 1);
  }, [rereadItem, refreshRevision, sentJob]);

  const toolError = load.state === "missing" || gone ? TAKEOFF_TOOL_NOT_FOUND
    : load.state === "error" ? "Les postes du métré n'ont pas pu être lus. Revenez aux postes puis réessayez."
      : choice.kind === "mismatch" ? "Ce lien ne désigne pas une lecture de ce poste." : null;
  const toolPlanName = choice.kind === "reading" || choice.kind === "dossier" ? choice.planName : null;
  const documentKey = itemDetailPlanPdfSource(view)?.key ?? null;
  // Match the selected current reading to the PDF resolved by the server, even when two plans have the same page number.
  const proofAnswer = answer && (!view || (view.reading?.jobId === answer.jobId && view.reading.answer?.answerId === answer.answerId)) ? answer : null;
  const toolPlanIdentity = useToolPlanIdentity(itemId, key, opening.page, documentKey, proofAnswer?.answerId, proofAnswer?.revision);
  // Its place in the list: under the gap filter, the items read again since that left it are counted as the table would.
  const gaps = tableAddress.filter.gap === "review";
  const settled = gaps ? Object.entries(fresh).filter(([id, entry]) => queue.find(id) && !entry?.line?.gap?.requiresReview).length : 0;
  const toolQueue = useMemo(() => (queueIndex === null ? null : { index: queueIndex, total: navigationTotal, gaps, settled }),
    [queueIndex, navigationTotal, gaps, settled]);
  const canDecide = canReview && Boolean(onGesture);
  // An entry whose outcome is unknown: the item is named, none of its quantities is, until it is read again.
  const unknownState = unconfirmed[itemId] ? `${UNKNOWN_ITEM_STATE} - ${unconfirmed[itemId] === "reading" ? READING_ITEM_STATE : "Poste à relire"}` : null;
  const blockedBy = unknownState ?? toolError;
  const blocked = blockedBy !== null;
  const listRevisionId = fresh[itemId]?.listRevisionId ?? (outsideHere ?? context)?.listRevisionId ?? null;
  const toolView = useMemo<TakeoffToolViews["detail"] | null>(() => {
    if (blockedBy) return { query: tableQuery, error: blockedBy };
    if (!line || offeredKey === null) return null;
    const offered = TAKEOFF_TOOL_GESTURES.filter((requested) => offeredKey.split(",").includes(requested)
      || (requested === "accept_measured" && retention));
    return { query: tableQuery, revisionId: listRevisionId, line, planName: toolPlanName, planIdentity: toolPlanIdentity,
      decision: showPosteDecision ? { shown: true } : { shown: false, pending: decisionPending, message: decisionMessage },
      queue: toolQueue, canDecide, offered, retention, confirming, actions: toolActions };
  }, [blockedBy, tableQuery, listRevisionId, offeredKey, line, toolPlanName, toolPlanIdentity, showPosteDecision, decisionPending, decisionMessage,
    toolQueue, canDecide, retention, confirming, toolActions]);
  useTakeoffToolView("detail", hideItem ? null : toolView);

  // The pending gesture is for exactly one answer and one page of this sheet.
  const newPosteJob = canReview && !hideItem && address.marksRevision === undefined && !olderReading && !sentJob && !blocked
    ? marksAnswer?.jobId ?? null : null;
  const [composer, setComposer] = useState<string | null>(null);
  const formKey = newPosteJob ? JSON.stringify([key, newPosteJob, opening.page]) : "list";
  const posteDialog = composer === formKey;
  if (composer && !posteDialog) setComposer(null);
  const openComposer = () => {
    if (newPosteJob) setPanel("postes", true);
    setComposer(formKey);
  };
  const newPoste: NewPosteOnPlan | null = newPosteJob ? { open: openComposer } : null;
  // « Mesurer ce plan à la main »: read for a member who reviews, on the dossier's copy of a plan no reading answered,
  // or on a poste no plan is offered to yet (then the detail says where a plan is confirmed to be measured by hand).
  const handNeverRead = canReview && choice.kind === "none" && Boolean(line);
  const handAnalysis = useHandAnalysisPlans(projectId, canReview && choice.kind === "dossier" || handNeverRead);
  const neverReadMessage = handNeverRead && handAnalysis.offered ? ITEM_NEVER_READ_HAND_MESSAGE : ITEM_NEVER_READ_MESSAGE;
  const planOptions: Parameters<typeof useItemDetailPlan>[0] = { toolQuery: blocked ? undefined : tableQuery, toolIdentity: toolPlanIdentity,
    resolution: blocked ? { state: "none" } : line ? resolution : { state: "loading" }, page: opening.page, pagesOfInterest,
    onPage: (page) => go({ page, observationId: null }), onDocumentState: setDocumentState,
    emptyMessage: choice.kind === "none" && line ? neverReadMessage : "Aucun plan n'est associé à ce poste pour le moment.", insets };
  // The hand measures of a poste in a metric length (lengths laid or followed on the plan) or in m² (surfaces traced):
  // on the exact copy a reading sealed (or, on a plan no reading answered, the dossier's copy the confirmed preparation
  // names), from the table as in a review, never on an earlier reading or on a sent
  // revision's proof. Nothing of them goes to the reader or the assistant.
  const handPlan = view?.plan ?? null;
  const hasPlanAreas = Boolean(handPlan?.planAreas?.length);
  // Once a plan is opened by hand, the page is read again on its new analysis, where every hand tool and gesture applies.
  const handAnalysisFile = canReview && view?.document.kind === "dossier" ? view.document.planFileId : null;
  const handAnalysisPlan = handAnalysisFile ? handAnalysis.plans.find((entry) => entry.plan_file_id === handAnalysisFile) ?? null : null;
  const openedByHand = (opened: HandAnalysisOpened) => {
    go({ planKey: opened.planKey ?? handPlan?.key ?? address.planKey, jobId: opened.jobId, answerId: null, observationId: null,
      source: null, page: null });
    window.location.reload();
  };
  const handUnit = line?.expectedUnit ?? null;
  const handPlace = () => ({ earlierReading: olderReading, sentRevision: address.marksRevision !== undefined, blocked, hidden: hideItem,
    documentUnavailable: view?.document.kind === "unavailable", contentSha256: handPlan?.contentSha256, planFileId: handPlan?.planFileId,
    dossier: view?.document.kind === "dossier", pageCount: handPlan?.pageCount });
  const handOn = handMeasuresOffered({ ...handPlace(), unit: handUnit });
  // « Tracer puis choisir » on the same copy whatever the poste's unit (a served unit stands for it): the scope is mounted
  // for it alone (pickOnly) where the poste's own tools are not offered for its unit. The shapes too, even on a framed plan.
  const copyOn = handMeasuresOffered({ ...handPlace(), unit: "m" }), pickOn = !hasPlanAreas && copyOn;
  const shapeTarget = useMemo<HandMeasuresTarget | null>(() => ((handOn || copyOn) && handPlan ? { itemId, unit: handUnit ?? "",
    plan: { logicalId: handPlan.key, planFileId: handPlan.planFileId!, generation: handPlan.generation, contentSha256: handPlan.contentSha256! } }
    : null), [copyOn, handOn, handPlan, handUnit, itemId]);
  const handTarget = handOn || pickOn ? shapeTarget : null;
  // « Postes compatibles »: a poste chosen opens on this page of this copy with what the plan pointed (PostePreselection).
  const preselection = usePreselectionChoice(itemId);
  const choosePoste = (choice: PreselectionChoice) => {
    preselection.choose(choice, handTarget ? `${handTarget.plan.logicalId}|${handTarget.plan.contentSha256}` : null);
    if (choice.itemId !== itemId) openItemOnSheet(choice.itemId);
  };
  const entryOffered = Boolean(line && offer("enter_quantity").offered);
  const retainLatest = useRef<(prefill: HandMeasurePrefill) => void>(() => undefined);
  retainLatest.current = (prefill) => {
    if (!line || !onGesture || !handPlan) return;
    if (confirming) {
      setNotice("Une confirmation est déjà ouverte : terminez-la avant de retenir les tracés.");
      return;
    }
    const offered = offer("enter_quantity");
    if (!offered.offered) {
      setNotice(itemDetailGestureRefusalLabel("enter_quantity", offered));
      return;
    }
    onGesture({ gesture: "enter_quantity", line, initial: prefill.quantity, key, measure: { ...prefill, planKey: handPlan.key } });
  };
  const handRetain = useMemo<HandMeasuresRetain | null>(() => (handOn && handTarget && line && handPlan ? {
    ...handMeasureRetain({ line, planKey: handPlan.key, canReview: canReview && Boolean(onGesture), offered: entryOffered }),
    onRetain: (prefill) => retainLatest.current(prefill),
  } : null), [canReview, entryOffered, handOn, handPlan, handTarget, line, onGesture]);
  // « Retenir cette longueur » and « Couleur du réseau » (ItemDetailReadingLength): where the hand measures may retain here,
  // on the current reading shown, not yet decided nor sent. A run offered is drawn on the plan; its tap brings it into view
  // and opens the same entry as the hand measures' « Retenir ».
  const showVectorLength = (offer: VectorLengthOffer) => {
    go({ page: offer.page, observationId: offer.observationId, answerId: answer?.answerId ?? null });
    aimAt({ itemId, page: offer.page, observationId: offer.observationId, document: planDocument(answer?.jobId, view?.plan.planFileId) });
  };
  const readingLength = useReadingLength({ itemId, projectId, viewer: String(readerIdentity(reader)), version, line,
    answer: !hasPlanAreas && handRetain && !handRetain.refusal && line && !itemPlansRetained(line) && choice.kind === "reading"
      && choice.current && !choice.reading.sent && !choice.reading.decision && answer && view?.reading?.jobId === answer.jobId ? answer : null,
    plan: view ? { key: view.plan.key, planFileId: view.plan.planFileId ?? null, contentSha256: view.plan.contentSha256 ?? null } : null,
    primary: !reviewAction, show: showVectorLength, retain: (prefill) => retainLatest.current(prefill) });
  const { vectorLength, vectorBand } = readingLength;
  // The other lengths of the reading only say what of them lies in such a band: they are not recalculated.
  const readingBand = useReadingBandSignal({ projectId, planContentSha256: view?.plan.contentSha256 ?? null, viewer: String(readerIdentity(reader)),
    jobId: answer?.jobId ?? null, planFileId: view?.plan.planFileId ?? null, observations: answer?.observations ?? null, skip: Boolean(vectorBand) });
  // « Liaisons verticales » (PosteVerticalLinks): the tool's own rule, whatever the poste's readings, decisions or sends: a
  // takeoff operator, a poste in a metric length or counted in units, the affaire's rubric holding a vertical. Its dialog
  // opens over this screen, for the poste it was opened on, and writes the part itself; the poste is read again after.
  const verticalMeasure = posteVerticalMeasure(line?.expectedUnit);
  // The rubric and the affaire's parts are counted once per affaire. In a plan's scope the line does not carry the part:
  // the affaire's is read, for a reader too, once the rubric holds a vertical or the affaire a part (a part stays to see and
  // withdraw after the rubric lost its last vertical, or when its poste's unit no longer takes one); an affaire without
  // either costs no read per poste.
  const planScope = tableScope.kind !== "affaire";
  const verticalCounts = useVerticalLinksCounts(projectId,
    Boolean(line && !blocked && !hideItem && (verticalMeasure ? canReview || planScope : planScope)));
  const verticalHolds = Boolean(verticalMeasure) && verticalCounts.verticals > 0;
  const verticalOffered = verticalHolds && canReview;
  const affaireParts = planScope && verticalCounts.parts > 0;
  // The poste the dialog was opened on.
  const [verticalFor, setVerticalFor] = useState<string | null>(null);
  const [verticalWrites, setVerticalWrites] = useState(0);
  const measureChanged = onMeasureChanged ?? rereadItem;
  const verticalWritten = (result: PosteVerticalPartResult) => {
    setVerticalFor(null);
    setVerticalWrites((value) => value + 1);
    setNotice(result.part.active ? RUBRIC_POSTE_SENTENCES[result.action === "set" ? "added" : "updated"](
      formatRubricQuantity(result.part.quantity, result.part.measure, result.part.unit)) : RUBRIC_POSTE_SENTENCES.withdrawn);
    measureChanged(itemId);
  };
  // A refusal of the part's gesture (the poste or the rubric changed meanwhile): the poste is read again with its part.
  const verticalStale = () => measureChanged(itemId);
  // The part's block also stands on a poste whose unit no longer takes a vertical: its part is to withdraw from there.
  const verticalPart = line && (verticalMeasure || line.verticalPart?.active || affaireParts) && !hideItem ? (obtainOffers: boolean) => (
    <PosteVerticalPartSection key={itemId} projectId={projectId} itemId={itemId} line={line} wholeAffaire={!planScope}
      readAffaire={verticalHolds || affaireParts}
      version={version + verticalWrites} offered={verticalOffered} canWithdraw={canReview && !blocked} obtainOffers={obtainOffers}
      onOpen={() => setVerticalFor(itemId)} onWritten={verticalWritten} onStale={verticalStale} />
  ) : null;
  const surfaceHref = surfaceId && answer ? takeoffReviewHref({
    projectId, jobId: answer.jobId, targeted: true, line: surfaceId, surface: surfaceId,
    versionId: surface?.vectorItemId ? undefined : address.versionId,
  }) + (surfaceContribution?.takeoffItemId ? `&${new URLSearchParams({
    reponse: answer.answerId, contribution: surfaceContribution.takeoffItemId, surfacePoste: surfaceId,
    ...(address.versionId && { devis: address.versionId }),
  })}` : "") : null;
  // « Mesurer une pièce dans l’atelier » (from 64rem, the detail only): the workshop on the reading and the page shown,
  // its room tool armed on arrival. Offered where the workshop can open on this proof (the current reading's answer saw
  // the page, the item is in the list the workshop reads) and its sheet takes a room there, which the reading's vector
  // pages say.
  const roomProof = !narrow && !blocked && !hideItem && canReview && address.marksRevision === undefined && position
    && choice.kind === "reading" && choice.current && answer && view?.document.kind === "attested" && view.plan.planFileId
    && view.reading?.answer?.answerId === answer.answerId
    ? answer.observations.filter((observation) => observation.page === opening.page) : [];
  const roomHref = useRoomToolHref({ job: canReview && answer ? answer.jobId : null, proof: roomProof, planFileId: view?.plan.planFileId,
    page: opening.page, reader: [viewerKey, readerIdentity(reader)], href: (hasVectorReference) => (answer && position
      ? atelierRoomToolHref(projectId, { itemId, answerId: answer.answerId, page: opening.page, hasVectorReference },
        itemTableReturnHref(projectId, tableQuery, { itemId, offset: itemTablePageOffset(position.index, context?.page.limit ?? 0) }).split("?")[1] ?? "")
      : null) });
  /**
   * Another address of the item in `perimeter`, pushed (`openAddress`), so that the browser's way back returns to the
   * perimeter or plan left. The screen stays, the item with it; only the list is read again.
   */
  const pushAddress = (target: ItemDetailAddress, perimeter: ItemDetailPerimeter) => {
    if (!openAddress) return;
    navigation.current += 1;
    openAddress(itemDetailHref(projectId, target, withItemTableParams(tableQuery, itemDetailPerimeterParams(perimeter))),
      perimeter.kind === "analysis" ? { planKey: perimeter.planKey, jobId: perimeter.jobId } : undefined);
  };
  /**
   * Another plan of the item, the perimeter following it: a plan-scoped list to that plan where the item is read there (a
   * plan-scoped list holds the items with a reading there), the analysis of the reading opened (`jobId`) in the analysis
   * perimeter; the whole affaire otherwise, where the item has every plan.
   */
  const perimeterOnPlan = (planKey: string, jobId: string | null): ItemDetailPerimeter => {
    if (analysis) return jobId ? { kind: "analysis", planKey, jobId } : { kind: "affaire" };
    if (tableScope.kind === "plan" && line?.readings.some((entry) => entry.planKey === planKey)) return { kind: "plan", planKey };
    return { kind: "affaire" };
  };
  const onPlan = (planKey: string, jobId: string | null) => {
    const at = { planKey, jobId, receipt: planKey === view?.plan.key ? address.receipt : undefined,
      page: null, source: null, answerId: null, observationId: null };
    if (!openAddress) {
      go(at);
      return;
    }
    const target: ItemDetailAddress = { ...address, ...at };
    delete target.marksRevision;
    pushAddress(target, perimeterOnPlan(planKey, jobId));
  };
  const planMenu = useReviewPlanMenu({ analysis, otherPlans, projectId, viewerKey, itemId, version,
    menuSource: readerIdentity(reader) });
  /**
   * Another plan of the item, from the analysis perimeter (« Changer de plan »): the analysis of its reading, or the
   * whole affaire for a plan nothing read yet; the item kept, nothing of this reading's page, answer or mark.
   */
  const openPlan = (planKey: string, jobId: string | null) => {
    if (!analysis || planKey === analysis.planKey) return;
    pushAddress({ itemId, planKey, jobId, page: null, source: null, answerId: null, observationId: null, versionId: address.versionId },
      perimeterOnPlan(planKey, jobId));
  };
  const rows: ItemDetailPosteRow[] = visibleLines.map((entry) => {
    const earlier = analysis && !entry.readings.some(({ answer }) => answer?.jobId === analysis.jobId);
    const historicalEntry = fresh[entry.itemId]?.evidence?.[entry.itemId] ?? context?.evidence?.[entry.itemId];
    const quantity = earlier ? historicalEntry?.quantity && { quantity: historicalEntry.quantity.value, unit: historicalEntry.quantity.unit }
      : entry.observed;
    const state = earlier ? (historicalEntry ? ITEM_DETAIL_OUTCOME_LABELS[historicalEntry.outcome] : "Lecture antérieure")
      : analysis && entry.decision !== "none" ? ITEM_DECISION_LABELS[entry.decision] : describeItemLineState(entry);
    return { itemId: entry.itemId, label: entry.label, quantity: quantity ? formatItemQuantity(quantity.quantity, quantity.unit) : null,
      state: `${state}${!found && !outside?.carried && entry.itemId === outside?.line.itemId ? " - hors du filtre" : ""}`,
      // An earlier reading's quantity is that one plan's; the item's own is its total over the plans it adds up.
      plans: earlier ? 0 : itemTotalPlanCount(entry),
      unit: entry.expectedUnit,
      waitingUnit: !quantity && !entry.entry && entry.decision !== "set_aside" && entry.readings.some(({ answer, planKey }) =>
        answer?.reasonCode === MANUAL_POSTE_REASON && planKey === shownPlanOf(choice)) ? entry.expectedUnit : null,
      manual: entry.readings.some(({ answer }) => answer?.reasonCode === MANUAL_POSTE_REASON),
      sign: earlier ? null : itemDetailPosteSign(entry, Boolean(analysis) || showPosteDecision) };
  });
  // « N à décider » only when the whole list is read: a count of the pages read so far would mislead.
  const allRead = listTotal !== null && shownLines.length >= listTotal;
  // An old reading can share a poste with its replacement. Its current decision belongs to the new reading.
  const toDecide = allRead ? visibleLines.filter(({ decision, readings }) => decision === "pending" &&
    (!analysis || readings.some(({ planKey, answer }) => planKey === analysis.planKey && answer?.jobId === analysis.jobId))).length : 0;
  const progress = analysis && !blocked && queueIndex !== null
    ? `Poste ${queueIndex + 1} sur ${navigationTotal}${allRead ? ` - ${toDecide} à décider` : ""}` : null;
  const steps = { previous, next: hasNext, onStep: (step: -1 | 1) => void move(step) };
  const posteTag = line ? itemDetailTag(line, { showPosteDecision, earlierOutcome: choice.kind === "reading" && !choice.current
    ? historical ? ITEM_DETAIL_OUTCOME_LABELS[historical.outcome] : null : undefined }) : null;
  const revisionShown = sentJob && (revisionRead.error || (versions && (versions.length !== 1 || (destination && revisionItem))));
  const card = unconfirmed[itemId] ? (
    <div role="alert" className="rounded-card border border-border bg-surface p-4 text-sm">État inconnu - {read?.label ?? "Poste"}. {unconfirmed[itemId] === "reading"
      ? "Relecture en cours…" : <Button variant="outline" onClick={() => rereadItem(itemId, true)}>Relire le poste</Button>}</div>
  ) : toolError ? <Alert variant="danger">{toolError}</Alert> : null;
  const showItem = !blocked && !hideItem;
  // « Surbrillance du poste »: a poste counted in pieces, its answer's marks read in the scope.
  const highlightAnswer = showItem && marksAnswer && (isTakeoffCountUnit(line?.expectedUnit) || isTakeoffCountUnit(marksMeasure?.unit))
    ? marksAnswer : null;
  // « Trouver dans les pièces » (the highlight's bar) opens « Mesurer ce poste » with its mark proposals ticked.
  const openPipe = useRef<(() => void) | null>(null);
  const [measureAsk, setMeasureAsk] = useState<number | null>(null);
  const highlightLocate = useMemo(() => answer && line ? { projectId, locatable: locatableObservations(answer, line.expectedUnit).length > 0 }
    : undefined, [answer, line, projectId]);
  const handUnread = choice.kind === "none" ? "any" : choice.kind === "dossier" || choice.kind === "source" ? "plan" : null;
  const handReason = showItem && line && !handOn ? handMeasuresUnavailableReason({ ...handPlace(), unit: handUnit, unread: handUnread }) : null;
  const handUnavailable: HandMeasuresUnavailable | null = handReason ? { measure: handMeasureOf(handUnit), reason: handReason,
    pick: (!pickOn ? handMeasuresUnavailableReason({ ...handPlace(), unit: "m", unread: handUnread }) : null) ?? undefined } : null;
  const countUnitItem = Boolean(line && (isTakeoffCountUnit(line.expectedUnit) || isTakeoffCountUnit(marksMeasure?.unit)));
  const countMarksUnavailableReason = !showItem || !line ? null
    : address.marksRevision !== undefined
      ? "Ce métré a été envoyé en devis : les repères de cet envoi sont en lecture seule."
      : earlierAnswer !== null
        ? "Une lecture plus récente remplace celle-ci : les repères sont en lecture seule."
        : sentJob && !revisionEditable
          ? "Ce plan a été envoyé en devis : les repères sont verrouillés."
          : !marksAnswer
            ? (countUnitItem
              ? "Aucune analyse avec repères n'est disponible pour ce poste sur ce plan."
              : "Les repères comptés s'appliquent aux postes mesurés en pièces ou unités.")
            : null;
  const symbolUnavailableReason = !showItem || !line ? null
    : resolution.state === "loading" || !view
      ? "Chargement du plan en cours…"
      : view?.document.kind === "unavailable"
        ? "Le plan source n'est pas disponible pour la recherche de symboles."
        : view?.document.kind !== "attested"
          ? "La recherche de symboles identiques nécessite une lecture attestée du plan."
          : "La recherche de symboles identiques n'est pas disponible sur cette page.";
  const posteHighlightReason = !showItem || !line || highlightAnswer ? null
    : countUnitItem
      ? "Aucun repère de comptage n'est associé à ce poste sur ce plan."
      : "La surbrillance du poste s'applique aux postes comptés en pièces ou unités.";
  const reviewItemShown = showItem && analysis && choice.kind === "reading" && choice.jobId === analysis.jobId
    && (choice.current || historical) ? line?.itemId : null;
  useEffect(() => {
    if (reviewItemShown) onReviewItemShown?.(reviewItemShown);
  }, [onReviewItemShown, reviewItemShown]);

  /**
   * « Périmètre »: the list over the whole affaire, scoped to the plan shown, or the analysis of the reading shown there
   * (the analysis perimeter's own). The address stays the same (item, plan, reading, page shown): only the list changes.
   * Marked only where the screen is: a list scoped to a plan other than the one shown is none of the three. « Ce plan »
   * needs the item read on the plan shown (a plan-scoped list holds the items with a reading there), « Cette analyse » a
   * reading shown there. Every job that answered an item read the affaire's sealed list (the answers' writer refuses an
   * item outside it), so its analysis lists the postes of its plan.
   */
  const shownPlan = analysis ? analysis.planKey : shownPlanOf(choice);
  const perimeterJob = analysis ? analysis.jobId : choice.kind === "reading" ? choice.jobId : null;
  const readOnShownPlan = Boolean(shownPlan && line?.readings.some(({ planKey }) => planKey === shownPlan));
  const currentPerimeter: ItemDetailPerimeterKey | null = analysis ? "analyse" : tableScope.kind === "affaire" ? "affaire"
    : tableScope.planKey === shownPlan ? "plan" : null;
  const openPerimeter = (next: ItemDetailPerimeterKey) => {
    if (next === currentPerimeter) return;
    const here: ItemDetailAddress = { ...address, ...itemDetailChoiceAddress(choice), page: opening.page };
    if (next === "affaire") pushAddress(here, { kind: "affaire" });
    else if (next === "plan" && shownPlan && readOnShownPlan) pushAddress(here, { kind: "plan", planKey: shownPlan });
    else if (next === "analyse" && shownPlan && perimeterJob) pushAddress(here, { kind: "analysis", planKey: shownPlan, jobId: perimeterJob });
  };
  const perimeterChoice: ItemDetailPerimeterChoice | null = openAddress && showItem && line ? {
    current: currentPerimeter,
    elsewhere: tableScope.kind === "plan" ? `Plan « ${planNames[tableScope.planKey] ?? "choisi"} »` : undefined,
    refused: {
      ...(shownPlan ? readOnShownPlan ? {} : { plan: "Aucune lecture du poste sur ce plan" } : { plan: "Aucun plan affiché" }),
      ...(perimeterJob ? {} : { analyse: shownPlan ? "Aucune analyse lue sur ce plan" : "Aucun plan affiché" }),
    },
    onChoose: openPerimeter,
  } : null;

  // The screen's panels, each one made once and laid out by the width: from 64rem every one is a window against the end
  // rail, the list and the post one block, the others one zone of tabs (ItemDetailEndColumn); under it, the list and the
  // tools' panels in the start column, the post in the end one.
  // Keyed, and kept by the frame (`keepPanels`): each one keeps its state across 64rem, whichever column it moves to.
  // « Nouveau poste »: the detail's one « Ajouter un poste » dialog, for a member who reviews, on a poste shown.
  const addPoste = canReview && !hideItem ? openComposer : null;
  const posteOnPlan: ManualPostePlan | null = newPosteJob && shownPlan && posteDialog ? {
    jobId: newPosteJob,
    name: view?.plan.name ?? toolPlanName ?? undefined,
    onPlan: new Set(visibleLines.filter((row) => row.readings.some((r) => r.answer?.jobId === newPosteJob)).map((row) => row.itemId)),
    onCreated: ({ itemId: created, answerId }) => {
      // The review freezes its list revision. Return to this plan with a fresh, unfiltered queue, even when reusing
      // an orphan already cached in the affaire. A native address change keeps the PDF frame and zoom.
      navigation.current += 1;
      setAim(null);
      setListOf((previous) => ({ ...previous, queue: new ItemDetailQueue() }));
      setOutside(null);
      setFresh({});
      setAnchor(null);
      setLoad({ state: "loading" });
      setPanel("postes", true);
      preselection.clear();
      armPointing({ itemId: created, answerId, page: opening.page });
      replaceAddress({ itemId: created, planKey: shownPlan, jobId: newPosteJob, page: opening.page,
        source: null, answerId, observationId: null, versionId: address.versionId },
        withItemTableParams(tableQuery, { ...itemDetailPerimeterParams({ kind: "plan", planKey: shownPlan }),
          ...itemTableAddressParams({ filter: {} }, ITEM_TABLE_PARAM_PREFIX) }));
    },
  } : null;
  // Under 64rem no end rail: the poste's own actions stand in the heading of the list they add to and send, and in the
  // top row while the list is not shown (ItemDetailNarrowFacts). From 64rem the rail holds them, whatever the state.
  const narrowActions = (addPoste || (narrow && analysis && reviewAction)) ? <>
    {addPoste ? <IconButton size="icon-xs" className="pointer-coarse:size-11" label="Nouveau poste" icon={<Plus aria-hidden="true" />} onClick={addPoste} /> : null}
    {narrow && analysis ? reviewAction?.("icon") : null}
  </> : null;
  const readingLabel = analysis ? [choice.kind === "reading" && choice.current ? choice.reading.location : null,
    formatItemDetailDate(analysis.at)].filter(Boolean).join(" - ") : null;
  const postesPanel = blocked ? null : (
    <ItemDetailPostesPanel key="postes" id={WINDOW_IDS.postes} icon={ICONS.postes} rows={rows} itemId={itemId} list={list} onListKey={onListKey} onOpen={openItem}
      control={panels.control("postes")}
      scopes={perimeterChoice ? <PosteScopes perimeter={perimeterChoice} counts={context?.counts && {
        affaire: context.counts.affaire, plan: shownPlan ? context.counts.plans[shownPlan] : undefined,
      }} /> : null}
      composer={posteOnPlan ? <AddManualPosteDialog key={formKey} projectId={projectId} open
        plan={posteOnPlan} onOpenChange={(open) => { if (!open) setComposer(null); }} onAdded={onPosteAdded} /> : null}
      actions={perimeterChoice || narrowActions ? <>{perimeterChoice ? <ItemDetailPerimeterMenu perimeter={perimeterChoice} /> : null}{narrowActions}</> : null}
      count={toDecide > 0 ? `${toDecide} à décider` : !context?.counts && listTotal !== null ? String(listTotal) : null}
      loading={load.state === "loading"} showList={visibleLines.length > 0 || !analysis}
      note={analysis && analysis.initial.withdrawnCount > 0 ? analysis.initial.withdrawnCount === 1 ? "1 poste retiré de la liste"
        : `${analysis.initial.withdrawnCount} postes retirés de la liste` : null}
      preselection={<PostePreselection lines={visibleLines} itemId={itemId} decision={preselection.decision} onChoose={choosePoste}
        planName={(shownPlan && planNames[shownPlan]) || (choice.kind === "reading" || choice.kind === "dossier" ? choice.planName : null)}
        onClear={preselection.clear} onReveal={() => panels.set("postes", true)} />}
      notFound={analysis ? { count: analysis.initial.notFoundCount, open: showNonFound, rows: nonFound.map((entry) => ({ itemId: entry.itemId,
        label: entry.label, state: "", sign: null, quantity: null })), firstItemId: analysis.initial.firstNotFoundItemId,
      onToggle: (open) => {
        setShowNonFound(open);
        if (!open && showNonFound && notFound && analysis.initial.firstFoundItemId) {
          openItem(analysis.initial.firstFoundItemId);
        }
      } } : null}
      steps={analysis ? { ...steps, hidden: hideItem } : null} />
  );
  const findingsWindow = useReviewFindingsWindowValue(WINDOW_IDS.findings, panels.control("findings"));
  // An ouvrage repéré of the plan shown turns its page in place.
  const findingsPanel = blocked || !reviewFindings ? null : (
    <ReviewFindingsWindowContext.Provider key="findings" value={findingsWindow}>
      <PlanPageTurnerContext.Provider value={turnPlanPage}>{reviewFindings}</PlanPageTurnerContext.Provider>
    </ReviewFindingsWindowContext.Provider>
  );
  const marksPanel = blocked ? null
    : <CountMarksPanel key={`reperes:${itemId}`} sent={!!sentJob} confirmationHref={confirmationHref} sheet className={styles.marksPanel}
      measured={marksMeasure} objectsOf={objectsOffered ? itemId : null} />;
  const layersSheet = useMemo<PlanLayersSheetTarget | null>(() => (
    !blocked && !hideItem && view && view.document.kind !== "unavailable" && view.plan.contentSha256
      ? { planLogicalId: view.plan.key, planContentSha256: view.plan.contentSha256,
        planFileId: view.plan.planFileId ?? null, page: opening.page }
      : null
  ), [blocked, hideItem, opening.page, view]);
  const handPanel = blocked ? null : <HandMeasuresPanel key="mesures" />;
  // « Calques du plan »: a button on the plan, its card open while the layers' scope reads the sheet's other postes.
  const [layersOpen, setLayersOpen] = useState(false);
  // What frames the review, read whatever the item shown (a not-found one, a refused one), as on its page.
  const cadrePanel = analysis ? (
    <WorkspacePanel key="cadre" id={WINDOW_IDS.cadre} icon={ICONS.cadre} title="Cadre de cette analyse" control={panels.control("cadre")} bodyClassName={workspaceContent.body}>
      <p className="text-sm text-muted-foreground">{["Lecture par poste", analysis.method, analysis.listSource,
        analysis.listRevision === null ? null : `Liste des postes - révision ${analysis.listRevision}`].filter(Boolean).join(" - ")}</p>
    </WorkspacePanel>
  ) : null;
  const postePanel = showItem && line ? (
    <ItemDetailPosteWindow key="poste" id={WINDOW_IDS.poste} icon={ICONS.poste} control={panels.control("poste")} className={styles.posteWindow}
      bodyClassName={styles.ownBody}>
      <div key={itemId} id={COUNT_CONFIRMATION_TARGET} data-testid="poste-detail-evidence-panel" className="flex min-h-0 flex-1 flex-col">
        <ItemDetailEvidencePane ref={evidence} projectId={projectId} line={line} choice={choice} plan={view}
          neverReadMessage={neverReadMessage}
          writtenReview={!olderReading && address.marksRevision === undefined && choice.kind === "reading" && choice.current
            ? <WrittenQuantityReview line={line} marksPlan={countScope === "current" ? choice.planKey : undefined}
              onShow={source => go({ planKey: source.planKey, jobId: source.jobId, page: source.page, answerId: source.answerId,
                observationId: source.observationId, source: null },
                tableScope.kind === "plan" && tableScope.planKey !== source.planKey ? tableQueryForPlan(tableQuery, source.planKey) : undefined)}
              onManual={!confirming && entryOffered ? () => gesture("enter_quantity", null) : undefined}
              onChoose={!confirming && entryOffered && onGesture ? measure => {
                if (offer("enter_quantity").offered) onGesture({ gesture: "enter_quantity", line, initial: measure.quantity, key, measure });
              } : undefined} /> : null}
          handAnalysis={<ItemDetailHandAnalysis projectId={projectId} plan={handAnalysisPlan} onOpened={openedByHand} />}
          entryScopeActions={canReview && <EntryScopeActions key={viewer + line.itemId} projectId={projectId} viewerKey={viewer}
            line={line} filtered={new URLSearchParams(tableQuery).has("postePlan")} version={version} onRefused={historyRefused} onApplied={onScopeApplied}
            onRefresh={uncertain => measureChanged(line.itemId, uncertain)} />}
          removal={canReview && line.origin === "manual" ? <RemoveManualPoste key={viewer + line.itemId} projectId={projectId}
            itemId={line.itemId} label={line.label} onRemoved={posteRemoved} /> : null}
          showPosteDecision={showPosteDecision} primaryAccept={!reviewAction} countScope={countScope} retainedScope={retainedScope}
          vectorLength={vectorLength}
          colorNetwork={readingLength.colorPanel}
          verticalLinks={verticalOffered && tableScope.kind === "affaire" && !line.verticalPart?.active ? () => setVerticalFor(itemId) : null}
          verticalPart={verticalPart}
          measure={canReview && view?.plan.planFileId && view.document.kind !== "unavailable" && !olderReading ? (
            <MeasureItemOnPlan key={`${itemId}:${view.plan.key}:${view.plan.planFileId}`} projectId={projectId} line={line} ask={measureAsk}
              plan={view.plan} page={opening.page} listRevisionId={listRevisionId}
              onOpenComparison={(jobId, page) => go({ planKey: view.plan.key, jobId, page, answerId: null, observationId: null, source: null })}
              receipt={address.receipt} onFollow={(receipt) => go({ receipt })}
              onOpenCurrent={() => setCurrentCopy({ original: originalKey, plan: view.plan.key, revision: (current?.revision ?? 0) + 1 })}
              onRefused={measureRefused}
              // No reading named is the poste's current one, except in an analysis, where it is the analysis's own: the
              // reading a measure just put in its place is named there, else the perimeter shows the one replaced.
              onRefresh={(replacement) => { rereadItem(itemId); go({ planKey: view.plan.key, jobId: analysis ? replacement ?? null : null, answerId: null, observationId: null, source: null }); }} />
          ) : null}
          measureRetention={choice.kind === "reading" && review && answer ? <>
            {decisionDisagrees && <p role="status">{decisionMessage}</p>}
            <MeasureRetention control={retentionControl}
              key={`${viewerKey}:${review.answer_id}:${review.revision}:${canReview}`} projectId={projectId}
              planName={choice.planName} jobId={choice.jobId} review={review} label={line.label}
              canValidate={offer("accept_measured").offered && !line.quantityOptions}
              canReview={canReview} onRefused={historyRefused}
              canRetainVerifiedCount={showPosteDecision && countScope === "current" && !!review.verified_count
                && reading?.verifiedMarks?.quantity === review.verified_count.quantity}
              onRefresh={() => {
                if (!begin({ screen: DETAIL_SCREEN, item: itemId }).ownScreen()) return;
                if (onMeasureChanged) onMeasureChanged(itemId);
                else { rereadItem(itemId); void measure.mutate(); }
              }} />
          </> : reviewId && (decisionPending
            ? <p role="status">{decisionMessage}</p>
            : <><p role="alert">{decisionMessage}</p>
              <Button size="xs" variant="outline" onClick={() => void measure.mutate()}>Relire la mesure</Button></>)}
          historicalEvidence={historical}
          documentState={documentState} names={names} outsideFilter={!found && outside !== null && !outside.carried}
          listOrigin={fresh[itemId]?.listOrigin ?? (outsideHere ?? context)?.listOrigin ?? null}
          wholeAffaire={tableScope.kind === "affaire"}
          historyVersion={version} onRefused={historyRefused} historyScope={`lecteur-${readerIdentity(reader)}`}
          proof={chosen.kind === "reading" && !chosen.current ? resolution.state === "ready" ? "proven"
            : resolution.state === "loading" ? "pending" : "unproven" : null}
          decide={{ offer, onGesture: (requested, quantityChoice) => gesture(requested, null, quantityChoice),
            inlineDisabled: confirming,
            ...(unmeasuredSurvey ? { onImportBimSurvey: () => {
              if (!confirming) onGesture?.({ gesture: "enter_quantity", line, initial: null, key, surveyOnly: true });
            } } : {}) }}
          onObservation={(observation) => {
            go({ page: observation.page, observationId: observation.observationId, answerId: answer?.answerId ?? null });
            aimAt({ itemId, page: observation.page, observationId: observation.observationId,
              document: planDocument(answer?.jobId, view?.plan.planFileId) });
          }}
          onPage={(page) => go({ page, observationId: null })} />
      </div>
    </ItemDetailPosteWindow>
  ) : null;
  const apportPanel = showItem && line && revisionShown ? (
    <WorkspacePanel key="apport" id={WINDOW_IDS.apport} icon={ICONS.apport} title="Apport au devis" control={panels.control("apport")} bodyClassName={workspaceContent.body}>
      {versions && versions.length > 1 ? <label className="flex flex-col gap-1 text-sm">Devis à consulter ou corriger
        <NativeSelect size="sm" value={destination?.version_id ?? ""} onChange={(e) => go({ versionId: e.target.value || null })}>
          <option value="">Choisir un devis</option>{versions.map((v) => <option key={v.version_id} value={v.version_id}>V{v.version_number} - {v.status === "draft" ? "brouillon" : "lecture seule"}</option>)}
        </NativeSelect></label> : null}
      {revisionRead.error ? <p role="alert" className="text-sm">Impossible de lire les apports du devis.{" "}
        <Button size="xs" variant="outline" onClick={() => void refreshRevision()}>Réessayer</Button></p> : null}
      {versions?.length === 0 ? <p className="text-sm">La lecture a déjà été envoyée. Son historique ne permet pas d&apos;isoler un apport à corriger.</p> : null}
      {destination && revisionItem ? <RevisionPanel key={`${viewer}/${sentJob}/${destination.version_id}/${itemId}`}
        version={destination} measuredAnswer={reading?.answer?.outcome === "measured"} item={revisionItem} viewer={viewer} editable={revisionEditable} planId={reading!.planKey}
        onRefused={onRefused} onItem={(id) => go({ itemId: id, page: null, answerId: null, observationId: null })}
        refresh={async () => { rereadItem(itemId); return (await refreshRevision())?.[sentJob]?.find((v) => v.version_id === destination.version_id); }} /> : null}
    </WorkspacePanel>
  ) : null;
  const laid = (parts: ReactNode[]) => (parts.some(Boolean) ? parts : null);
  function renderWorkspace({ search: planSearch, pageCount, planAreasVerified, planAreasWrongCopy }: ItemPlanWorkspace) {
    const planAreas = planAreasVerified ? handPlan?.planAreas : undefined;
    const scopedHandTarget = !hasPlanAreas || planAreasVerified ? handTarget : null;
    // A count on a framed plan still needs its page scale, without opening new measuring tools.
    const scaleTarget = scopedHandTarget ?? (planAreasVerified ? shapeTarget : null);
    const pipeAvailable = process.env.NEXT_PUBLIC_MERGEONE_PIPE_PROPOSALS === "1" && showItem && !hasPlanAreas && scopedHandTarget;
    const onPipe = pipeAvailable ? () => openPipe.current?.() : undefined;
    const actionsMenu = <ItemDetailActionsMenu shown={showItem} roomHref={roomHref} surfaceHref={surfaceHref} onPipe={onPipe}
      objects={objectsOffered && view?.plan.planFileId ? { projectId, planFileId: view.plan.planFileId, page: opening.page } : null} />;
    // The windows' rail buttons, and from 64rem the zone of tabs under the list and the poste (ItemDetailEndColumn).
    const windows = itemDetailWindows(panels, { toDecide, posteWarning: posteTag?.variant === "warning" ? posteTag.label : null,
      findings: reviewFindingsCount ?? 0, has: { postes: Boolean(postesPanel), poste: Boolean(postePanel),
        findings: Boolean(findingsPanel), cadre: Boolean(cadrePanel), apport: Boolean(apportPanel) } });
    return (
      <div ref={screen} className="relative flex min-h-0 flex-1 flex-col" data-testid="poste-detail" data-layout="workbench" data-typography-workshop=""
        onKeyDown={onPosteKey}>
        {/* The screen's heading, read and not shown: the trail names the page, the plan keeps the whole height. In a review,
            the reading under review (its plan's location, its date) is read with it; under 64rem the top row shows it (« Plan
            seul » reads it from the top row's end). */}
        <h1 className="sr-only">Détail du poste</h1>
        {line && !hideItem ? <SurveyOrigin posteId={line.itemId} poste={line.label} zone={choice.kind === "reading" ? choice.reading.location : null} /> : null}
        {readingLabel && !narrow ? <p className="sr-only">{readingLabel}</p> : null}
        <p role="status" aria-live="polite" className="sr-only">
          {notice || (line && !hideItem ? `${line.label} : ${describeItemLineState(line)}` : "")}
        </p>
        <NewPosteOnPlanProvider value={newPoste}>
        <CountMarksScope key={address.marksRevision === undefined ? address.versionId ?? "plan" : `${address.versionId}:envoye:${address.marksRevision}`}
          armAddFor={isTakeoffCountUnit(handUnit) ? armFor : null} onArmed={clearArm}
          reader={revisionMarks} revisionVersion={revisionVersion} sentRevision={address.marksRevision} projectId={projectId} defaultPanelOpen={false}
          answer={blocked || (address.marksRevision !== undefined && address.answerId !== marksAnswer?.answerId) ? null : marksAnswer} page={opening.page}
          itemLabels={itemLabels} onSaved={marksSaved} symbolSearchItemId={loadSymbolSearch && !blocked ? itemId : undefined}
          readOnly={address.marksRevision !== undefined || earlierAnswer !== null || (!!sentJob && !revisionEditable)}
          onRefused={onRefused} showPage={(next) => go({ page: next, observationId: null })}>
          <CountSymbolSearchScope projectId={projectId} itemId={itemId} source={blocked ? null : symbolSource} planName={view?.plan.name}
            readings={loadSymbolSearch && line && !blocked ? line.readings : []}
            onSaved={(answerIds) => marksSaved(answerIds.map((answerId) => ({ answerId, itemId })))}
            onScopeRead={updateSymbolCountRead}
            onPage={(plan, page) => go({ planKey: plan.planKey, jobId: plan.jobId, page, answerId: plan.answerId, observationId: null, source: null },
              tableScope.kind === "plan" && tableScope.planKey !== plan.planKey ? tableQueryForPlan(tableQuery, plan.planKey) : undefined)}>
            <SharedBandsScope projectId={projectId} canEdit={canReview}
              sheet={layersSheet ? { planContentSha256: layersSheet.planContentSha256, page: layersSheet.page } : null}
              suggestedName={`${view?.plan.name ?? "Cette feuille"}${(pageCount ?? 1) > 1 ? ` - p. ${opening.page}` : ""}`}>
            <HandMeasuresScope showDocumentScale projectId={projectId} target={scaleTarget} page={opening.page} retain={handRetain} onRefused={onRefused}
              armTrace={Boolean(scopedHandTarget && handOn && armFor && armFor === answer?.answerId)} onTraceArmed={clearArm}
              planAreas={planAreas} carry={preselection.carry} onCarried={preselection.carried} showPage={(next) => go({ page: next, observationId: null })}>
              <PlanShapesScope projectId={projectId} target={shapeTarget} unverified={hasPlanAreas && !planAreasVerified} page={opening.page} unavailable={handUnavailable} onRefused={onRefused}>
              <AnnotationScope projectId={projectId} page={opening.page} canReview={canReview}
                plan={hasPlanAreas && !planAreasVerified ? null : shapeTarget?.plan ?? null}>
              <PlanLayersScope projectId={projectId} sheet={layersSheet} activeItemId={itemId} panelOpen={layersOpen}
                alsoWanted={alreadyTakenOn} refreshVersion={layersRefresh + version} onRefused={onRefused}>
              <WithItemPlan>{(plan) => <>
                <ItemDetailPlanAim implicitYields={Boolean(highlightAnswer) && highlightChoice.on} aim={aim} itemId={answer ? itemId : null} plan={plan} observations={answer?.observations ?? NO_OBSERVATIONS}
                jobId={answer?.jobId ?? null} planFileId={view?.plan.planFileId ?? null} viewer={String(readerIdentity(reader))} />
              <ItemDetailKeys plan={plan} on={!narrow && !blocked} root={screen} onAction={onKeyAction} />
              </>}</WithItemPlan>
            <CountSymbolReviewReader className="flex min-h-0 flex-1 flex-col">
            <ItemDetailWindowTabsScope on={!narrow} tools={showItem} windows={windows.tabs}>
              {/* The workspace stays from one item to the next, so the list keeps its scroll, the rails their focus and the
                  panels their folding; what shows one item (its marks, notes, evidence and tools) is keyed by it and starts afresh.
                  The plan's frame is not keyed by the item, so its page and view stay from one item to the next on the same
                  sheet. The marks' scope around it is keyed by the estimate shown: another estimate mounts the frame again,
                  and its hook (held by the plan host) follows the elements it is given, drawing the page on the new
                  canvas from the fitted view. */}
              <Workspace canvasLabel="Plan du poste" className="min-h-0 flex-1" sizesKey="detail-poste" endZones
                canvas={<div ref={freeArea} className="absolute inset-0">
                  <WithItemPlan>{(plan) => <ItemDetailPlanFrame plan={plan} className={cn("h-full", hideItem && "hidden")} layer={(frame) => (
                    <>
                      <PlanLayersOverlay frame={frame} />
                      {planSearch.mark(frame)}
                      {planAreas && <PlanAreasLayer frame={frame} areas={planAreas} />}
                      {/* Under the marks, so their signs stay crisp in its windows; kept from one poste to the next (its live region). */}
                      {highlightAnswer ? <PosteHighlightLayer frame={frame} selection={highlightSelection} summaries={highlightSummaries} posteKey={itemId}
                        answerId={highlightAnswer.answerId} counted={marksMeasure && isTakeoffCountUnit(marksMeasure.unit) ? marksMeasure.quantity : null}
                        symbolsEngaged={plan.symbolTool.engaged} movedAt={plan.movedAt} aimAt={aim?.observationId ? aim.at : null}
                        onPage={(next) => go({ page: next, observationId: null })} locate={highlightLocate}
                        observations={answer?.answerId === highlightAnswer.answerId ? answer.observations : NO_OBSERVATIONS}
                        planText={itemDetailPlanText(plan)}
                        findInRooms={canReview && view?.plan.planFileId && view.document.kind !== "unavailable" && !olderReading
                          ? () => setMeasureAsk(performance.now()) : undefined} /> : null}
                      {/* Above the highlight's veil, under the poste's own elements. */}
                      {layersSheet ? <AlreadyTakenLayer frame={frame} itemId={itemId} onOpenItem={openItemOnSheet} /> : null}
                      <Fragment key={itemId}>
                        <CountMarksLayer frame={frame} />{address.marksRevision === undefined && <CountSymbolSearchLayer frame={frame} />}
                        {pipeAvailable && <PipeProposalLayer openRef={openPipe} projectId={projectId} planKey={view?.plan.key}
                          reserveKey={`mergeone:pipe-reserves:${JSON.stringify([viewer, projectId, itemId, scopedHandTarget.plan, frame.page])}`}
                          key={JSON.stringify([viewerKey, projectId, itemId, scopedHandTarget.plan, frame.page])} frame={frame} />}
                        <HandMeasuresLayer frame={frame} /><PlanShapesLayer frame={frame} />
                        {/* Over the tracés: the part of a run a band leaves out is drawn dashed on it. */}
                        <SharedBandsLayer frame={frame} />
                        {readingLength.layer(frame)}
                        <IdenticalSymbolsLayer frame={frame} projectId={projectId} />
                      </Fragment>
                      <PlanAnnotationLayer frame={frame} plan={plan} />
                    </>
                  )} />}</WithItemPlan>
                  {card ? <div key={`${itemId}:card`} className={styles.stateCard}>{card}</div> : null}
                  {showItem && layersSheet ? <ItemDetailPlanLayers open={layersOpen} onOpenChange={setLayersOpen} insets={insets}
                    onOpenItem={openItemOnSheet} /> : null}
                  {/* The notes about the item and its plan, at the top of what the panels leave free: inside the plan's
                      region, so a message and its « Réessayer » are read with the plan they are about. */}
                  <div key={`${itemId}:notes`} className={styles.notes} style={{ top: insets.top, left: insets.left, right: insets.right }}>
                    {decisionNotice ? <WorkspaceNote tone={decisionNotice.tone === "danger" ? "danger" : "neutral"}>
                      <span data-testid="poste-detail-decision" className={decisionNotice.tone === "success" ? "text-success" : undefined}>{decisionNotice.text}</span>
                    </WorkspaceNote> : null}
                    {notice ? <WorkspaceNote><span data-testid="poste-detail-notice">{notice}</span></WorkspaceNote> : null}
                    {showItem ? <SharedBandsBar vectorSentence={vectorBand?.said ?? readingBand} /> : null}
                    {planAreasWrongCopy ? <WorkspaceNote tone="warning">La version du PDF ne correspond plus au périmètre validé. Rouvrez le cadrage pour vérifier le contour.</WorkspaceNote> : null}
                    {openingNotice ? <WorkspaceNote><span data-testid="poste-detail-ouverture">{openingNotice}</span></WorkspaceNote> : null}
                    {showItem && resolution.state === "loading" && line ? <WorkspaceNote>
                      <Spinner aria-label="Chargement" />Chargement du plan…
                    </WorkspaceNote> : null}
                    <WithItemPlan>{(plan) => showItem && plan.message !== null ? <WorkspaceNote tone={resolution.state === "error" ? "warning" : "neutral"}>
                      {/* The button goes with the error: the keyboard waits on the plan, read when it is. */}
                      <div className="flex flex-col gap-1"><ItemDetailPlanMessage plan={plan}
                        onRetry={() => plan.frame.current?.closest<HTMLElement>("[role=region]")?.focus({ preventScroll: true })} /></div>
                    </WorkspaceNote> : null}</WithItemPlan>
                    {showItem && opening.requestedMissing && view ? <WorkspaceNote tone="warning">
                      La page demandée n&apos;existe pas sur ce plan : la première page est affichée.
                    </WorkspaceNote> : null}
                    {showItem && earlierReading ? <WorkspaceNote>
                      <div className="flex flex-wrap items-center gap-2" data-testid="reperes-lecture-ancienne">
                        {earlierAnswer && address.receipt?.jobId === earlierJob ? "Propositions de la comparaison sur sa propre copie du plan, en lecture seule. Vos corrections restent sur la lecture actuelle."
                          : earlierAnswer ? "Repères de cette lecture plus ancienne, sur sa propre copie du plan, en lecture seule."
                            : "Les repères comptés sont ceux de la lecture actuelle de ce poste, sur sa propre copie du plan."}
                        <Button size="xs" variant="outline" onClick={() => go({ planKey: earlierReading.planKey,
                          jobId: earlierReading.reading.answer!.jobId, page: null, answerId: null, observationId: null })}>
                          Ouvrir la lecture actuelle
                        </Button>
                      </div>
                    </WorkspaceNote> : null}
                  </div>
                </div>}
                top={trail || showItem || narrow ? <>
                  {shownTrail ? <ItemDetailTrail items={shownTrail} /> : null}
                  {narrow ? <ItemDetailNarrowFacts reading={readingLabel} progress={progress} place={blocked || hideItem ? null : position}
                    actions={postesPanel ? null : narrowActions} /> : null}
                  {showItem ? <WithItemPlan>{(plan) => <ItemDetailPlanTabs line={line} choice={choice} planNames={planNames} shownName={view?.plan.name ?? null} plan={plan}
                    review={analysis ? { planKey: analysis.planKey, planName: analysis.planName,
                      ...planMenu,
                      onOpenPlan: otherPlans && openAddress ? openPlan : undefined } : null} onPlan={onPlan} />}</WithItemPlan> : null}
                </> : null}
                topEnd={<ItemDetailPlanOnlyTrail items={shownTrail ?? null} reading={readingLabel ?? null} progress={progress} />}
                topTools={scaleTarget ? <div className={styles.documentTools}><HandScaleControl />{planSearch.field}</div> : planSearch.field}
                start={narrow ? <>{postesPanel}{findingsPanel}{marksPanel}{handPanel}{cadrePanel}</> : null}
                end={narrow ? laid([postePanel, apportPanel]) : itemDetailEndZones({ postes: postesPanel, poste: postePanel,
                  shown: Boolean((postesPanel && panels.open.postes) || (postePanel && panels.open.poste)),
                  tabs: [findingsPanel, handPanel, marksPanel, cadrePanel, apportPanel] })}
                startRail={<WithItemPlan>{(plan) => <ItemDetailPlanRail plan={plan} shown={showItem}
                  posteHighlight={Boolean(highlightAnswer)} alreadyTaken={Boolean(layersSheet)} handUnavailable={handUnavailable}
                  countMarksUnavailableReason={countMarksUnavailableReason} symbolUnavailableReason={plan.symbolTool.available ? null : symbolUnavailableReason}
                  posteHighlightReason={posteHighlightReason} onDisabledTool={setNotice} />}</WithItemPlan>}
                endRail={windows.main.length || windows.context.length || showItem || addPoste || (analysis && reviewAction)
                  ? <ItemDetailWindowsRail main={windows.main} tools={showItem} context={windows.context}
                    actions={{ onNewPoste: addPoste, menu: actionsMenu, send: analysis ? reviewAction?.("rail") : null,
                      steps: blocked || queueIndex === null ? null : { ...steps, index: queueIndex, total: navigationTotal } }} /> : null}
                onNarrowChange={setNarrow} keepPanels
                aboveSheets={showItem ? <WithItemPlan key={itemId}>{(plan) => <ItemDetailPlanBars plan={plan} />}</WithItemPlan> : null}
                bottom={showItem ? <WithItemPlan key={itemId}>{(plan) => <ItemDetailPlanToolbar plan={plan}
                  posteHighlight={Boolean(highlightAnswer)} alreadyTaken={Boolean(layersSheet)} handUnavailable={handUnavailable}
                  countMarksUnavailableReason={countMarksUnavailableReason} symbolUnavailableReason={plan.symbolTool.available ? null : symbolUnavailableReason}
                  posteHighlightReason={posteHighlightReason} onDisabledTool={setNotice} actions={actionsMenu} />}</WithItemPlan> : null} />
            </ItemDetailWindowTabsScope>
            </CountSymbolReviewReader>
              </PlanLayersScope></AnnotationScope>
              {showItem ? <PlanPickWindows trace={!hasPlanAreas} projectId={projectId} planName={view?.plan.name ?? null} planKey={handPlan?.key ?? null}
                canReview={canReview} createJob={canReview && !olderReading && !sentJob && address.marksRevision === undefined
                  ? view?.reading?.jobId ?? null : null} onNotice={setNotice} /> : null}
              </PlanShapesScope></HandMeasuresScope>
            </SharedBandsScope>
          </CountSymbolSearchScope>
        </CountMarksScope>
        </NewPosteOnPlanProvider>
        {verticalFor === itemId && verticalOffered && line && verticalMeasure && line.expectedUnit ? (
          <PosteVerticalLinksDialog projectId={projectId} itemId={itemId} label={line.label} measure={verticalMeasure} unit={line.expectedUnit}
            onClose={() => setVerticalFor(null)} onWritten={verticalWritten} />
        ) : null}
        {canReview && !hideItem && !newPosteJob ? (
          <AddManualPosteDialog projectId={projectId} open={posteDialog} onOpenChange={(open) => setComposer(open ? "list" : null)}
            onAdded={(added) => {
              if (onPosteAdded) {
                onPosteAdded(added);
              } else {
                setNotice(added.openFailed
                  ? `Poste « ${added.label} » ajouté au métré ; impossible de l'ouvrir automatiquement.`
                  : `Poste « ${added.label} » ajouté au métré.`);
              }
            }}
            onOpenPoste={(newItemId) => {
              if (openAddress && (analysis || tableScope.kind === "plan")) {
                pushAddress({
                  itemId: newItemId,
                  planKey: view?.plan.key ?? null,
                  jobId: null,
                  page: view?.plan.key ? opening.page : null,
                  source: null,
                  answerId: null,
                  observationId: null,
                  versionId: address.versionId,
                }, { kind: "affaire" });
              } else {
                openItem(newItemId);
              }
            }}
          />
        ) : null}
      </div>
    );
  }
  return <ItemDetailPlanHost options={planOptions} shown={showItem}
    poste={line && !hideItem ? { itemId: line.itemId, designation: line.label } : undefined} trail={statusTrail} onBack={backs ? back : undefined}>
    {renderWorkspace}
  </ItemDetailPlanHost>;
}
