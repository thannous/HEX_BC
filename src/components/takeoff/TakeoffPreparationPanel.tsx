"use client";

import { CHATGPT_REASONING_EFFORT_LABELS } from "@/lib/ai/chatgpt-model-preferences";
import { TakeoffActionError } from "@/lib/takeoff/action-result";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";

import Link from "next/link";

import { readAffaireBriefChoices } from "@/app/dashboard/affaires/_actions/intake";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { TakeoffPreparationFields } from "@/components/takeoff/TakeoffPreparationFields";
import { useTakeoffPreparation } from "@/components/takeoff/useTakeoffPreparation";
import { TakeoffPreparationProfiles } from "@/components/takeoff/TakeoffPreparationProfiles";
import { TakeoffPreparationAssistance } from "@/components/takeoff/TakeoffPreparationAssistance";
import { TakeoffPageTriage } from "@/components/takeoff/TakeoffPageTriage";
import { TakeoffLaunchPagesNotice } from "@/components/takeoff/review/TakeoffPagesAlreadyInEstimate";
import { evaluateTakeoffPreparation, type TakeoffObjective } from "@/lib/takeoff/preparation";
import type { BriefPlanOption, BriefPlanSelection } from "@/lib/takeoff/brief-plan-choice";
import { resolveDeducedPlanVersions, restorePlanSetOptions } from "@/lib/takeoff/preparation-from-dossier";
import { describeTakeoffRelaunchChoice } from "@/lib/takeoff/launch-request";
import type { RelaunchPlanChoice, RelaunchPlanState } from "@/lib/takeoff/relaunch-plan-choice-server";
import { describeTakeoffRequestUnitState } from "@/lib/takeoff/request-activity";
import type { TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import { TakeoffPaymentFields } from "./TakeoffPaymentFields";
import { useTakeoffPaymentSettings } from "./useTakeoffPaymentSettings";

const STEPS = ["Mes documents", "Ce que je veux mesurer", "Points à préciser", "Vérifier et lancer"];
const SECTIONS = ["Documents", "Mesures et périmètre", "Conventions et échelle", "Revue et lancement"];
const PLAN_STATE_LABELS: Record<RelaunchPlanState, string> = {
  analysed: describeTakeoffRequestUnitState({ state: "succeeded", retryAt: null }, null),
  in_progress: describeTakeoffRequestUnitState({ state: "running", retryAt: null }, null),
  failed: describeTakeoffRequestUnitState({ state: "failed", retryAt: null }, null),
  not_analysed: "Non lu",
};

type BriefConfirmation = {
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
  /** The analysis has no version until its send: the destination is the analysis and its review only. */
  analysisOnly?: boolean;
} & (
  | { onLaunch: (revision: number, planFileCount: number, planIds?: string[], paymentChoice?: TakeoffPaymentChoice) => Promise<void>; briefConfirmation?: never }
  | { briefConfirmation: BriefConfirmation; onLaunch?: never }
);

export function TakeoffPreparationPanel(props: TakeoffPreparationPanelProps) {
  const user = useOptionalUserContext();
  return <TakeoffPreparationPanelContent key={`${user?.tenantId ?? "unknown"}:${user?.profile?.id ?? "unknown"}:${props.projectId}`} {...props} />;
}

function TakeoffPreparationPanelContent({ projectId, asPage = false, planSetId, estimateVersionId, documentControls, destinationControls, onLaunch, briefConfirmation, onBusyChange, onRegisterSave, planChoice, relaunchPlans, onRefreshRelaunchPlans, paymentSettingsStale, explicitPaymentRequired, onReloadPaymentSettings, onPaymentSettingsChange, launchDisabled = false, launchNotice = null, analysisOnly = false, disabled = false }: TakeoffPreparationPanelProps) {
  const stepsId = useId();
  const { record, support, draft, updateDraft, saveState, error, save, saveOptions, renew, reload, confirm, adopt, addProfile } = useTakeoffPreparation(projectId, planSetId);
  const [planChoices, setPlanChoices] = useState<Record<string, boolean>>({});
  const [triaging, setTriaging] = useState(false);
  const [step, setStep] = useState(3);
  const [showOptions, setShowOptions] = useState(false);
  const [orderedQuestionIds, setOrderedQuestionIds] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const [renewedRevision, setRenewedRevision] = useState<number | null>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [selectionNotice, setSelectionNotice] = useState<string | null>(null);
  const [paymentStale, setPaymentStale] = useState(false);
  const briefNotice = briefConfirmation?.notice;
  const payment = useTakeoffPaymentSettings(projectId, launchDisabled || (briefConfirmation && !briefNotice) ? null : "preparation", explicitPaymentRequired);
  const briefPaymentChoice = briefNotice ? payment.choice : undefined;
  const [quotedPayment, setQuotedPayment] = useState<{ choice: TakeoffPaymentChoice; notice?: BriefConfirmation["notice"]; error?: string }>();
  const paymentQuote = quotedPayment?.choice === briefPaymentChoice ? quotedPayment : undefined;
  const payerNotice = briefPaymentChoice ? paymentQuote?.notice : briefNotice;
  useEffect(() => {
    if (!briefPaymentChoice) return;
    let active = true;
    const fail = (message: string) => {
      if (active) setQuotedPayment({ choice: briefPaymentChoice, error: message });
    };
    void readAffaireBriefChoices({ projectId, paymentChoice: briefPaymentChoice }).then((result) => {
      if (!active) return;
      if ("plans" in result && result.notice) setQuotedPayment({ choice: briefPaymentChoice, notice: result.notice });
      else fail("message" in result ? result.message : "La mention de paiement a changé. Rechargez les réglages.");
    }, () => fail("Impossible de lire la mention de paiement."));
    return () => { active = false; };
  }, [briefPaymentChoice, projectId]);
  const stale = paymentStale || paymentSettingsStale;
  const keyPayment = payment.value.source === "personal_api_key";
  const paymentReady = payment.ready && (!briefPaymentChoice || Boolean(payerNotice));
  const availableSources = useMemo(() => record?.availableSources ?? [], [record?.availableSources]);
  const isRelaunch = relaunchPlans !== undefined;
  const effective = useMemo(() => {
    if (!draft?.provenance) return draft;
    return resolveDeducedPlanVersions(isRelaunch ? restorePlanSetOptions(structuredClone(draft)) : draft,
      { combineIdenticalPlans: !asPage });
  }, [draft, isRelaunch, asPage]);

  const persistedRevision = saveState === "saved" && !record?.needsSave ? record?.revision : null;
  const preparationConfirmed = Boolean(persistedRevision && record?.confirmedAt);
  const saveLabel = {
    loading: "Chargement de la préparation…",
    saving: "Enregistrement…",
    pending: "Modifications à enregistrer…",
    error: "Préparation non enregistrée",
    saved: persistedRevision ? `Préparation enregistrée · révision ${persistedRevision}` : "Préparation à enregistrer",
  }[saveState];
  const readinessLabel = preparationConfirmed
    ? "Préparation confirmée. Les résultats resteront à vérifier."
    : "Les sources seront vérifiées au lancement. Les résultats resteront à vérifier.";
  const locked = disabled || confirming || renewing || triaging || Boolean(draft?.provenance && draft.provenance.plan_set_id !== planSetId);
  const hasDraft = draft !== null;
  useEffect(() => {
    if (!hasDraft || !onRegisterSave) return;
    onRegisterSave(save);
    return () => onRegisterSave(null);
  }, [hasDraft, onRegisterSave, save]);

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
      source.kind === "plan" && !ids.has(source.document_id) ? { ...source, active: false } : source);
  }, [effective, choosePlans, chosen, offeredBriefPlans]);
  const briefPlans = useMemo(() => {
    const active = new Set(launchSources?.filter((source) => source.active && source.kind === "plan").map((source) => source.document_id));
    return offeredBriefPlans?.filter(({ id }) => active.has(id)).map(({ id, version }) => ({ id, version })) ?? [];
  }, [offeredBriefPlans, launchSources]);
  const briefPlanCountInvalid = Boolean(briefConfirmation && (!briefPlans.length || briefPlans.length > 20));
  const readiness = useMemo(() => effective && launchSources && evaluateTakeoffPreparation({ ...effective, sources: launchSources }, { requireExplicitConfirmations: asPage }),
    [effective, launchSources, asPage]);
  const needsAnalysisDestination = asPage && analysisOnly && effective?.destination.kind === "estimate_review";
  const canLaunch = Boolean(readiness?.can_launch && !needsAnalysisDestination && !locked && !launchDisabled && !emptyChoice && !briefPlanCountInvalid
    && saveState !== "error" && !stale && paymentReady);
  const blockerSteps = new Set<number>(readiness?.blockers.map(({ path }) => {
    const field = path.split(".")[0];
    if (field === "sources") return 0;
    if (field === "scope" || field === "objective") return 1;
    return field === "destination" ? 3 : 2;
  }));
  if (emptyChoice || briefPlanCountInvalid) blockerSteps.add(0);
  if (needsAnalysisDestination) blockerSteps.add(3);
  const firstIncomplete = STEPS.findIndex((_, index) => blockerSteps.has(index));
  function openStep(index: number) {
    if (asPage) {
      const heading = document.getElementById(`${stepsId}-section-${index}`);
      heading?.scrollIntoView?.({ block: "start" });
      heading?.focus({ preventScroll: true });
      return;
    }
    setShowOptions(true);
    setStep(index);
  }
  async function launch() {
    if (!canLaunch) return;
    setConfirming(true);
    onBusyChange?.(true);
    setLaunchError(null);
    setSelectionNotice(null);
    try {
      if (briefConfirmation && effective?.objective) {
        const revision = await saveOptions();
        if (revision === null) throw new Error("Préparation non enregistrée.");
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
          setSelectionNotice(readSince.length
            ? "La sélection a été actualisée. Les plans lus ou en cours de lecture depuis l’ouverture ont été décochés. Vérifiez les plans avant de relancer."
            : "La sélection a été actualisée. Les plans devenus indisponibles ont été décochés. Vérifiez les plans avant de relancer.");
          return;
        }
      }
      const choice = payment.choice ?? (!support?.chatGpt ? payment.explicitChoice : undefined);
      const confirmed = await confirm(choosePlans ? chosen : undefined, choice, asPage);
      if (confirmed === null) {
        openStep(0);
        return;
      }
      if (isRelaunch && (confirmed.planFileIds.length !== chosen.length || chosen.some((id) => !confirmed.planFileIds.includes(id)))) {
        setLaunchError("Les plans retenus ont changé pendant la confirmation. Vérifiez la sélection avant de relancer.");
        return;
      }
      if (choice) await onLaunch(confirmed.revision, confirmed.planFileCount, choosePlans ? confirmed.planFileIds : undefined, choice);
      else if (choosePlans) await onLaunch(confirmed.revision, confirmed.planFileCount, confirmed.planFileIds);
      else await onLaunch(confirmed.revision, confirmed.planFileCount);
    } catch (cause) {
      if (cause instanceof TakeoffActionError && cause.code === "TAKEOFF_CHATGPT_SELECTION_CHANGED") payment.reload();
      setPaymentStale(cause instanceof TakeoffActionError && cause.reloadSettings);
      setLaunchError(cause instanceof TakeoffActionError ? cause.message : "Impossible de confirmer le lancement. Vos réponses sont conservées.");
    } finally { setConfirming(false); onBusyChange?.(false); }
  }

  async function prepareNewAnalysis() {
    if (locked || !record?.confirmedAt) return;
    setRenewing(true);
    onBusyChange?.(true);
    setLaunchError(null);
    try {
      setRenewedRevision(await renew());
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
  const selectedPlanCount = displayedSources.filter((source) => source.active && source.kind === "plan").length;

  const paymentSummary = !keyPayment && !payment.choice && <p className="text-sm text-muted-foreground">
      {support.chatGpt ? `${support.chatGpt.model} · Effort ${support.chatGpt.reasoningEffort ? CHATGPT_REASONING_EFFORT_LABELS[support.chatGpt.reasoningEffort].toLocaleLowerCase("fr") : "par défaut"}.` : "Connectez votre forfait ChatGPT et choisissez un modèle dans Mon profil pour lancer le métré."}{" "}
      <Link href="/dashboard/profile" className="underline">Gérer mon forfait ChatGPT</Link>
    </p>;
  const planSelection = choosePlans && <fieldset disabled={locked} className="space-y-2">
      <legend className="text-sm font-medium">{isRelaunch ? "Plans à relancer" : "Plans à analyser"}</legend>
      {availablePlans.map((plan) => {
        const id = plan.document_id;
        const state = relaunchPlans?.states[id] ?? "not_analysed";
        const stop = relaunchPlans?.stops[id];
        const unavailable = Boolean(relaunchPlans && !relaunchPlans.currentIds.includes(id));
        return (
          <label key={id} className="flex flex-wrap items-center gap-x-2 py-1 text-sm">
            <span className="flex min-w-0 items-start gap-2">
              <input type="checkbox" className="mt-1 shrink-0" checked={chosen.includes(id)} disabled={unavailable} onChange={(event) => {
                const checked = event.target.checked;
                setPlanChoices((current) => ({ ...current, [id]: checked }));
              }} />
              <span className="wrap-anywhere">{plan.document_name}</span>
            </span>
            {relaunchPlans && <span className="text-xs text-muted-foreground">
              {PLAN_STATE_LABELS[state]}
              {relaunchPlans.readThrough[id] && ` · sous le nom « ${relaunchPlans.readThrough[id]} »`}
              {unavailable ? (relaunchPlans.unavailable[id] === "removed" ? " · Retiré du dossier" : " · Copie de travail manquante")
                : stop === "before_start" && state === "not_analysed" ? " · Arrêté avant le démarrage"
                : stop === "interrupted" && state === "failed" ? " · Lecture arrêtée" : ""}
            </span>}
          </label>
        );
      })}
    </fieldset>;
  const assistance = <TakeoffPreparationAssistance projectId={projectId} draft={draft} onChange={updateDraft} save={saveOptions}
    disabled={locked} onStepChange={asPage ? openStep : setStep} onOrderQuestions={setOrderedQuestionIds} />;
  const renderStep = (index: number) => <fieldset disabled={locked} className="min-w-0 space-y-4 disabled:opacity-70">
    <legend className="sr-only">{STEPS[index]}</legend>
    {(index === 0 || (!asPage && !showOptions)) && documentControls}
    {index === 0 && asPage && planSelection}
    {index === 3 && destinationControls}
    {(asPage || showOptions) && index === 3 && draft.destination.kind === "estimate_review" && estimateVersionId && draft.destination.estimate_version_id !== estimateVersionId &&
      <div className="space-y-2 rounded-control border border-border bg-surface-subtle p-4">
        <p className="text-sm text-muted-foreground">La destination de la préparation diffère de la version cible sélectionnée.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => updateDraft({ ...draft, destination: { ...draft.destination, estimate_version_id: estimateVersionId, confirmed: false } })}>Utiliser la version cible sélectionnée</Button>
      </div>}
    <TakeoffPreparationFields asPage={asPage} briefPlans={briefConfirmation?.plans} showOptions={asPage || showOptions}
      estimateVersionId={estimateVersionId} analysisOnly={analysisOnly} draft={draft} effectiveSources={displayedSources}
      onChange={updateDraft} step={index} projectId={projectId} availableSources={availableSources} orderedQuestionIds={orderedQuestionIds} />
    {index === 1 && <TakeoffPreparationProfiles draft={draft} onChange={updateDraft} profiles={support.profiles}
      loadError={support.profilesError} onSaved={addProfile} />}
    {index === 0 && <TakeoffPageTriage projectId={projectId} draft={draft} availability={support.pageTriage} onChange={updateDraft}
      save={saveOptions} adopt={adopt} disabled={locked || saveState === "error"} onBusyChange={(busy) => { setTriaging(busy); onBusyChange?.(busy); }} />}
  </fieldset>;

  const review = <div className="space-y-4">
    <TakeoffLaunchPagesNotice versionId={draft.destination.estimate_version_id ?? estimateVersionId}
      sources={isRelaunch ? launchSources ?? [] : effective.sources} />
    {readiness && <div className="space-y-4" aria-live="polite">
      {firstIncomplete >= 0 ? <Alert variant="warning"><AlertDescription>
        <p className="font-medium">Complétez le cadrage avant le lancement</p>
        <ul className="mt-2 list-disc space-y-1 pl-4 text-sm">
          {briefConfirmation?.plans && briefPlanCountInvalid && <li>{briefPlans.length ? "Choisissez au maximum 20 plans." : "Retenez au moins un plan disponible dans Documents."}</li>}
          {needsAnalysisDestination && <li>Sélectionnez « Analyse et revue uniquement » comme destination.</li>}
          {readiness.blockers.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}
        </ul>
        <Button type="button" variant="outline" size="sm" className="mt-4"
          disabled={locked} onClick={() => openStep(firstIncomplete)}>Compléter le cadrage</Button>
      </AlertDescription></Alert> : <Alert variant={readiness.reservations.length ? "warning" : preparationConfirmed ? "success" : "info"}><AlertDescription>{readinessLabel}</AlertDescription></Alert>}
      {record?.confirmedAt && !briefConfirmation && <div className="space-y-1 rounded-control border border-border p-4"><Button type="button" variant="outline" size="sm" disabled={locked || saveState === "saving"} onClick={() => void prepareNewAnalysis()}>Préparer une nouvelle analyse</Button><p className="text-xs text-muted-foreground">Conserve vos réponses et ouvre une nouvelle préparation.</p></div>}
      {renewedRevision !== null && persistedRevision === renewedRevision && !preparationConfirmed && <p role="status" className="text-sm text-muted-foreground">Nouvelle préparation enregistrée. Vérifiez le récapitulatif puis confirmez le lancement.</p>}
      {readiness.reservations.length > 0 && <div className="text-sm"><p className="font-medium">Réserves conservées</p><ul className="mt-1 list-disc pl-4">{readiness.reservations.map((issue, index) => <li key={`${issue.code}-${index}`}>{issue.message}</li>)}</ul></div>}
    </div>}
    {launchNotice && <p role="status" className="text-sm text-muted-foreground">{launchNotice}</p>}
    {selectionNotice && <p role="status" className="text-sm text-muted-foreground">{selectionNotice}</p>}
    {isRelaunch && emptyChoice && <p role="status" className="text-sm text-muted-foreground">
      {availablePlans.length ? "Cochez au moins un plan à relancer." : "Aucun plan actif dans ce jeu de plans."}
    </p>}
    {!launchDisabled && (!briefConfirmation || briefNotice) && <div className="space-y-4">
      {asPage && <h4 className="text-sm font-semibold">Réglages IA</h4>}
      {asPage && !briefConfirmation && <>
        <p className="text-sm font-medium">{keyPayment ? "Analyse détaillée avec votre clé API OpenAI" : "Analyse détaillée avec votre forfait ChatGPT"}</p>
        {paymentSummary}
      </>}
      <TakeoffPaymentFields settings={payment} disabled={locked} stale={stale || Boolean(paymentQuote?.error)} onChange={onPaymentSettingsChange} onReload={() => {
        setPaymentStale(false);
        setLaunchError(null);
        setQuotedPayment(undefined);
        briefConfirmation?.onReload();
        onReloadPaymentSettings?.();
        payment.reload({ live: true });
      }} />
    </div>}
    {!launchDisabled && briefConfirmation && <p role={paymentQuote?.error ? "alert" : "status"} className="text-sm text-muted-foreground">
      {paymentQuote?.error ?? payerNotice?.message ?? (briefPaymentChoice ? "Lecture de la mention de paiement…" : "Une personne habilitée pourra prendre en charge le métré avec son forfait.")}
    </p>}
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
  const launchLabel = renewing ? "Nouvelle préparation…" : confirming ? "Confirmation et lancement…"
    : isRelaunch ? `Relancer ${chosen.length} plan${chosen.length > 1 ? "s" : ""} avec ${keyPayment ? "ma clé API" : "mon forfait"}`
    : "Confirmer et lancer le métré";
  const launchButton = <Button type="button" disabled={!canLaunch} onClick={() => void launch()}>{launchLabel}</Button>;

  return <div className="space-y-6">
    {!asPage && <div className="flex flex-wrap items-start justify-between gap-2">
      {step === 3 && <p className="text-sm font-medium">{keyPayment ? "Analyse détaillée avec votre clé API OpenAI" : "Analyse détaillée avec votre forfait ChatGPT"}</p>}
      <Button type="button" variant="outline" size="sm" className="ml-auto" disabled={locked} aria-expanded={showOptions} onClick={() => {
        if (showOptions) {
          setShowOptions(false);
          setStep(3);
        } else openStep(firstIncomplete < 0 ? 3 : firstIncomplete);
      }}>Options du métré</Button>
    </div>}
    {!asPage && step === 3 && paymentSummary}
    {(asPage || showDocumentChoices) && relaunchPlans?.withoutCopy.length ? (
      <Alert variant="warning"><AlertDescription>
        {describeTakeoffRelaunchChoice({ withoutCopy: relaunchPlans.withoutCopy, remaining: [] })}
      </AlertDescription></Alert>
    ) : null}
    {!asPage && showDocumentChoices && planSelection}
    {draft.provenance?.converted_from_legacy && <p className="text-sm text-muted-foreground">Préparation précédente adaptée à l’analyse détaillée. Vérifiez les sources et le périmètre avant le lancement.</p>}
    {asPage && <nav aria-label="Rubriques du métré" className="flex flex-wrap gap-2">
      {SECTIONS.map((label, index) => <Button key={label} type="button" variant="outline" size="sm"
        onClick={() => openStep(index)}>{label}</Button>)}
    </nav>}
    {!asPage && showOptions && <nav aria-label="Étapes de préparation du métré" className="grid grid-cols-2 gap-1 sm:grid-cols-4">
      {STEPS.map((label, index) => <Button key={label} type="button" variant="ghost" disabled={locked} aria-current={step === index ? "step" : undefined}
        aria-label={`${index + 1}. ${label}`} aria-describedby={`${stepsId}-${index}`}
        className={`block h-auto whitespace-normal rounded-control px-2 py-2 text-left text-xs ${step === index ? "bg-primary/10 font-semibold text-primary" : "text-muted-foreground hover:bg-surface-subtle"}`} onClick={() => setStep(index)}>
        <span className="mr-1">{index + 1}.</span>{label}
        <span id={`${stepsId}-${index}`} className={`block ${blockerSteps.has(index) ? "text-warning" : "text-success"}`}>{blockerSteps.has(index) ? "À compléter" : "Prêt"}</span>
      </Button>)}
    </nav>}
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs" aria-live="polite">
      {(asPage || step === 1) && <span className="text-muted-foreground">{selectedPlanCount === 0 ? "Aucun plan sélectionné" : selectedPlanCount === 1 ? "1 plan sélectionné" : `${selectedPlanCount} plans sélectionnés`}</span>}
      <span className={saveState === "error" ? "text-danger" : "text-muted-foreground"}>{saveLabel}</span>
      {(asPage || showOptions) && <Button type="button" disabled={locked || saveState === "saving"} variant="link" size="sm" className="text-xs underline" onClick={() => void saveOptions().catch(() => undefined)}>Enregistrer maintenant</Button>}
    </div>
    {!asPage && errorNotice}
    {record && record.changedSourceIds.length > 0 && <Alert variant="warning"><AlertDescription>Des documents ont changé depuis la dernière préparation. Vérifiez les sources concernées et les confirmations rouvertes ; les analyses précédentes sont conservées.</AlertDescription></Alert>}
    {asPage ? <div className="grid items-start gap-6 xl:grid-cols-2">
      {SECTIONS.map((title, index) => <section key={title} aria-labelledby={`${stepsId}-section-${index}`}
        className="min-w-0 space-y-4 rounded-card border border-border bg-surface p-4 sm:p-6">
        <h3 id={`${stepsId}-section-${index}`} tabIndex={-1} className="scroll-mt-24 text-lg font-semibold outline-none">{title}</h3>
        {index === 1 && assistance}
        {renderStep(index)}
        {index === 3 && <>
          {review}
          {errorNotice}
          <div className="flex justify-end border-t border-border pt-4">{launchButton}</div>
        </>}
      </section>)}
    </div> : <>
      {/* Keep the proposal and its question ordering active while navigating the steps. */}
      {renderStep(step)}
      {showOptions && <div hidden={step !== 1}>{assistance}</div>}
      {step === 3 && review}
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
        {showOptions && <Button type="button" variant="outline" disabled={locked || step === 0} onClick={() => setStep((value) => value - 1)}>Retour</Button>}
        {step < 3 ? <Button type="button" disabled={locked} onClick={() => setStep((value) => value + 1)}>Continuer</Button> : launchButton}
      </div>
    </>}
  </div>;
}
