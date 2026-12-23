"use client";

import { loadAnalysisReviewPageAction, openAnalysisPerimeterAction } from "@/app/dashboard/affaires/_actions/takeoff-analysis-review";
import { AnalysisReviewFindings } from "./AnalysisReviewFindings";
import { useAssistantScreen } from "@/components/assistant/dock-context";
import { AnalysisReviewSendButton } from "./AnalysisReviewSendButton";
import type { AnalysisReview } from "@/lib/takeoff/analysis-review";
import { itemDpgfProposal, sameItemDpgfProposal, type ItemDpgfProposal } from "@/lib/takeoff/item-dpgf-proposal";
import { itemDetailPerimeterParams, readItemDetailPerimeter } from "@/lib/takeoff/item-detail-address";
import { TAKEOFF_ITEM_DETAIL_PARAMS } from "@/lib/takeoff/review-href";
import { rememberReviewedPlan } from "../last-reviewed-plan";
import { PLAN_REVIEW_RESUME_ITEM, rememberPlanReviewProgress } from "@/lib/takeoff/plan-review-navigation";
import { withItemTableParams } from "@/lib/takeoff/item-table-query";
import { ItemQuantityChoiceButtons } from "@/components/takeoff/item-table/ItemQuantityChoice";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";

import { TakeoffItemDetail, type ItemDetailGestureRequest, type ItemDetailOpenAddress, type ItemDetailShown } from "@/components/takeoff/item-detail/TakeoffItemDetail";
import { forgetItemDetailOpener, readItemDetailOpener, rememberItemDetailOpener } from "@/components/takeoff/item-detail/ItemDetailOpenerFocus";
import { isRightRefusal, useCompletions } from "@/components/takeoff/item-detail/useCompletions";
import { AcceptMeasuredDialog, SetAsideDialog } from "@/components/takeoff/item-table/ItemTableGestureDialogs";
import { isTakeoffReadRefusal } from "@/components/takeoff/useTakeoffRequestActivity";
import type { BreadcrumbItem } from "@/components/layout/breadcrumbs";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { isTakeoffApiError, TakeoffApiError } from "@/lib/takeoff/client-http";
import { ITEM_TABLE_PARAM_PREFIX, itemDetailCountProofKey, itemTableReturnHref, readItemDetailAddress } from "@/lib/takeoff/item-detail-address";
import { ItemDetailPlanError, createItemDetailReader, itemTableDetailSource, type ItemDetailQueueRequest } from "@/lib/takeoff/item-detail-client";
import { reviewFoundCount, type ItemDetailLine } from "@/lib/takeoff/item-detail";
import { ITEM_SET_ASIDE_REASONS, type ItemSetAsideReason } from "@/lib/takeoff/item-table";
import { itemReviewStaleLines, sendItemReviewCommand } from "@/lib/takeoff/item-table-client";
import { ITEM_REVIEW_COMMAND_VERSION, type ItemReviewCommand, type ItemReviewResult } from "@/lib/takeoff/item-table-contracts";
import { ITEM_INELIGIBILITY_LABELS } from "@/lib/takeoff/item-table-labels";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { parseEnteredQuantity } from "@/lib/takeoff/quantity-entry";
import { EntryDialog } from "@/components/takeoff/item-table/EntryDialog";
import { TAKEOFF_ITEM_UNIT_MAX_LENGTH } from "@/lib/takeoff/types";
import type { BimSurveyEntry } from "./BimSurveyImport";

const BimSurveyImport = dynamic(
  () => import("./BimSurveyImport").then(module => module.BimSurveyImport),
  { loading: () => <p role="status">Chargement…</p> },
);

/**
 * The detail of an item opened from the table of items, on the affaire's takeoff page: its address is the page's, its
 * lines are the table's (the table's routes, in the table's scope and filter), its rights the table's (any reader of the
 * affaire sees it, only an operator of the affaire's takeoff decides; the server decides each gesture again). A refused
 * read withdraws it, as the table withdraws itself. A decision goes through the table's own confirmations and its one
 * command (POST …/takeoff/items/review), on this one item in the table's scope: never a second writer.
 *
 * A confirmation belongs to what opened it: the item and the reading shown (`key`), the member and the table's scope. It
 * is dropped as soon as any of them changes or the gesture is no longer offered on it, and its command is built, when the
 * member confirms, from the item as the detail shows it then, named in the dialog. A command, once sent, follows the
 * detail's one rule of completions (useCompletions): it closes its own confirmation only, has its own item read again, and
 * says its outcome (or withdraws the screen) only while what started it is still shown. Its confirmation cannot be closed
 * while it is under way: closing would not cancel what is sent.
 */

type Pending = {
  gesture: "accept_measured" | "set_aside" | "enter_quantity";
  intentKey: string;
  key: string;
  viewerKey: string;
  scopeKey: string;
  value: { quantity: number; unit: string } | null;
  initial: string;
  preferWholeEntry?: boolean;
  dpgf?: ItemDpgfProposal;
  /** The reason « Écarter » starts with, when one of its own was asked for. */
  reason: ItemSetAsideReason | null;
  /** The quantity « Saisir une quantité » starts with, given by a browser agent: said in the dialog, never its category. */
  agent?: number;
  /**
   * The member's own hand measures retained: the entry starts with their unit, plan, « Calcul documenté » and note. The
   * rubric's « Liaisons verticales » names no plan: the entry's scope is then chosen as for any entry.
   */
  measure?: { unit: string; note: string; planKey?: string; origin?: string };
  surveyNote?: string;
  surveyOnly?: boolean;
  /**
   * Opened by another part of the page, at a moment the member did not choose: the dialog gives the keyboard to its
   * title, never to a field or a button, so that a key meant for the chatbox confirms nothing.
   */
  byTools: boolean;
};

type Notice = { tone: "success" | "info" | "danger"; text: string };

/**
 * How long a success stays said over the plan (« Poste accepté. »): it tells what just happened, and the poste's own tag
 * keeps saying it after. What was not applied, or failed, stays until the member's next gesture.
 */
export const DECISION_SUCCESS_SHOWN_MS = 5_000;

const newIntent = () => crypto.randomUUID();

/**
 * What the dialog says of a quantity a browser agent gave (WebMCP, no member's words to check it against), read from the
 * item as shown now: that it is the agent's, and the item's DPGF quantity when it is (the same number, in the item's
 * unit), so that a number copied from the DPGF column is not confirmed as something else unawares. Nothing while the
 * verified DPGF source is shown instead, nor once the number is the member's. What it rests on stays the member's choice.
 */
function agentQuantityMention(line: ItemDetailLine, agent: number | undefined, dpgf: ItemDpgfProposal | undefined,
  value?: { quantity: number; unit: string }) {
  if (agent === undefined || dpgf) return undefined;
  // Before the member continues, the quantity and unit the dialog starts with.
  const { quantity, unit } = value ?? { quantity: agent, unit: line.expectedUnit };
  if (quantity !== agent) return undefined;
  return line.reference?.quantity === agent && unit === line.expectedUnit
    ? "Quantité proposée par l’agent, égale à la quantité DPGF : vérifiez-la, puis dites ce qui la fonde."
    : "Quantité proposée par l’agent : vérifiez-la, puis dites ce qui la fonde.";
}

/**
 * The start of « Saisir une quantité »: the digit typed, else a whole quantity asked by another part of the page (the
 * assistant's card). Anything else is ignored: the field starts empty and nothing is ever sent before the confirmation.
 */
export function entryInitialText(typed: string | null, prefill: unknown) {
  if (typed) return typed;
  return Number.isSafeInteger(prefill) && (prefill as number) > 0 && (prefill as number) <= ENTRY_PREFILL_MAX ? String(prefill) : "";
}
const ENTRY_PREFILL_MAX = 999_999_999;

/** A reason of « Écarter » asked by another part of the page: kept only when the dialog offers it. */
export function setAsideInitialReason(prefill: unknown): ItemSetAsideReason | null {
  return ITEM_SET_ASIDE_REASONS.find((reason) => reason === prefill) ?? null;
}

function resultNotice(result: ItemReviewResult, done: string): Notice {
  if (result.applied.length) return { tone: "success", text: `Poste ${done}.` };
  const skipped = result.skipped[0];
  return { tone: "info", text: skipped ? `Rien n’a été appliqué : ${ITEM_INELIGIBILITY_LABELS[skipped.reason]}.` : "Rien n’a été appliqué." };
}

/** The value of an entry typed for the item shown: a quantity and its unit, the item's expected unit by default. */
function EntryValueDialog({ projectId, line, initial, initialUnit, origin, dpgf, proposedBy, focusTitle, surveyOnly = false,
  onClose, onConfirm, onImport }: {
  projectId: string;
  line: ItemDetailLine; initial: string; dpgf?: ItemDpgfProposal; proposedBy?: string; focusTitle: boolean; onClose: () => void;
  surveyOnly?: boolean;
  /** The unit the field starts with, when not the item's expected one. */
  initialUnit?: string;
  /** Where the starting quantity comes from, in the member's words (« Total des tracés à la main sur ce plan »). */
  origin?: string;
  onConfirm: (value: { quantity: number; unit: string }) => void;
  onImport: (entry: BimSurveyEntry) => void;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const quantityId = useId();
  const unitId = useId();
  const titleId = useId();
  const [quantity, setQuantity] = useState(initial);
  const [unit, setUnit] = useState(initialUnit ?? line.expectedUnit ?? "");
  const [importing, setImporting] = useState(surveyOnly);
  const [joining, setJoining] = useState(false);
  const value = parseEnteredQuantity(quantity);
  const complete = value !== null && unit.trim() !== "";
  const confirm = () => { if (complete) onConfirm({ quantity: value!, unit: unit.trim() }); };
  const unitField = (
    <Field className="w-24">
      <FieldLabel htmlFor={unitId}>Unité</FieldLabel>
      <Input id={unitId} value={unit} maxLength={TAKEOFF_ITEM_UNIT_MAX_LENGTH} onChange={(event) => setUnit(event.target.value)} />
    </Field>
  );
  if (importing) return (
    <Dialog open onOpenChange={open => { if (!open && !joining) onClose(); }}>
      <DialogContent size="xl" showCloseButton={!joining}>
        <DialogHeader>
          <DialogTitle id={titleId}>Importer un relevé CAO ou BIM</DialogTitle>
          <DialogDescription>Choisissez les lignes à joindre au dossier pour ce poste. Vous confirmerez ensuite la quantité.</DialogDescription>
        </DialogHeader>
        <BimSurveyImport projectId={projectId} posteLabel={line.label} expectedUnit={line.expectedUnit} titleId={titleId}
          surveyOnly={surveyOnly} onBack={surveyOnly ? onClose : () => setImporting(false)} onBusyChange={setJoining} onImport={onImport} />
      </DialogContent>
    </Dialog>
  );
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="sm" initialFocus={focusTitle ? title : undefined}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={focusTitle ? -1 : undefined} className="outline-none">Saisir une quantité</DialogTitle>
          <DialogDescription>
            « {line.label} » : la valeur saisie est écrite à part de la lecture, qui reste consultable.
            {dpgf ? <span className="block">Source DPGF{dpgf.reference ? ` · ${dpgf.reference}` : ""}</span> : null}
            {proposedBy ? <span className="block">{proposedBy}</span> : null}
            {origin ? <span className="block">{origin}</span> : null}
          </DialogDescription>
        </DialogHeader>
        <div
          className="flex gap-4"
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter") {
              event.preventDefault();
              confirm();
            }
          }}
        >
          <Field className="flex-1">
            <FieldLabel htmlFor={quantityId}>Quantité</FieldLabel>
            <Input id={quantityId} inputMode="decimal" autoFocus={!focusTitle} value={quantity} onChange={(event) => setQuantity(event.target.value)} />
          </Field>
          {unitField}
        </div>
        <DialogFooter>
          {!dpgf && <Button type="button" variant="outline" onClick={() => setImporting(true)}>Importer un relevé CAO ou BIM</Button>}
          <DialogClose render={<Button variant="outline" />}>Annuler</DialogClose>
          <Button disabled={!complete} onClick={confirm}>Continuer</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Props = {
  projectId: string;
  /** The member and their tenant: the detail's reads belong to them alone; another member starts from nothing. */
  viewerKey: string;
  analysis?: AnalysisReview;
  reviewNavigation?: { selectionKey: string; returnHref: string; resumeItemId: string | null } | null;
  sentCountProofKey?: string | null;
  /** Whether the company has « Compter les objets ». */
  objectsOffered?: boolean;
  /** Where the page stands, shown at the start of the workspace's top row. */
  trail?: BreadcrumbItem[];
};

const analysisKey = ({ jobId, planKey }: { jobId: string; planKey: string }) => `${jobId}|${planKey}`;

/**
 * The poste's screen, on the takeoff page's one address (`?poste=…`), in the perimeter that address names: the whole
 * affaire, a plan, or an analysis (`posteAnalyse`, with its plan). Another perimeter or plan is another address pushed in
 * place (`history.pushState`, which the router's search parameters follow): no navigation, no server render, the same
 * screen with the same plan; only the list is read again. The analysis an address names is loaded before the address is
 * written (the server's for the first one), and kept for the visit, so that the browser's way back finds it.
 */
export function TakeoffItemDetailScreen(props: Props) {
  const { projectId, viewerKey } = props;
  const searchParams = useSearchParams();
  const router = useRouter();
  const perimeter = readItemDetailPerimeter(searchParams);
  const [analyses, setAnalyses] = useState<ReadonlyMap<string, AnalysisReview>>(
    () => new Map(props.analysis ? [[analysisKey(props.analysis), props.analysis]] : []));
  // Where the visit came from: the suivi's way back and its resumption stay for the whole visit, whatever perimeter, as
  // the server's latest opening of an analysis said it (another analysis opened by the router may come from elsewhere).
  const [reviewNavigation, setReviewNavigation] = useState(props.reviewNavigation ?? null);
  // The server's opening of a later render (a refresh) joins the analyses known, once: an analysis opened again since
  // (its list read anew) is never replaced by the server's earlier one.
  const [served, setServed] = useState(props.analysis);
  if (props.analysis !== served) {
    setServed(props.analysis);
    if (props.analysis) {
      setAnalyses(new Map(analyses).set(analysisKey(props.analysis), props.analysis));
      setReviewNavigation(props.reviewNavigation ?? null);
    }
  }
  const analysis = perimeter.kind === "analysis" ? analyses.get(analysisKey(perimeter)) : undefined;
  const unknown = perimeter.kind === "analysis" && !analysis;
  // An analysis this visit did not load (a way back across a reload): the server opens it again, as for a link.
  useEffect(() => {
    if (unknown) router.refresh();
  }, [router, unknown]);
  const [opening, setOpening] = useState<string | null>(null);
  const [openFailure, setOpenFailure] = useState<string | null>(null);
  // An opening under way, and why the last one failed, belong to the address they were asked from: the member moving on
  // (the browser's way back, another poste) leaves both behind.
  const here = searchParams.toString();
  const [askedAt, setAskedAt] = useState(here);
  if (askedAt !== here) {
    setAskedAt(here);
    setOpening(null);
    setOpenFailure(null);
  }
  const latestOpen = useRef<string | null>(null);
  const openAddress: ItemDetailOpenAddress = (href, target) => {
    const asked = href;
    const push = () => window.history.pushState(null, "", asked);
    const from = new URLSearchParams(window.location.search).toString();
    // The member's latest choice, still on the address it was made from: an opening that answers once the member moved
    // on (the way back, another poste) is neither shown nor kept. Asked again later, the analysis is opened anew: its
    // list as it is then, never as an answer left behind had it.
    const still = () => asked === latestOpen.current && new URLSearchParams(window.location.search).toString() === from;
    setOpenFailure(null);
    if (!target || analyses.has(analysisKey(target))) {
      latestOpen.current = asked;
      setOpening(null);
      push();
      return;
    }
    latestOpen.current = asked;
    setOpening(asked);
    const address = new URL(href, window.location.origin).searchParams;
    void openAnalysisPerimeterAction(projectId, target.jobId, target.planKey, address.get(TAKEOFF_ITEM_DETAIL_PARAMS.versionId),
      address.get(TAKEOFF_ITEM_DETAIL_PARAMS.itemId) ?? "").then((result) => {
      setOpening((current) => (current === asked ? null : current));
      if (!result.ok) {
        if (still()) setOpenFailure(result.message);
        return;
      }
      if (!still()) return;
      setAnalyses((current) => new Map(current).set(analysisKey(result.data), result.data));
      push();
    }, () => {
      setOpening((current) => (current === asked ? null : current));
      if (still()) setOpenFailure("L’analyse n’a pas pu être ouverte.");
    });
  };
  /** The analysis opened again on the poste shown, its list read anew (the affaire's list changed meanwhile). */
  const reopenAnalysis = async (current: AnalysisReview, itemId: string): Promise<{ ok: true } | { ok: false; status: number; message: string }> => {
    try {
      const result = await openAnalysisPerimeterAction(projectId, current.jobId, current.planKey, current.versionId, itemId);
      if (!result.ok) return result;
      // Kept while the address still names this analysis: left meanwhile, it is opened anew when the member comes back
      // (as an opening that answers too late, see `openAddress`).
      const now = readItemDetailPerimeter(new URLSearchParams(window.location.search));
      if (now.kind === "analysis" && analysisKey(now) === analysisKey(current)) {
        setAnalyses((known) => new Map(known).set(analysisKey(result.data), result.data));
      }
      return { ok: true };
    } catch {
      return { ok: false, status: 500, message: "L’analyse n’a pas pu être ouverte." };
    }
  };
  if (perimeter.kind === "invalid") {
    return <Alert variant="danger">Ce lien ne désigne pas un poste de cette affaire.</Alert>;
  }
  if (unknown) return <p role="status">Chargement de l’analyse…</p>;
  // One tree in every perimeter: the analysis's ouvrages repérés are a window of the same screen, none elsewhere.
  return (
    <AnalysisReviewFindings projectId={projectId} viewerKey={viewerKey} jobId={analysis?.jobId ?? null} planKey={analysis?.planKey ?? null}>
      {(findings, count) => <TakeoffItemDetailContent {...props} analysis={analysis} reviewNavigation={reviewNavigation}
        reviewFindings={findings} reviewFindingsCount={count} openAddress={openAddress} reopenAnalysis={reopenAnalysis}
        openingNotice={opening ? "Ouverture de l’analyse…" : openFailure} />}
    </AnalysisReviewFindings>
  );
}

function TakeoffItemDetailContent({ projectId, viewerKey, analysis, reviewNavigation, reviewFindings, reviewFindingsCount, sentCountProofKey, objectsOffered, trail,
  openAddress, openingNotice, reopenAnalysis }: Props & {
  reviewFindings?: ReactNode; reviewFindingsCount?: number; openAddress: ItemDetailOpenAddress; openingNotice: string | null;
  reopenAnalysis: (analysis: AnalysisReview, itemId: string) => Promise<{ ok: true } | { ok: false; status: number; message: string }>;
}) {
  const searchParams = useSearchParams();
  const router = useRouter();
  // The assistant keeps the analysis it had on the review route: same screen, same job, same tools.
  useAssistantScreen(analysis ? { projectId, screen: {
    screen: "takeoff_review", versionId: analysis.versionId ?? undefined, jobId: analysis.jobId } } : null);
  const initialItemId = analysis?.initial.page.lines[0]?.itemId;
  const resumedItem = searchParams.has(PLAN_REVIEW_RESUME_ITEM) ? reviewNavigation?.resumeItemId : null;
  const requestedItem = searchParams.get(TAKEOFF_ITEM_DETAIL_PARAMS.itemId)?.toLowerCase() ?? resumedItem;
  const initialPosition = analysis?.initial.page.lines.findIndex((line) => line.itemId === requestedItem) ?? -1;
  const openNonFound = Boolean(analysis && initialPosition >= 0
    && analysis.initial.page.offset + initialPosition >= reviewFoundCount(analysis.initial));
  const query = useMemo(() => {
    if (!analysis) return searchParams.toString();
    // The analysis perimeter, on the takeoff page's one address: the list of the postes this analysis read on its plan.
    const params = withItemTableParams(searchParams.toString(), itemDetailPerimeterParams({
      kind: "analysis", planKey: analysis.planKey, jobId: analysis.jobId }));
    const { itemId, planKey, jobId, versionId } = TAKEOFF_ITEM_DETAIL_PARAMS;
    params.delete(PLAN_REVIEW_RESUME_ITEM);
    const defaultItem = resumedItem ?? initialItemId;
    if (!params.has(itemId) && defaultItem) params.set(itemId, defaultItem);
    // The analysis's plan is the one shown; the reading shown is the address's (`lecture`), the analysis's by default: a
    // comparison or the current reading opens on the same list.
    params.set(planKey, analysis.planKey);
    if (!params.has(jobId)) params.set(jobId, analysis.jobId);
    if (!params.has(versionId) && analysis.versionId) params.set(versionId, analysis.versionId);
    return params.toString();
  }, [analysis, initialItemId, resumedItem, searchParams]);
  const detail = readItemDetailAddress(new URLSearchParams(query));
  const tableAddress = useMemo(() => readItemTableAddress(new URLSearchParams(query), ITEM_TABLE_PARAM_PREFIX), [query]);
  const [listReload, setListReload] = useState(0);
  // One reader per member, affaire and table view. Moving between postes doesn't remount the plan.
  const tableView = JSON.stringify([tableAddress.scope, tableAddress.filter, tableAddress.limit]);
  const reader = useMemo(() => {
    if (!analysis) return createItemDetailReader({ projectId, table: itemTableDetailSource(projectId, tableAddress) });
    const readQueue = async (selection: ItemDetailQueueRequest) => {
      const result = await loadAnalysisReviewPageAction(projectId, analysis.jobId, analysis.planKey,
        selection, analysis.initial.listRevisionId ?? null);
      if (!result.ok) throw new TakeoffApiError(result.message, result.status, null,
        result.status === 409 ? "TAKEOFF_ANALYSIS_REVIEW_LIST_CHANGED" : null);
      return result.data;
    };
    return createItemDetailReader({ projectId, table: {
      readQueue,
      async readLine(itemId) {
        const page = await readQueue({ kind: "focus", itemId });
        const line = page.page.lines.find((entry) => entry.itemId === itemId) ?? null;
        return { listRevisionId: page.listRevisionId, line, canReview: page.canReview, names: page.names, plans: page.plans,
          evidence: page.evidence };
      },
    } });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the table view and viewer identify the reader
  }, [analysis, projectId, viewerKey, tableView, listReload]);
  // A review's « Changer de plan »: the item read over the whole affaire (its every plan).
  const otherPlans = useMemo(() => analysis ? {
    read: itemTableDetailSource(projectId, readItemTableAddress(new URLSearchParams(), ITEM_TABLE_PARAM_PREFIX)).readLine,
  } : undefined, [analysis, projectId]);

  const [refusal, setRefusal] = useState<unknown>(null);
  const [relisting, setRelisting] = useState(false);
  // The affaire's list changed since the analysis was opened (a poste added or split, here or elsewhere): the analysis is
  // opened again on the poste shown, in place, its list read anew. Only a poste it no longer lists, or a failure, is said.
  const relistNow = useRef<() => void>(() => undefined);
  // The analysis shown now: one opened again answers for the perimeter it was asked in. Once the member left it (the
  // browser's way back, another perimeter), neither its notice nor its refusal is said on what they went to.
  const analysisShown = useRef<string | null>(null);
  analysisShown.current = analysis ? analysisKey(analysis) : null;
  relistNow.current = () => {
    if (!analysis || relisting || detail.kind !== "detail") return;
    const asked = analysisKey(analysis);
    setRelisting(true);
    void reopenAnalysis(analysis, detail.address.itemId).then((result) => {
      setRelisting(false);
      if (analysisShown.current !== asked) return;
      if (result.ok) {
        setRefusal(null);
        setNotice({ tone: "info", text: "La liste des postes a changé : la liste de cette analyse a été relue." });
      } else setRefusal(new TakeoffApiError(result.message, result.status, null, "TAKEOFF_ANALYSIS_REVIEW_LIST_CHANGED"));
    });
  };
  const withdrawOnRefusal = useCallback((caught: unknown) => {
    if (isTakeoffApiError(caught) && caught.code === "TAKEOFF_ANALYSIS_REVIEW_LIST_CHANGED") {
      relistNow.current();
      return true;
    }
    // The table's reads (its list, an item, its journal) and a plan's resolution refused for the affaire itself.
    const refused = isTakeoffReadRefusal(caught) || (caught instanceof ItemDetailPlanError
      && (caught.status === 401 || caught.status === 403 || (caught.status === 404 && caught.code === "NOT_FOUND")));
    if (refused) setRefusal(caught);
    return refused;
  }, []);
  /** The last command's item, read again when it ends (`version` counts the commands). */
  const [refresh, setRefresh] = useState<{ version: number; itemId: string; uncertain?: boolean } | null>(null);
  const refreshItem = (itemId: string, uncertain = false) => setRefresh((current) => ({ version: (current?.version ?? 0) + 1, itemId, uncertain }));
  const [shown, setShown] = useState<ItemDetailShown | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const scopeKey = JSON.stringify(tableAddress.scope);
  const screenKey = `${viewerKey}|${scopeKey}`;
  const begin = useCompletions({ screen: screenKey, item: shown?.key ?? null });
  // The confirmation open now: the one asked on what is shown, by this member, in this scope, for a gesture still offered.
  const active = useMemo(() => (pending && shown && pending.key === shown.key && pending.viewerKey === viewerKey
    && pending.scopeKey === scopeKey && (pending.surveyOnly ? shown.unmeasuredSurvey : shown.offered.includes(pending.gesture))
    && (!pending.dpgf || sameItemDpgfProposal(pending.dpgf, itemDpgfProposal(shown.line))) ? { ...pending, line: shown.line } : null),
  [pending, shown, viewerKey, scopeKey]);
  useEffect(() => {
    if (pending && !active) setPending(null);
  }, [pending, active]);
  /** The confirmations whose command is under way: each waits for its own answer. */
  const [inFlight, setInFlight] = useState<readonly Pending[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  // A success goes after a few seconds; each one counts from its own start (another success replaces it, timer and all).
  useEffect(() => {
    if (notice?.tone !== "success") return;
    const timer = setTimeout(() => setNotice((current) => (current === notice ? null : current)), DECISION_SUCCESS_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  // A decision's notice belongs to the perimeter it was said in: another perimeter (or analysis) starts without it.
  const perimeterKey = `${scopeKey}|${analysis?.jobId ?? ""}`;
  const [noticePerimeter, setNoticePerimeter] = useState(perimeterKey);
  if (noticePerimeter !== perimeterKey) {
    setNoticePerimeter(perimeterKey);
    setNotice(null);
    // An analysis's list that could not be read again is that analysis's own refusal: it is not said on the perimeter
    // the member went to, where nothing reads that list. A refusal of the affaire itself holds for every perimeter.
    if (isTakeoffApiError(refusal) && refusal.code === "TAKEOFF_ANALYSIS_REVIEW_LIST_CHANGED") setRefusal(null);
  }
  const choiceTitle = useRef<HTMLHeadingElement>(null);
  /** Commands under way, an inclusion (no confirmation) included. */
  const [saving, setSaving] = useState(0);

  // The return from a label belongs to its opener. The detail's own return follows the last item viewed.
  const opened = useRef(!analysis && detail.kind === "detail" ? { query, itemId: detail.address.itemId } : null);
  const openedFromLabel = useRef(false);
  useEffect(() => {
    if (!opened.current) return;
    const { query, itemId } = opened.current;
    const opener = readItemDetailOpener(projectId, viewerKey, query);
    openedFromLabel.current = opener?.itemId === itemId && opener.control === "label";
    if (!openedFromLabel.current) rememberItemDetailOpener(projectId, viewerKey, query, itemId);
  }, [projectId, viewerKey]);
  const back = useCallback((href: string) => {
    if (reviewNavigation) {
      router.replace(reviewNavigation.returnHref);
      return;
    }
    forgetItemDetailOpener(projectId, viewerKey);
    if (openedFromLabel.current && opened.current) {
      const { itemId, query } = opened.current;
      const { offset } = readItemTableAddress(new URLSearchParams(query), ITEM_TABLE_PARAM_PREFIX);
      href = itemTableReturnHref(projectId, query, { itemId, offset });
      rememberItemDetailOpener(projectId, viewerKey, new URL(href, window.location.origin).search, itemId, "label");
    }
    router.replace(href, { scroll: false });
  }, [projectId, reviewNavigation, router, viewerKey]);
  const backLabel = reviewNavigation ? "Retour au suivi" : "Revenir aux postes";
  // The suivi remembers where its own analysis was left: never a poste shown in another perimeter or analysis.
  const ownReview = Boolean(analysis && reviewNavigation && (reviewNavigation.selectionKey === `request:${analysis.requestId}`
    || reviewNavigation.selectionKey === `job:${analysis.jobId}`));
  const reviewJobId = analysis?.jobId;
  const reviewSelectionKey = ownReview ? reviewNavigation?.selectionKey : null;
  useEffect(() => {
    if (reviewJobId) rememberReviewedPlan(viewerKey, projectId, reviewJobId);
  }, [projectId, reviewJobId, viewerKey]);
  const rememberReviewItem = useCallback((itemId: string) => {
    if (!reviewJobId || !viewerKey || viewerKey.endsWith(":")) return;
    const jobKey = `job:${reviewJobId}`;
    const progress = { jobId: reviewJobId, itemId };
    rememberPlanReviewProgress(viewerKey, projectId, jobKey, progress);
    if (reviewSelectionKey && reviewSelectionKey !== jobKey) {
      rememberPlanReviewProgress(viewerKey, projectId, reviewSelectionKey, progress);
    }
    rememberReviewedPlan(viewerKey, projectId, reviewJobId);
  }, [projectId, reviewJobId, reviewSelectionKey, viewerKey]);
  const tableHref = itemTableReturnHref(projectId, query, detail.kind === "detail" ? { itemId: detail.address.itemId, offset: 0 } : null);

  /** Sends a command from what is shown; `own`, the confirmation it was confirmed in (none for an inclusion). */
  const runCommand = async (command: ItemReviewCommand, done: string, own: Pending | null) => {
    if (command.gesture === "accept_measured" && command.quantity_choice?.source === "verified_count" && shown?.countScope !== "current") return;
    // Addressed to what is shown now: this member, this scope, this item and reading.
    const completion = begin({ screen: screenKey, item: shown?.key ?? null });
    setSaving((count) => count + 1);
    if (own) setInFlight((current) => [...current, own]);
    try {
      const result = await sendItemReviewCommand(projectId, command);
      if (completion.current()) setNotice(resultNotice(result, done));
    } catch (caught) {
      // A refusal of the member's right withdraws this screen at once, whatever item is shown now; any other failure is
      // said only while what started the command is shown.
      if (isRightRefusal(caught) && completion.ownScreen() && withdrawOnRefusal(caught)) return;
      if (!completion.current() || withdrawOnRefusal(caught)) return;
      setNotice(itemReviewStaleLines(caught)
        ? { tone: "danger", text: "Rien n’a été appliqué : le poste a changé depuis son affichage. Il est relu : vérifiez-le, puis décidez de nouveau." }
        : { tone: "danger", text: isTakeoffApiError(caught) ? caught.message : "Impossible d’enregistrer la décision sur le poste." });
    } finally {
      setSaving((count) => count - 1);
      if (own) setInFlight((current) => current.filter((entry) => entry !== own));
      // Its own confirmation only: what the member opened or typed since, on another item, stays.
      if (own) setPending((current) => (current === own ? null : current));
      // The command's item, not the one shown now, read again in the screen that sent it.
      const itemId = command.targets[0]!.itemId;
      if (completion.ownScreen()) refreshItem(itemId);
    }
  };

  const base = (line: ItemDetailLine, intentKey: string) => ({ command_version: ITEM_REVIEW_COMMAND_VERSION, intent_key: intentKey,
    scope: tableAddress.scope, targets: [line.targets] });
  // False when the request is refused (what is shown changed since it was asked), for the caller to say so.
  const onGesture = (request: ItemDetailGestureRequest): boolean | void => {
    setNotice(null);
    // Asked on what is shown now, and offered on it: otherwise nothing is opened nor sent.
    if (!shown || request.key !== shown.key
      || !(request.surveyOnly ? request.gesture === "enter_quantity" && shown.unmeasuredSurvey : shown.offered.includes(request.gesture))) return false;
    if (request.gesture === "accept_measured" && request.quantityChoice && shown.line.quantityOptions) {
      void runCommand({ ...base(shown.line, newIntent()), gesture: "accept_measured", quantity_choice: request.quantityChoice }, "accepté", null);
      return;
    }
    if (request.gesture === "include_entry") {
      void runCommand({ command_version: ITEM_REVIEW_COMMAND_VERSION, intent_key: newIntent(), scope: tableAddress.scope,
        gesture: "include_entry", targets: [shown.line.targets] }, "inclus", null);
      return;
    }
    const dpgf = request.gesture === "enter_quantity" ? request.prefill?.dpgf : undefined;
    if (dpgf && !sameItemDpgfProposal(dpgf, itemDpgfProposal(shown.line))) return false;
    // A poste whose quantity retained is its whole-affaire entry: a new entry starts on replacing it, at the affaire.
    const wholeEntry = shown.line.wholeEntry ?? (shown.line.entry?.scope === "affaire" ? shown.line.entry : null);
    const replacesWhole = request.gesture === "enter_quantity" && shown.line.retained?.source === "entered" && wholeEntry?.included === true;
    // The member's own hand measures: their total as typed, never an agent's proposal.
    const measure = request.gesture === "enter_quantity" && !dpgf && request.measure ? request.measure : undefined;
    const initial = dpgf ? String(dpgf.quantity) : measure ? measure.quantity
      : request.gesture === "enter_quantity" ? entryInitialText(request.initial, request.prefill?.quantity) : request.initial ?? "";
    // A quantity a browser agent gave (the DPGF proposal included), kept by the field: never one the member typed or said.
    const agentQuantity = request.gesture === "enter_quantity" && request.prefill?.fromAgent && initial ? Number(initial) : null;
    setPending({ gesture: request.gesture, intentKey: newIntent(), key: shown.key, viewerKey, scopeKey, value: null, dpgf, initial,
      ...(replacesWhole ? { preferWholeEntry: true } : {}),
      reason: request.gesture === "set_aside" ? setAsideInitialReason(request.prefill?.reason) : null,
      ...(agentQuantity === null ? {} : { agent: agentQuantity }),
      ...(measure ? { measure: { unit: measure.unit, note: measure.note, ...(measure.planKey && { planKey: measure.planKey }),
        ...(measure.origin && { origin: measure.origin }) } } : {}),
      byTools: request.prefill !== undefined, surveyOnly: request.surveyOnly });
    return true;
  };

  if (refusal) {
    return (
      <div className="space-y-4" data-testid="poste-detail-refus">
        <Alert variant="danger">
          {isTakeoffApiError(refusal) ? refusal.message : "Accès refusé aux postes du métré."}
        </Alert>
        <div className="flex flex-wrap gap-2">
          {isTakeoffApiError(refusal) && refusal.code === "TAKEOFF_ANALYSIS_REVIEW_LIST_CHANGED" && refusal.status !== 404 ? (
            <Button variant="outline" size="sm" disabled={relisting} onClick={() => relistNow.current()}>Relire la liste de l’analyse</Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={() => back(tableHref)}>{backLabel}</Button>
        </div>
      </div>
    );
  }
  if (analysis && !initialItemId) {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-semibold">Revue du métré</h1>
        {reviewFindings}
        <p>Aucun poste de cette analyse ne figure dans la liste actuelle de l’affaire.</p>
        <Button variant="outline" size="sm" onClick={() => back(tableHref)}>{backLabel}</Button>
      </div>
    );
  }
  const requestedProof = detail.kind === "detail" ? itemDetailCountProofKey(detail.address) : null;
  if (detail.kind !== "detail" || (requestedProof && requestedProof !== sentCountProofKey)) {
    return (
      <div className="space-y-4">
        <Alert variant="danger">{requestedProof ? "La preuve du comptage envoyé est indisponible."
          : "Ce lien ne désigne pas un poste de cette affaire."}</Alert>
        <Button variant="outline" size="sm" onClick={() => back(tableHref)}>{backLabel}</Button>
      </div>
    );
  }
  const busy = pending !== null && active !== null && inFlight.includes(pending);
  // A confirmation under way is not closed: its command is sent, closing it would not cancel it.
  const close = () => {
    if (!busy) setPending(null);
  };
  // The item confirmed, and the command's scope: the table's (the whole affaire, or the plan it is filtered on), named as
  // the table names it.
  const scope = tableAddress.scope;
  const scopeLabel = `« ${active?.line.label ?? ""} » · ${scope.kind === "affaire" ? "Portée : toute l’affaire"
    : `Portée : plan « ${active?.line.readings.find(({ planKey }) => planKey === scope.planKey)?.planName ?? "choisi"} »`}`;

  let entryPanel: ReactNode = null;
  if (active?.gesture === "enter_quantity") {
    const entry = active;
    const completion = begin({ screen: screenKey, item: entry.key });
    const closeEntry = () => setPending(current => current?.intentKey === entry.intentKey ? null : current);
    entryPanel = entry.value ? (
      <EntryDialog key={entry.intentKey} projectId={projectId} viewScope={scope}
        onRefused={error => completion.ownScreen() && withdrawOnRefusal(error)}
        onClose={closeEntry} values={[{ line: entry.line, ...entry.value }]}
        preferWholeEntry={entry.preferWholeEntry}
        surveyNote={entry.surveyNote} surveyOnly={entry.surveyOnly}
        initial={entry.measure ? { planKey: entry.measure.planKey, category: "documented_calculation", note: entry.measure.note } : undefined}
        dpgf={entry.dpgf} proposedBy={agentQuantityMention(entry.line, entry.agent, entry.dpgf, entry.value)}
        onFinished={(result, batch, error) => {
          if (!completion.ownScreen()) return;
          const uncertain = batch.rows.some(row => row.state === "État inconnu");
          closeEntry();
          if (isRightRefusal(error) && withdrawOnRefusal(error)) return;
          if (completion.current()) {
            const message = isTakeoffApiError(error) && ["TAKEOFF_DPGF_REFERENCE_CHANGED", "TAKEOFF_BIM_SURVEY_PROOF_REQUIRED"].includes(error.code ?? "") ? error.message
              : itemReviewStaleLines(error) ? "Le poste a changé. Vérifiez la saisie après relecture."
              : "La saisie n’a pas été confirmée. Vérifiez le poste après relecture.";
            setNotice(error || uncertain ? { tone: "danger", text: message } : resultNotice(result, "saisi"));
          }
          refreshItem(entry.line.itemId, uncertain);
        }} />
    ) : (
      <EntryValueDialog key={entry.intentKey} projectId={projectId} line={entry.line} initial={entry.initial} dpgf={entry.dpgf} focusTitle={entry.byTools}
        initialUnit={entry.measure?.unit} origin={entry.measure ? entry.measure.origin ?? "Total des tracés à la main de ce poste sur ce plan." : undefined}
        surveyOnly={entry.surveyOnly} onClose={closeEntry} proposedBy={agentQuantityMention(entry.line, entry.agent, entry.dpgf)}
        onConfirm={(value) => setPending(current => current?.intentKey === entry.intentKey ? { ...current, value,
          dpgf: entry.dpgf?.quantity === value.quantity && entry.dpgf.unit === value.unit ? entry.dpgf : undefined } : current)}
        onImport={({ quantity, unit, note }) => setPending(current => current?.intentKey === entry.intentKey ? {
          ...current, value: { quantity, unit }, surveyNote: note, dpgf: undefined, agent: undefined, measure: undefined,
          preferWholeEntry: scope.kind === "affaire",
        } : current)} />
    );
  }

  return (
    // The whole height between the shell's bars, from either address (the table's detail, the analysis's review).
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {/* A move inside replaces the address natively (history.replaceState), which the router's search parameters follow:
          no navigation, no server render per arrow. */}
      <TakeoffItemDetail viewerKey={viewerKey} projectId={projectId} objectsOffered={objectsOffered} address={detail.address} reader={reader} tableQuery={query} onBack={back}
        returnTo={reviewNavigation ? { label: "Suivi des analyses", href: reviewNavigation.returnHref } : null} trail={trail} onReviewItemShown={rememberReviewItem}
        onGesture={onGesture} onRefused={withdrawOnRefusal} refresh={refresh} onMeasureChanged={refreshItem} onShown={setShown}
        confirming={pending !== null || saving > 0} decisionNotice={notice}
        onScopeApplied={(done) => setNotice({ tone: "success", text: done })}
        analysis={analysis} reviewFindings={reviewFindings} reviewFindingsCount={reviewFindingsCount}
        openNonFound={openNonFound} otherPlans={otherPlans} openAddress={openAddress} openingNotice={openingNotice}
        onPosteAdded={(added) => {
          const text = added.openFailed
            ? `Poste « ${added.label} » ajouté au métré ; impossible de l’ouvrir automatiquement.`
            : `Poste « ${added.label} » ajouté au métré.`;
          if (added.opened) {
            if (!analysis && tableAddress.scope.kind === "affaire") {
              setNotice({ tone: "success", text });
              setListReload((count) => count + 1);
            }
            return;
          }
          setNotice({ tone: "success", text });
          if (analysis && detail.kind === "detail") {
            void reopenAnalysis(analysis, detail.address.itemId);
          } else {
            setListReload((count) => count + 1);
          }
        }}
        onPosteRemoved={({ label, nextItemId }) => {
          setNotice({ tone: "success", text: `Poste « ${label} » supprimé.` });
          // The detail opens the next poste (or goes back to the list): the list it moves in is read again without it.
          if (analysis && nextItemId) void reopenAnalysis(analysis, nextItemId);
          else if (!analysis) setListReload((count) => count + 1);
        }}
        reviewAction={analysis ? (look) => <AnalysisReviewSendButton jobId={analysis.jobId} planName={analysis.planName}
          projectId={projectId} viewerKey={viewerKey} onRefused={withdrawOnRefusal} look={look} /> : undefined} />
      {active?.gesture === "accept_measured" && active.line.quantityOptions ? (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
          <DialogContent initialFocus={active.byTools ? choiceTitle : undefined}><DialogHeader>
            <DialogTitle ref={choiceTitle} tabIndex={active.byTools ? -1 : undefined} className="outline-none">Quantité de ce poste sur le plan</DialogTitle>
          </DialogHeader>
            <ItemQuantityChoiceButtons options={active.line.quantityOptions} disabled={busy} countScope={shown?.countScope} onChoose={(choice) => void runCommand({
              ...base(active.line, active.intentKey), gesture: "accept_measured", quantity_choice: choice }, "accepté", pending)} />
          </DialogContent>
        </Dialog>
      ) : active?.gesture === "accept_measured" ? (
        <AcceptMeasuredDialog scopeLabel={scopeLabel} busy={busy} total={1} eligible={1} focusTitle={active.byTools} onClose={close}
          onConfirm={() => void runCommand({ ...base(active.line, active.intentKey), gesture: "accept_measured" }, "accepté", pending)} />
      ) : null}
      {active?.gesture === "set_aside" ? (
        <SetAsideDialog scopeLabel={scopeLabel} busy={busy} total={1} eligible={1} answers={active.line.targets.answers.length}
          initialReason={active.reason} focusTitle={active.byTools} onClose={close}
          onConfirm={(reason: ItemSetAsideReason, note: string | null) => void runCommand({ ...base(active.line, active.intentKey),
            gesture: "set_aside", reason, ...(note ? { note } : {}) }, "écarté", pending)} />
      ) : null}
      {entryPanel}
    </div>
  );
}
