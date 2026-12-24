"use client";

import { PLAN_SELECTION_LIMIT, planSelectionMessage } from "@/lib/takeoff/plan-selection-limit";
import { preparationMethod } from "@/lib/takeoff/preparation-method";

import { CHATGPT_REASONING_EFFORT_LABELS } from "@/lib/ai/chatgpt-model-preferences";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { DirectChoices } from "./direct-choices";
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import Link from "next/link";
import useSWR from "swr";

import { readAffaireBriefChoices } from "@/app/dashboard/affaires/_actions/intake";
import { readPreparationItemListAction } from "@/app/dashboard/affaires/_actions/takeoff-dossier-item-list";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DESTINATION_MISMATCH, TakeoffPreparationFields, type PreparationPageEntry } from "@/components/takeoff/TakeoffPreparationFields";
import { useTakeoffPreparation } from "@/components/takeoff/useTakeoffPreparation";
import { TakeoffPreparationProfiles } from "@/components/takeoff/TakeoffPreparationProfiles";
import { TakeoffPreparationAssistance } from "@/components/takeoff/TakeoffPreparationAssistance";
import { TakeoffPageTriage } from "@/components/takeoff/TakeoffPageTriage";
import { TakeoffLaunchPagesNotice } from "@/components/takeoff/review/TakeoffPagesAlreadyInEstimate";
import { proposalPlanScopeDigest } from "@/lib/takeoff/dossier-item-proposal";
import { evaluateTakeoffPreparation, type TakeoffObjective, type TakeoffPreparation } from "@/lib/takeoff/preparation";
import type { BriefPlanOption, BriefPlanSelection } from "@/lib/takeoff/brief-plan-choice";
import { resolveDeducedPlanVersions, restorePlanSetOptions } from "@/lib/takeoff/preparation-from-dossier";
import { describeTakeoffRelaunchChoice } from "@/lib/takeoff/launch-request";
import type { RelaunchPlanChoice, RelaunchPlanState } from "@/lib/takeoff/relaunch-plan-choice-server";
import { describeTakeoffRequestUnitState } from "@/lib/takeoff/request-activity";
import type { TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import { TakeoffPreparationCeiling, usePreparationCeiling } from "./TakeoffPreparationCeiling";
import { preparationAiRow } from "./TakeoffPreparationAiSettings";
import { TakeoffPaymentFields } from "./TakeoffPaymentFields";
import { TakeoffReasonText } from "./TakeoffReasonText";
import { TakeoffPreparationHandAnalysis } from "./TakeoffPreparationHandAnalysis";
import { TakeoffPreparationPage, type TakeoffAssistancePlace, type TakeoffPageMissing,
  type TakeoffPreparationPageProps } from "./TakeoffPreparationPage";
import { useTakeoffPaymentSettings } from "./useTakeoffPaymentSettings";

const STEPS = ["Mes documents", "Ce que je veux mesurer", "Points à préciser", "Vérifier et lancer"];
/** The dialog's step that holds what the assistance proposes: its third step holds the conventions and the questions. */
const DIALOG_STEP_OF: Record<TakeoffAssistancePlace, number> = { sources: 0, scope: 1, conventions: 2, questions: 2, recap: 3 };
const PLAN_STATE_LABELS: Record<RelaunchPlanState, string> = {
  analysed: describeTakeoffRequestUnitState({ state: "succeeded", retryAt: null }, null),
  in_progress: describeTakeoffRequestUnitState({ state: "running", retryAt: null }, null),
  failed: describeTakeoffRequestUnitState({ state: "failed", retryAt: null }, null),
  not_analysed: "Non lu",
};

function briefPlanCountIssue(count: number) {
  if (count === 0) return "Retenez au moins un plan disponible.";
  return count > PLAN_SELECTION_LIMIT ? planSelectionMessage : null;
}

type BriefConfirmation = {
  reviewedAt?: string | null;
  plans?: BriefPlanOption[];
  notice: { digest: string; message: string } | null;
  onReload: () => void;
  onLaunch: (revision: number, objective: NonNullable<TakeoffObjective>, plans: BriefPlanSelection,
    payerNotice: string | null, paymentChoice?: TakeoffPaymentChoice) => Promise<void>;
};

export type TakeoffPreparationPanelProps = {
  projectId: string;
  asPage?: boolean;
  planSetId?: string | null;
  estimateVersionId: string | null;
  documentControls?: ReactNode;
  destinationControls?: ReactNode;
  planChoice?: "required";
  choiceOrigin?: string;
  relaunchPlans?: RelaunchPlanChoice;
  onRefreshRelaunchPlans?: () => Promise<RelaunchPlanChoice>;
  paymentSettingsStale?: boolean;
  explicitPaymentRequired?: boolean;
  onReloadPaymentSettings?: () => void;
  onPaymentSettingsChange?: () => void;
  onBusyChange?: (busy: boolean) => void;
  onRegisterSave?: (save: (() => Promise<number | null>) | null) => void;
  disabled?: boolean;
  launchDisabled?: boolean;
  /** Why nothing can be launched from here now, said above the launch button. */
  launchNotice?: string | null;
  /** Payment and confirmation for resuming the existing request from the launch step. */
  launchRecovery?: ReactNode;
  /** The analysis has no version until its send: the destination is the analysis and its review only. */
  analysisOnly?: boolean;
  /** The estimate version the results go to, said beside the page's launch button. */
  destinationSummary?: string | null;
  /**
   * The page's launch is a launch request (the brief's, or a request from the options): where the owner activated the
   * measuring order, it reads a list of items, chosen in « Postes à mesurer » before the launch.
   */
  itemListOrder?: boolean;
  /** A métré already launched waits (`launchDisabled`): the state the last step names, and why it has not started. */
  launchWaiting?: TakeoffPreparationPageProps["launch"]["waiting"];
} & (
  | { onLaunch: (revision: number, planFileCount: number, planIds?: string[], paymentChoice?: TakeoffPaymentChoice) => Promise<void>; briefConfirmation?: never }
  | { briefConfirmation: BriefConfirmation; onLaunch?: never }
);

export function TakeoffPreparationPanel(props: TakeoffPreparationPanelProps) {
  const user = useOptionalUserContext();
  // The member reading: their session's answers (personal templates, rights) are never shown to another member.
  const viewerKey = `${user?.tenantId ?? "unknown"}:${user?.profile?.id ?? "unknown"}`;
  return <TakeoffPreparationPanelContent key={`${viewerKey}:${props.projectId}`} {...props} viewerKey={viewerKey} />;
}

function TakeoffPreparationPanelContent({ viewerKey, projectId, asPage = false, destinationSummary = null, itemListOrder = false, launchWaiting = null, planSetId, estimateVersionId, documentControls, destinationControls, onLaunch, briefConfirmation, onBusyChange, onRegisterSave, planChoice, choiceOrigin, relaunchPlans, onRefreshRelaunchPlans, paymentSettingsStale, explicitPaymentRequired, onReloadPaymentSettings, onPaymentSettingsChange, launchDisabled = false, launchNotice = null, launchRecovery, analysisOnly = false, disabled = false }: TakeoffPreparationPanelProps & { viewerKey: string }) {
  const stepsId = useId();
  const { record, support, draft, updateDraft, saveState, error, save, saveOptions, renew, reload, refreshExecution, confirm, confirmForHand, adopt, addProfile } = useTakeoffPreparation(projectId, planSetId);
  const [planChoices, setPlanChoices] = useState<Record<string, boolean>>({});
  const session = useContext(DirectChoices);
  const choiceScope = session && asPage && planChoice && choiceOrigin && record
    ? JSON.stringify([viewerKey, projectId, planSetId, choiceOrigin, record.sourceFingerprint,
      relaunchPlans?.currentIds, relaunchPlans?.states, relaunchPlans?.defaultIds]) : null;
  const [restoredScope, setRestoredScope] = useState<string | null>(null);
  if (choiceScope && !restoredScope) {
    setRestoredScope(choiceScope);
    const previous = session?.selection;
    if (previous?.scope === choiceScope && previous.revision === record?.revision) setPlanChoices(previous.choices);
  }
  // A page entry its field refused never reaches the draft: it waits here, and holds the launch, until it is corrected.
  const [pageEntries, setPageEntries] = useState<Record<string, PreparationPageEntry>>({});
  const reportPageEntry = useCallback((documentId: string, entry: PreparationPageEntry | null) => setPageEntries((current) => {
    const held = current[documentId];
    if (entry === null ? held === undefined : held?.text === entry.text && held.message === entry.message) return current;
    const next = { ...current };
    if (entry === null) delete next[documentId];
    else next[documentId] = entry;
    return next;
  }), []);
  // What a save asked from outside (closing, leaving, resuming) says while a page entry is refused: it saves nothing,
  // so the entry is corrected before the preparation is left, never lost with its hold.
  const refusedPagesNotice = useRef<string | null>(null);
  // Each refusal of a launch on the page (a revision conflict, a duplicate) brings the member back to the plans.
  const [refusals, setRefusals] = useState(0);
  const [triaging, setTriaging] = useState(false);
  const [step, setStep] = useState(3);
  const [showOptions, setShowOptions] = useState(false);
  const [orderedQuestionIds, setOrderedQuestionIds] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [launchStep, setLaunchStep] = useState<string | null>(null);
  const [renewing, setRenewing] = useState(false);
  const [renewedRevision, setRenewedRevision] = useState<number | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  // Each « Confirmer sans lancer » reads the plans offered to the hand measure again.
  const [handConfirmations, setHandConfirmations] = useState(0);
  const [paymentStale, setPaymentStale] = useState(false);
  const briefNotice = briefConfirmation?.notice;
  const payment = useTakeoffPaymentSettings(projectId, launchDisabled || (briefConfirmation && !briefNotice)
    ? null : briefConfirmation ? "brief" : "preparation",
    explicitPaymentRequired, asPage ? "profile" : "select");
  const ceiling = usePreparationCeiling(payment, asPage, planSetId);
  const briefPaymentChoice = briefNotice ? ceiling.choice : undefined;
  const [quotedPayment, setQuotedPayment] = useState<{ choice: TakeoffPaymentChoice; notice?: BriefConfirmation["notice"]; error?: string }>();
  const paymentQuote = quotedPayment?.choice === briefPaymentChoice ? quotedPayment : undefined;
  const payerNotice = briefPaymentChoice ? paymentQuote?.notice : briefNotice;
  useEffect(() => {
    if (!briefPaymentChoice) return;
    let active = true;
    const fail = (message: string) => {
      if (active) setQuotedPayment({ choice: briefPaymentChoice, error: message });
    };
    const quote = () => void readAffaireBriefChoices({ projectId, paymentChoice: briefPaymentChoice }).then((result) => {
      if (!active) return;
      if ("plans" in result && result.notice) setQuotedPayment({ choice: briefPaymentChoice, notice: result.notice });
      else fail("message" in result ? result.message : "La mention de paiement a changé. Rechargez les réglages.");
    }, () => fail("Impossible de lire la mention de paiement."));
    const timer = briefPaymentChoice.customCeiling ? setTimeout(quote, 350) : undefined;
    if (!timer) quote();
    return () => { active = false; clearTimeout(timer); };
  }, [briefPaymentChoice, projectId]);
  const stale = paymentStale || paymentSettingsStale;
  const keyPayment = payment.value.source === "personal_api_key";
  const paymentReady = payment.ready && !ceiling.error && (!briefPaymentChoice || Boolean(payerNotice));
  const availableSources = useMemo(() => record?.availableSources ?? [], [record?.availableSources]);
  const isRelaunch = relaunchPlans !== undefined;
  const effective = useMemo(() => {
    if (!draft?.provenance) return draft;
    return resolveDeducedPlanVersions(isRelaunch ? restorePlanSetOptions(structuredClone(draft)) : draft,
      { combineIdenticalPlans: !asPage });
  }, [draft, isRelaunch, asPage]);

  const persistedRevision = saveState === "saved" && !record?.needsSave ? record?.revision : null;
  // Confirmed to be measured by hand only, without a subscription: a launch confirms it again, so it reads as not confirmed.
  const preparationConfirmed = Boolean(persistedRevision && record?.confirmedAt && !record.confirmedWithoutExecution);
  const [previousTargetVersion, setPreviousTargetVersion] = useState(estimateVersionId);
  useEffect(() => {
    if (previousTargetVersion === estimateVersionId) return;
    setPreviousTargetVersion(estimateVersionId);
    updateDraft((latest) => latest.destination.confirmed
      ? { ...latest, destination: { ...latest.destination, confirmed: false } }
      : latest);
  }, [estimateVersionId, previousTargetVersion, updateDraft]);
  const saveLabel = {
    loading: "Chargement de la préparation…",
    saving: "Enregistrement…",
    pending: "Modifications à enregistrer…",
    error: "Préparation non enregistrée",
    saved: persistedRevision ? `Préparation enregistrée · révision ${persistedRevision}` : "Préparation à enregistrer",
  }[saveState];
  const readinessLabel = preparationConfirmed
    ? "Préparation confirmée."
    : "Sources vérifiées au lancement.";
  const locked = disabled || confirming || renewing || triaging || Boolean(draft?.provenance && draft.provenance.plan_set_id !== planSetId);
  const hasDraft = draft !== null;
  const saveUnlessPagesRefused = useCallback(async () => {
    const notice = refusedPagesNotice.current;
    if (notice) throw new TakeoffActionError({ status: 400, code: "TAKEOFF_PAGES_REFUSED", message: notice, retryable: false });
    const revision = await save();
    if (choiceScope) session?.rememberSelection({ scope: choiceScope, revision, choices: planChoices });
    return revision;
  }, [save, session, choiceScope, planChoices]);
  useEffect(() => {
    if (!hasDraft || !onRegisterSave) return;
    onRegisterSave(saveUnlessPagesRefused);
    return () => onRegisterSave(null);
  }, [hasDraft, onRegisterSave, saveUnlessPagesRefused]);

  const choosePlans = planChoice === "required";
  const availablePlans = useMemo(() => effective?.sources.filter((source) => source.active && source.kind === "plan") ?? [], [effective]);
  const chosen = useMemo(() => availablePlans.map((plan) => plan.document_id)
    .filter((id) => !relaunchPlans || relaunchPlans.currentIds.includes(id))
    .filter((id) => planChoices[id] ?? relaunchPlans?.defaultIds.includes(id) ?? false), [availablePlans, planChoices, relaunchPlans]);
  const emptyChoice = choosePlans && !chosen.length;
  const showDocumentChoices = !showOptions || step === 0;
  const offeredBriefPlans = briefConfirmation?.plans;
  const launchSources = useMemo(() => {
    if (!effective) return undefined;
    const ids = offeredBriefPlans
      ? new Set(offeredBriefPlans.filter(({ state }) => state === "not_analysed" || state === "unverified").map(({ id }) => id))
      : choosePlans ? new Set(chosen) : null;
    if (!ids) return effective.sources;
    return effective.sources.map((source) =>
      source.kind === "plan" && !ids.has(source.document_id) ? { ...source, active: false, selected_in_plan_set: source.active } : source);
  }, [effective, choosePlans, chosen, offeredBriefPlans]);
  const briefPlans = useMemo(() => {
    const active = new Set(launchSources?.filter((source) => source.active && source.kind === "plan").map((source) => source.document_id));
    return offeredBriefPlans?.filter(({ id }) => active.has(id)).map(({ id, version }) => ({ id, version })) ?? [];
  }, [offeredBriefPlans, launchSources]);
  const exceedsPlanLimit = (launchSources?.filter(source => source.active && source.kind === "plan").length ?? 0) > PLAN_SELECTION_LIMIT;
  const planCountInvalid = exceedsPlanLimit || Boolean(briefConfirmation && briefPlanCountIssue(briefPlans.length));
  // The plans the launch reads, as the seal compares them with a list approved from the plans (item-list-server.ts).
  const launchPlans = useMemo(() => JSON.stringify(launchSources?.filter((source) => source.active && source.kind === "plan")
    .map(plan => ({ document_id: plan.document_id, plan_set_id: plan.plan_set_id ?? null, content_hash: plan.content_hash,
      pages: plan.pages, scope_digest: effective && proposalPlanScopeDigest(effective.scope, plan) })) ?? []),
  [launchSources, effective]);
  // Read again whenever a list is applied or accepted from the page (useRefreshItemList: its key's third entry is the affaire).
  // Keyed on the member reading, as the item table is: the answer carries their personal templates and their right to
  // write, and the app's cache outlives a sign-in as another member in this browser. Keyed on the plans the launch reads,
  // with no previous answer kept: a list read for other plans or pages says nothing of these.
  const itemListRead = asPage && itemListOrder && Boolean(launchSources);
  // While typing, keep intermediate scopes out of the server action queue. Never authorize a
  // launch using the previous list. Initial loads and saved selections read immediately.
  const [settledPlans, setSettledPlans] = useState(launchPlans);
  const waitingForScope = itemListRead && saveState !== "saved" && settledPlans !== launchPlans;
  useEffect(() => {
    if (!waitingForScope && settledPlans !== launchPlans) setSettledPlans(launchPlans);
  }, [launchPlans, settledPlans, waitingForScope]);
  const { data: itemList, error: itemListError, isValidating: itemListReading, mutate: rereadItemList } = useSWR(
    itemListRead && !waitingForScope ? ["preparation-item-list", viewerKey, projectId, planSetId ?? "", launchPlans] : null,
    async ([, , project, , plans]) => unwrapTakeoffActionResult(await readPreparationItemListAction(project, JSON.parse(plans))),
    { revalidateOnFocus: false, shouldRetryOnError: false });
  // A list that the launch would not find holds it, and so does a list not read yet for these plans, being read again, or
  // that could not be read: only a list read for the plans shown and found lets the launch go.
  const method = preparationMethod(itemList, effective?.measurement_method, launchDisabled && launchWaiting?.itemList);
  const itemListMissing = itemList?.ready === false && !method.automatic;
  const itemListFailed = itemListRead && itemListError !== undefined && !itemListReading;
  const itemListUnsettled = itemListRead && (waitingForScope || itemList === undefined || itemListReading || itemListError !== undefined);
  const readiness = useMemo(() => effective && launchSources
    ? evaluateTakeoffPreparation({ ...effective, sources: launchSources,
      ...(method.needsConfirmation && { conventions: { ...effective.conventions, confirmed: false } }) }, { requireExplicitConfirmations: true })
    : null, [effective, launchSources, method.needsConfirmation]);
  const needsAnalysisDestination = analysisOnly && (asPage || !preparationConfirmed) && effective?.destination.kind === "estimate_review";
  const needsTargetDestination = !preparationConfirmed && !analysisOnly && effective?.destination.kind === "estimate_review"
    && Boolean(estimateVersionId) && effective.destination.estimate_version_id !== estimateVersionId;
  // Only a piece this launch reads holds it: a plan left out (another index retained, a plan not chosen) does not, but an
  // identical copy does, its pages added to the plan read for it (resolveDeducedPlanVersions).
  const launchById = new Map((launchSources ?? []).map((source) => [source.document_id, source]));
  const readsPages = (source: TakeoffPreparation["sources"][number]) => {
    if (source.active) return true;
    const kept = source.alternate_of ? launchById.get(source.alternate_of) : undefined;
    return Boolean(kept?.active && source.content_hash && kept.content_hash === source.content_hash);
  };
  const refusedPages = (launchSources ?? []).filter((source) => pageEntries[source.document_id] && readsPages(source));
  const refusedPageMessages = refusedPages.map((source) => `Pages de « ${source.document_name} » : ${pageEntries[source.document_id]!.message}`);
  const refusedPagesKey = refusedPageMessages.join("\n");
  useEffect(() => {
    refusedPagesNotice.current = refusedPagesKey ? `${refusedPagesKey.split("\n")[0]} Corrigez ou videz ce champ pour continuer.` : null;
  }, [refusedPagesKey]);
  const canLaunch = Boolean(readiness?.can_launch && refusedPages.length === 0 && !needsAnalysisDestination && !needsTargetDestination
    && previousTargetVersion === estimateVersionId && !locked && !launchDisabled && !emptyChoice && !planCountInvalid
    && saveState !== "error" && !stale && paymentReady && !ceiling.needsConfirmation && !itemListMissing && !itemListUnsettled);
  // « Confirmer sans lancer » (to measure by hand): the plans and answers the launch needs, without its payment, list or
  // destination, which a launch confirms again.
  const canConfirmForHand = Boolean(readiness?.can_launch && refusedPages.length === 0 && !locked && !emptyChoice && !planCountInvalid
    && saveState !== "error" && !stale);
  const blockerSteps = new Set<number>(readiness?.blockers.map(({ path }) => {
    const field = path.split(".")[0];
    if (field === "sources") return 0;
    if (field === "scope" || field === "objective") return 1;
    return field === "destination" ? 3 : 2;
  }));
  if (emptyChoice || planCountInvalid || refusedPages.length) blockerSteps.add(0);
  if (needsAnalysisDestination) blockerSteps.add(3);
  if (needsTargetDestination) blockerSteps.add(3);
  const firstIncomplete = STEPS.findIndex((_, index) => blockerSteps.has(index));
  function openStep(index: number) {
    setShowOptions(true);
    setStep(index);
  }
  function reopenSourceConfirmation(preparation: TakeoffPreparation): TakeoffPreparation {
    if (!preparation.sources.some((source) => source.confirmed)) return preparation;
    return { ...preparation, sources: preparation.sources.map((source) => source.confirmed ? { ...source, confirmed: false } : source) };
  }
  function updatePreparationDraft(next: TakeoffPreparation) {
    updateDraft((latest) => {
      const activeSources = new Map(latest.sources.filter((source) => source.active).map((source) => [source.document_id, source]));
      const retained = next.sources.filter((source) => source.active);
      const selectionChanged = retained.length !== activeSources.size || retained.some((source) => {
        const previous = activeSources.get(source.document_id);
        // A copy grouped into another plan in the dialog can still contribute its selected pages.
        return !previous || previous.source_version !== source.source_version || previous.revision !== source.revision
          || String(previous.pages_before_deduplication ?? previous.pages) !== String(source.pages_before_deduplication ?? source.pages);
      });
      return selectionChanged ? reopenSourceConfirmation(next) : next;
    });
  }
  async function launch() {
    if (!canLaunch) return;
    setConfirming(true);
    setLaunchStep("Vérification des réglages et des plans…");
    onBusyChange?.(true);
    setLaunchError(null);
    setSelectionNotice(null);
    try {
      if (asPage && !await payment.checkProfilePlan()) {
        if (!briefConfirmation) await refreshExecution();
        reloadPayment(false);
        setSelectionNotice("Vérifiez les réglages IA actualisés avant de relancer. Aucun métré n’a été lancé.");
        return;
      }
      if (briefConfirmation && effective?.objective) {
        setLaunchStep("Enregistrement de la préparation…");
        const revision = await saveOptions();
        if (revision === null) throw new Error("Préparation non enregistrée.");
        setLaunchStep("Confirmation du brief et de la préparation…");
        await briefConfirmation.onLaunch(revision, effective.objective, briefPlans, payerNotice?.digest ?? null, briefPaymentChoice);
        return;
      }
      if (!onLaunch) return;
      if (relaunchPlans && onRefreshRelaunchPlans) {
        const latest = await onRefreshRelaunchPlans();
        const missing = chosen.filter((id) => !latest.currentIds.includes(id));
        const readSince = chosen.filter((id) => {
          const state = latest.states[id];
          return planChoices[id] !== true && state !== relaunchPlans.states[id] && (state === "analysed" || state === "in_progress");
        });
        const removed = [...missing, ...readSince];
        const addedByRefresh = latest.defaultIds.filter((id) => !relaunchPlans.defaultIds.includes(id) && !chosen.includes(id));
        if (removed.length || addedByRefresh.length) {
          setPlanChoices((current) => ({ ...current, ...Object.fromEntries([...removed, ...addedByRefresh].map((id) => [id, false])) }));
        }
        if (removed.length) {
          await reload("if-saved");
          updateDraft(reopenSourceConfirmation);
          setSelectionNotice(readSince.length
            ? "La sélection a été actualisée. Les plans lus ou en cours de lecture depuis l’ouverture ont été décochés. Vérifiez les plans avant de relancer."
            : "La sélection a été actualisée. Les plans devenus indisponibles ont été décochés. Vérifiez les plans avant de relancer.");
          return;
        }
      }
      const choice = ceiling.choice ?? (!support?.chatGpt ? payment.explicitChoice : undefined);
      setLaunchStep("Confirmation de la préparation…");
      const confirmed = await confirm(choosePlans ? chosen : undefined, choice, { combineIdenticalPlans: !asPage });
      if (confirmed === null) {
        if (asPage) setRefusals((count) => count + 1);
        else openStep(0);
        return;
      }
      if (isRelaunch && (confirmed.planFileIds.length !== chosen.length || chosen.some((id) => !confirmed.planFileIds.includes(id)))) {
        setLaunchError("Les plans retenus ont changé pendant la confirmation. Vérifiez la sélection avant de relancer.");
        return;
      }
      setLaunchStep("Vérification des prérequis du métré…");
      if (choice) await onLaunch(confirmed.revision, confirmed.planFileCount, choosePlans ? confirmed.planFileIds : undefined, choice);
      else if (choosePlans) await onLaunch(confirmed.revision, confirmed.planFileCount, confirmed.planFileIds);
      else await onLaunch(confirmed.revision, confirmed.planFileCount);
    } catch (cause) {
      if (cause instanceof TakeoffActionError && cause.code === "TAKEOFF_CHATGPT_SELECTION_CHANGED") payment.reload();
      setPaymentStale(cause instanceof TakeoffActionError && cause.reloadSettings);
      setLaunchError(cause instanceof TakeoffActionError ? cause.message : "Impossible de confirmer le lancement. Vos réponses sont conservées.");
    } finally { setLaunchStep(null); setConfirming(false); onBusyChange?.(false); }
  }

  async function confirmForHandMeasure() {
    if (!canConfirmForHand) return;
    setConfirming(true);
    onBusyChange?.(true);
    setLaunchError(null);
    setSelectionNotice(null);
    try {
      const confirmed = await confirmForHand(choosePlans ? chosen : undefined, { combineIdenticalPlans: !asPage });
      if (confirmed === null) {
        if (asPage) setRefusals((count) => count + 1);
        else openStep(0);
        return;
      }
      setHandConfirmations((count) => count + 1);
    } catch (cause) {
      setLaunchError(cause instanceof TakeoffActionError ? cause.message
        : "Impossible de confirmer les plans. Vos réponses sont conservées.");
    } finally { setConfirming(false); onBusyChange?.(false); }
  }

  async function prepareNewAnalysis() {
    if (locked || !record?.confirmedAt) return;
    setRenewing(true);
    onBusyChange?.(true);
    setLaunchError(null);
    try {
      updateDraft((latest) => ({ ...reopenSourceConfirmation(latest), objective_confirmed: false,
        scope: { ...latest.scope, confirmed: false }, conventions: { ...latest.conventions, confirmed: false },
        destination: { ...latest.destination, confirmed: false } }));
      setRenewedRevision(await renew());
      ceiling.reset();
    } catch (cause) {
      setLaunchError(cause instanceof TakeoffActionError ? cause.message : "Impossible d'ouvrir une nouvelle préparation. Vos réponses sont conservées.");
    } finally { setRenewing(false); onBusyChange?.(false); }
  }

  // The steps read nothing on their own: what they show besides the draft is loaded with it (TI-720).
  if (!draft || !effective || !support) return <div className="space-y-4 py-4" role="status">
    <p className="text-sm text-muted-foreground">{error ?? "Chargement de la préparation…"}</p>
    {error && <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>Réessayer le chargement</Button>}
  </div>;
  const displayedSources = launchSources ?? effective.sources;
  const reviewedAt = briefConfirmation ? briefConfirmation.reviewedAt : record?.briefUpdatedAt;
  const selectedPlanCount = displayedSources.filter((source) => source.active && source.kind === "plan").length;

  const paymentSummary = !keyPayment && !payment.hasExplicitSelection && !payment.choice && <p className="text-sm text-muted-foreground">
      {support.chatGpt ? `${support.chatGpt.model} · Effort ${support.chatGpt.reasoningEffort ? CHATGPT_REASONING_EFFORT_LABELS[support.chatGpt.reasoningEffort].toLocaleLowerCase("fr") : "par défaut"}.` : "Connectez votre forfait ChatGPT et choisissez un modèle dans Mon profil pour lancer le métré."}{" "}
      <Link href="/dashboard/profile#section-abonnement-chatgpt" target="_blank" rel="noopener noreferrer" className="underline">Gérer mon forfait ChatGPT<span className="sr-only"> (nouvel onglet)</span></Link>
    </p>;
  const describeRelaunchPlan = (id: string) => {
    if (!relaunchPlans) return null;
    const state = relaunchPlans.states[id] ?? "not_analysed";
    const stop = relaunchPlans.stops[id];
    return `${PLAN_STATE_LABELS[state]}${relaunchPlans.readThrough[id] ? ` · sous le nom « ${relaunchPlans.readThrough[id]} »` : ""}${
      !relaunchPlans.currentIds.includes(id) ? (relaunchPlans.unavailable[id] === "removed" ? " · Retiré du dossier" : " · Copie de travail manquante")
        : stop === "before_start" && state === "not_analysed" ? " · Arrêté avant le démarrage"
          : stop === "interrupted" && state === "failed" ? " · Lecture arrêtée" : ""}`;
  };
  function choosePlan(id: string, checked: boolean) {
    setPlanChoices((current) => ({ ...current, [id]: checked }));
    updateDraft(reopenSourceConfirmation);
  }
  const planSelection = choosePlans && <fieldset disabled={locked} className="space-y-2">
      <legend className="text-sm font-medium">{isRelaunch ? "Plans à relancer" : "Plans à analyser"}</legend>
      {availablePlans.map((plan) => {
        const id = plan.document_id;
        const unavailable = Boolean(relaunchPlans && !relaunchPlans.currentIds.includes(id));
        return (
          <label key={id} className="flex flex-wrap items-center gap-x-2 py-1 text-sm">
            <span className="flex min-w-0 items-start gap-2">
              <input type="checkbox" className="mt-1 shrink-0" checked={chosen.includes(id)} disabled={unavailable} onChange={(event) => choosePlan(id, event.target.checked)} />
              <span className="wrap-anywhere">{plan.document_name}</span>
            </span>
            {relaunchPlans && <span className="text-xs text-muted-foreground">{describeRelaunchPlan(id)}</span>}
          </label>
        );
      })}
    </fieldset>;
  const assistance = (onGoTo: (place: TakeoffAssistancePlace) => void) => <TakeoffPreparationAssistance projectId={projectId} draft={draft} onChange={updatePreparationDraft}
    save={saveOptions} disabled={locked} onGoTo={onGoTo} onOrderQuestions={setOrderedQuestionIds} />;
  const profiles = <TakeoffPreparationProfiles draft={draft} onChange={updateDraft} profiles={support.profiles}
    loadError={support.profilesError} onSaved={addProfile} />;
  const triage = (compact: boolean) => <TakeoffPageTriage projectId={projectId} draft={draft} availability={support.pageTriage} onChange={updatePreparationDraft}
    selectedIds={compact ? new Set(displayedSources.filter(s => s.active).map(s => s.document_id)) : undefined}
    save={saveOptions} adopt={adopt} disabled={locked || saveState === "error" || (compact && refusedPages.length > 0)} compact={compact}
    onBusyChange={(busy) => { setTriaging(busy); onBusyChange?.(busy); }} />;
  const renderStep = (index: number) => <fieldset disabled={locked} className="min-w-0 space-y-4 disabled:opacity-70">
    <legend className="sr-only">{STEPS[index]}</legend>
    {(index === 0 || !showOptions) && documentControls}
    {index === 3 && destinationControls}
    {showOptions && index === 3 && draft.destination.kind === "estimate_review" && estimateVersionId && draft.destination.estimate_version_id !== estimateVersionId &&
      <div className="space-y-2 rounded-control border border-border bg-surface-subtle p-4">
        <p className="text-sm text-muted-foreground">{DESTINATION_MISMATCH}</p>
        <Button type="button" variant="outline" size="sm" onClick={() => updateDraft({ ...draft, destination: { ...draft.destination, estimate_version_id: estimateVersionId, confirmed: false } })}>Utiliser la version cible sélectionnée</Button>
      </div>}
    <TakeoffPreparationFields showOptions={showOptions}
      estimateVersionId={estimateVersionId} analysisOnly={analysisOnly} draft={draft} effectiveSources={displayedSources}
      onChange={updatePreparationDraft} step={index} projectId={projectId} availableSources={availableSources} orderedQuestionIds={orderedQuestionIds}
      pageEntries={pageEntries} onPageEntry={reportPageEntry} />
    {index === 1 && profiles}
    {index === 0 && triage(false)}
  </fieldset>;

  const pagesNotice = <TakeoffLaunchPagesNotice versionId={draft.destination.estimate_version_id ?? estimateVersionId}
    sources={isRelaunch ? launchSources ?? [] : effective.sources} />;
  const reservations = readiness && readiness.reservations.length > 0 && <div className="text-sm"><p className="font-medium">Réserves conservées</p><ul className="mt-1 list-disc pl-4">{readiness.reservations.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}</ul></div>;
  const statusNotices = <>
    {launchNotice && <p role="status" className="text-sm text-muted-foreground">{launchNotice}</p>}
    {selectionNotice && <p role="status" className="text-sm text-muted-foreground">{selectionNotice}</p>}
  </>;
  const reloadPayment = (live = true) => {
    setPaymentStale(false);
    setLaunchError(null);
    setQuotedPayment(undefined);
    briefConfirmation?.onReload();
    onReloadPaymentSettings?.();
    payment.reload({ live });
  };
  const paymentProps = { settings: payment, disabled: locked, stale: Boolean(stale || paymentQuote?.error),
    onChange: onPaymentSettingsChange, onReload: reloadPayment };
  const paymentShown = !launchDisabled && (!briefConfirmation || briefNotice);
  const briefPayer = !launchDisabled && briefConfirmation && <p role={paymentQuote?.error ? "alert" : "status"} className="text-sm text-muted-foreground">
    {paymentQuote?.error ?? payerNotice?.message ?? (briefPaymentChoice ? "Lecture de la mention de paiement…" : "Une personne habilitée pourra prendre en charge le métré avec son forfait.")}
  </p>;
  const review = <div className="space-y-4">
    {pagesNotice}
    {readiness && <div className="space-y-4" aria-live="polite">
      {firstIncomplete >= 0 ? <Alert variant="warning"><AlertDescription>
        <ul className="list-disc space-y-1 pl-4 text-sm">
          {refusedPageMessages.map((message) => <li key={message}>{message}</li>)}
          {readiness.blockers.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}
        </ul>
        <Button type="button" variant="outline" size="sm" className="mt-4"
          disabled={locked} onClick={() => openStep(firstIncomplete)}>Compléter le cadrage</Button>
      </AlertDescription></Alert> : <Alert variant={readiness.reservations.length ? "warning" : preparationConfirmed ? "success" : "info"}><AlertDescription>{readinessLabel}</AlertDescription></Alert>}
      {record?.confirmedAt && !briefConfirmation && <div className="space-y-1 rounded-control border border-border p-4"><Button type="button" variant="outline" size="sm" disabled={locked || saveState === "saving"} onClick={() => void prepareNewAnalysis()}>Préparer une nouvelle analyse</Button><p className="text-xs text-muted-foreground">Conserve vos réponses.</p></div>}
      {renewedRevision !== null && persistedRevision === renewedRevision && !preparationConfirmed && <p role="status" className="text-sm text-muted-foreground">Nouvelle préparation enregistrée.</p>}
      {reservations}
    </div>}
    {statusNotices}
    {!asPage && exceedsPlanLimit && <p role="alert">{planSelectionMessage}</p>}
    {isRelaunch && emptyChoice && <p role="status" className="text-sm text-muted-foreground">
      {availablePlans.length ? "Cochez au moins un plan à relancer." : "Aucun plan actif dans ce jeu de plans."}
    </p>}
    {paymentShown && <div className="space-y-4"><TakeoffPaymentFields {...paymentProps} onReload={() => reloadPayment()} /></div>}
    {briefPayer}
  </div>;
  const errorNotice = (error || launchError) && <Alert variant="danger"><AlertDescription>
    {error ?? launchError}
    {!paymentStale && <>
      <Button type="button" variant="link" size="sm" className="mt-2 block underline" onClick={() => { setLaunchError(null); void reload(); }}>
        Reprendre la dernière préparation
      </Button>
      <span className="mt-1 block text-xs">La reprise remplace les réponses affichées par la dernière révision enregistrée.</span>
    </>}
  </AlertDescription></Alert>;
  const launchLabel = renewing ? "Nouvelle préparation…" : confirming ? (asPage ? "Lancement…" : "Confirmation et lancement…")
    : isRelaunch ? `Relancer ${chosen.length} plan${chosen.length > 1 ? "s" : ""}${asPage && (!paymentReady || stale || !payment.value.source)
      ? "" : keyPayment ? " avec ma clé API" : " avec mon forfait"}`
    : asPage ? "Lancer le métré" : "Confirmer et lancer le métré";
  const launchButton = <Button type="button" disabled={!canLaunch} onClick={() => void launch()}>{launchLabel}</Button>;
  const relaunchWithoutCopy = relaunchPlans?.withoutCopy.length ? <Alert variant="warning"><AlertDescription>
    <TakeoffReasonText message={describeTakeoffRelaunchChoice({ withoutCopy: relaunchPlans.withoutCopy, remaining: [] })} />
  </AlertDescription></Alert> : null;
  const changedSources = record && record.changedSourceIds.length > 0 && <Alert variant="warning"><AlertDescription>Des documents ont changé depuis la dernière préparation. Vérifiez les sources concernées{asPage ? "" : " et les confirmations rouvertes"} ; les analyses précédentes sont conservées.</AlertDescription></Alert>;
  const legacyNotice = draft.provenance?.converted_from_legacy && <p className="text-sm text-muted-foreground">Préparation précédente adaptée à l’analyse détaillée. Vérifiez les sources et le périmètre avant le lancement.</p>;

  if (asPage) {
    // Until the brief can offer plans, assess the draft for the badge. Only offered plans can authorize a launch.
    const briefPlanIssue = briefConfirmation ? briefPlanCountIssue(offeredBriefPlans === undefined ? selectedPlanCount : briefPlans.length)
      : exceedsPlanLimit ? planSelectionMessage : null;
    const extraMissing: TakeoffPageMissing[] = [
      ...(emptyChoice ? [{ key: "plans-choice", target: "plans" as const, message: !availablePlans.length ? "Aucun plan actif dans ce jeu de plans."
        : isRelaunch ? "Retenez au moins un plan à relancer." : "Retenez au moins un plan à lire." }] : []),
      ...(briefPlanIssue ? [{ key: "brief-plans", target: "plans" as const, message: briefPlanIssue }] : []),
      ...(needsAnalysisDestination ? [{ key: "analysis-destination", target: "destination" as const, message: "Cette préparation visait une version de devis : choisissez « Analyser sans devis »." }] : []),
      ...(needsTargetDestination ? [{ key: "target-destination", target: "destination" as const, message: "Associez la destination du métré à la version cible sélectionnée." }] : []),
      ...(itemListMissing ? [{ key: "postes", target: "postes" as const, message: "Choisissez les postes à mesurer." }] : []),
      ...(itemListFailed ? [{ key: "postes-read", target: "launch" as const, message: "Relisez la liste des postes." }] : []),
      ...refusedPages.map((source, index) => ({ key: `pages-${source.document_id}`, documentId: source.document_id, target: "pages" as const, message: refusedPageMessages[index]! })),
    ];
    const itemListFailure = itemListFailed && <Alert variant="danger"><AlertDescription>
      {itemListError instanceof TakeoffActionError ? itemListError.message : "La liste des postes n’a pas pu être lue."}
      <Button type="button" variant="link" size="sm" className="mt-2 block underline" onClick={() => void rereadItemList()}>
        Relire la liste des postes
      </Button>
    </AlertDescription></Alert>;
    const payer = !stale && (ceiling.field
      ? <>
        <TakeoffPreparationCeiling field={ceiling.field} disabled={locked} onChange={onPaymentSettingsChange} />
        {briefPaymentChoice && !payerNotice && briefPayer}
      </>
      : (!briefNotice || (payment.ready && (!paymentReady || !payment.hasExplicitSelection))) && briefPayer);
    const recovery = launchDisabled ? launchRecovery : null;
    return <TakeoffPreparationPage projectId={projectId} draft={draft} sources={displayedSources} availableSources={availableSources}
      onChange={updatePreparationDraft} locked={locked} analysisOnly={analysisOnly} estimateVersionId={estimateVersionId} orderedQuestionIds={orderedQuestionIds}
      savedAreas={record?.revision ? record.draft.scope.plan_areas ?? [] : []}
      saveState={saveState === "saved" && !persistedRevision ? "pending" : saveState} briefPlans={briefConfirmation?.plans}
      unsaved={saveState === "saved" && !persistedRevision} onSaveNow={() => void saveOptions().catch(() => undefined)}
      documentControls={documentControls} destinationControls={destinationControls}
      planChoice={choosePlans ? { relaunch: isRelaunch, states: relaunchPlans?.states, planIds: availablePlans.map((plan) => plan.document_id), chosen, describe: describeRelaunchPlan,
        unavailable: (id) => Boolean(relaunchPlans && !relaunchPlans.currentIds.includes(id)),
        onChoose: (ids, checked) => {
          setPlanChoices(current => ({ ...current, ...Object.fromEntries(ids.map(id => [id, checked])) }));
          updateDraft(reopenSourceConfirmation);
        },
        restoreChoices: () => { setPlanChoices(planChoices); updateDraft(reopenSourceConfirmation); },
      } : undefined}
      blockers={readiness?.blockers ?? []} extraMissing={extraMissing} pageEntries={pageEntries} onPageEntry={reportPageEntry}
      launchDisabled={launchDisabled} refusals={refusals}
      itemList={itemList} itemListExpected={itemListOrder} planSetId={planSetId}
      paymentReady={paymentReady && !stale && !ceiling.needsConfirmation}
      ceilingConfirmation={ceiling.needsConfirmation ? { invalid: !paymentReady || Boolean(stale), confirm: ceiling.confirm } : undefined}
      plansNotices={<>{relaunchWithoutCopy}{changedSources}{legacyNotice}</>}
      documentFraming={draft.scope.instruction && record && reviewedAt ? {
          projectId, draft, sources: displayedSources, sourceFingerprint: record.sourceFingerprint, briefUpdatedAt: reviewedAt,
          disabled: locked || refusedPages.length > 0, save: saveOptions, onChange: next => {
            if (!choosePlans) {
              updatePreparationDraft(next);
              return next;
            }
            // A relaunch has its own selection. Keep those plans available for future launches.
            const removed = new Set(next.sources.filter(s => s.kind === "plan" && !s.active && chosen.includes(s.document_id))
              .map(s => s.document_id));
            if (removed.size) setPlanChoices(current => ({ ...current, ...Object.fromEntries([...removed].map(id => [id, false])) }));
            const updated = { ...next, sources: next.sources.map((s, index) =>
              removed.has(s.document_id) ? { ...draft.sources[index], confirmed: false } : s) };
            updatePreparationDraft(updated);
            return updated;
          },
        } : undefined}
      assistance={assistance} profiles={profiles} triage={triage(true)} triageDisabled={locked || saveState === "error"}
      aiSettings={preparationAiRow({ ...paymentProps, notice: payer, ceiling: ceiling.field })}
      newAnalysis={record?.confirmedAt && !briefConfirmation ? <div className="space-y-1">
        <Button type="button" variant="outline" size="sm" disabled={locked || saveState === "saving"} onClick={() => void prepareNewAnalysis()}>Préparer une nouvelle analyse</Button>
        <p className="text-xs text-muted-foreground">Conserve vos réponses.</p>
      </div> : renewedRevision !== null && persistedRevision === renewedRevision && !preparationConfirmed
        ? <p role="status" className="text-sm text-muted-foreground">Nouvelle préparation enregistrée.</p> : null}
      launch={{
        button: recovery ? null : <>{launchStep && <p role="status" className="mb-2 text-sm text-muted-foreground">{launchStep}</p>}{launchButton}</>,
        // A save clears confirmation. Saving the item list can also unlock manual measurement.
        byHand: <TakeoffPreparationHandAnalysis projectId={projectId} sources={displayedSources}
          refreshKey={`${handConfirmations}:${itemList?.revision ?? ""}:${record?.revision ?? ""}:${record?.confirmedAt ?? ""}`}
          // The brief's launch confirms its own plans: « Confirmer sans lancer » is offered on the plan set's page only.
          confirmation={briefConfirmation ? undefined
            : { disabled: !canConfirmForHand, busy: confirming, run: confirmForHandMeasure }} />,
        destination: !analysisOnly && destinationSummary ? <p>Devis lié : {destinationSummary}</p> : null,
        recovery,
        // A held launch's notice is said above the steps, from every step; the others stay beside the button.
        notices: <>{pagesNotice}{launchDisabled ? selectionNotice && <p role="status" className="text-sm text-muted-foreground">{selectionNotice}</p> : statusNotices}{reservations}</>,
        held: launchDisabled ? launchNotice : null,
        waiting: launchWaiting,
        errors: <>{errorNotice}{itemListFailure}</>,
      }} />;
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      {step === 3 && <p className="text-sm font-medium">{keyPayment ? "Analyse détaillée avec votre clé API OpenAI" : "Analyse détaillée avec votre forfait ChatGPT"}</p>}
      <Button type="button" variant="outline" size="sm" className="ml-auto" disabled={locked} aria-expanded={showOptions} onClick={() => {
        if (showOptions) {
          setShowOptions(false);
          setStep(3);
        } else openStep(firstIncomplete < 0 ? 3 : firstIncomplete);
      }}>Options du métré</Button>
    </div>
    {step === 3 && paymentSummary}
    {showDocumentChoices && relaunchWithoutCopy}
    {showDocumentChoices && planSelection}
    {legacyNotice}
    {showOptions && <nav aria-label="Étapes de préparation du métré" className="grid grid-cols-2 gap-1 sm:grid-cols-4">
      {STEPS.map((label, index) => <Button key={label} type="button" variant="ghost" disabled={locked} aria-current={step === index ? "step" : undefined}
        aria-label={`${index + 1}. ${label}`} aria-describedby={`${stepsId}-${index}`}
        className={`block h-auto whitespace-normal rounded-control px-2 py-2 text-left text-xs ${step === index ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-surface-subtle"}`} onClick={() => setStep(index)}>
        <span className="mr-1">{index + 1}.</span>{label}
        <span id={`${stepsId}-${index}`} className={`block ${blockerSteps.has(index) ? "text-warning" : "text-success"}`}>{blockerSteps.has(index) ? "À compléter" : "Prêt"}</span>
      </Button>)}
    </nav>}
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs" aria-live="polite">
      {step === 1 && <span className="text-muted-foreground">{selectedPlanCount === 0 ? "Aucun plan sélectionné" : selectedPlanCount === 1 ? "1 plan sélectionné" : `${selectedPlanCount} plans sélectionnés`}</span>}
      <span className={saveState === "error" ? "text-danger" : "text-muted-foreground"}>{saveLabel}</span>
      {showOptions && <Button type="button" disabled={locked || saveState === "saving"} variant="link" size="sm" className="text-xs underline" onClick={() => void saveOptions().catch(() => undefined)}>Enregistrer maintenant</Button>}
    </div>
    {errorNotice}
    {changedSources}
    {/* Keep the proposal and its question ordering active while navigating the steps. */}
    {renderStep(step)}
    {showOptions && <div hidden={step !== 1}>{assistance((place) => setStep(DIALOG_STEP_OF[place]))}</div>}
    {step === 3 && review}
    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
      {showOptions && <Button type="button" variant="outline" disabled={locked || step === 0} onClick={() => setStep((value) => value - 1)}>Retour</Button>}
      {step < 3 ? <Button type="button" disabled={locked} onClick={() => setStep((value) => value + 1)}>Continuer</Button> : launchButton}
    </div>
  </div>;
}
