"use client";

import { useOptionalUserContext } from "@/lib/auth/user-context";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import {
  beginTakeoffLaunch, isSameTakeoffLaunch, readOutstandingTakeoffLaunch, settleTakeoffLaunch, sha256Hex, type TakeoffLaunchCommand,
} from "@/lib/takeoff/launch-intent-key";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import useSWR from "swr";

import {
  readRelaunchPlanChoiceAction,
  relaunchTakeoffAction,
} from "@/app/dashboard/affaires/_actions/takeoff";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { NativeSelect } from "@/components/ui/native-select";
import {
  fetchPlanSetsForProject,
  type PlanSetListItem,
} from "@/lib/takeoff/client";
import { StateSign } from "@/components/ui/state-sign";
import { LazyTakeoffPreparationPanel } from "@/components/takeoff/LazyTakeoffPreparationPanel";
import { TakeoffReasonText } from "@/components/takeoff/TakeoffReasonText";
import { Button, buttonVariants } from "@/components/ui/button";
import { describeTakeoffRelaunchChoice, type TakeoffRelaunchChoice } from "@/lib/takeoff/launch-request";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { TAKEOFF_NANO_USD_PER_CENT, TAKEOFF_PAYMENT_CHOICE_REQUIRED, type TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";

type LaunchMetrePlanSetOption = {
  id: string;
  name: string;
  fileCount: number;
};

function toLaunchPlanSetOption(planSet: PlanSetListItem): LaunchMetrePlanSetOption {
  return {
    id: planSet.id,
    name: planSet.name.trim() || "Jeu de plans",
    fileCount: Math.max(0, planSet.file_count),
  };
}

/**
 * What the page launches (the affaire's takeoff zone decides it, lib/takeoff/affaire-takeoff-zone.ts):
 * - `request`: a manual request on the clicker's subscription, without a version (the send chooses it): the affaire's
 *   first analysis, or a relaunch naming the analysis it replaces;
 * - `save_only`: the options are saved for the analysis that waits or runs; nothing is launched.
 */
export type LaunchMetreDialogMode =
  | { kind: "request"; predecessorJobId: string | null; planDispatch?: boolean; singlePlan?: boolean }
  | { kind: "save_only"; reason: string;
    /** A métré already launched that has not started: its state and why it waits, said beside the page's launch. */
    waiting?: { label: string; itemList: boolean; reason: string | null;
      /** « Annuler ce lancement », for a member who may cancel it (the affaire's takeoff zone decides it). */
      cancel?: ReactNode;
      /** The métré launched runs: how far it read, and « Arrêter le reste du métré » for a member who may stop it. */
      running?: { progress: string | null; stop?: ReactNode } } };

type LaunchMetreDialogProps = {
  pageNavigating?: boolean;
  onRegisterSave?: (save: (() => Promise<number | null>) | null) => void;
  onBusyChange?: (busy: boolean) => void;
  launchMode: LaunchMetreDialogMode;
  /** Existing request that can be resumed from the preparation. */
  launchRecovery?: ReactNode;
  launchTracking?: ReactNode;
  onClose: () => void;
  onLaunched?: (jobId: string) => void;
  projectId: string;
  plansContext:
    | {
        defaultPlanSetId: string | null;
        defaultPlanSetName?: string | null;
        defaultPlanSetFileCount?: number;
      }
    | null;
  initialPlanSetId?: string | null;
};

export function LaunchMetreDialog({
  pageNavigating = false,
  onRegisterSave,
  onBusyChange,
  onClose,
  onLaunched,
  launchTracking,
  projectId,
  plansContext,
  initialPlanSetId = null,
  launchMode,
  launchRecovery,
}: LaunchMetreDialogProps) {
  // The member of the page: a request launch whose answer is unknown (a timeout, a network failure, a server error) is kept
  // for them and the affaire, across reloads and tabs. A different named selection requires a new confirmation.
  const user = useOptionalUserContext();
  const predecessorJobId = launchMode.kind === "request" && launchMode.planDispatch ? launchMode.predecessorJobId : null;
  const singlePlan = launchMode.kind === "request" && launchMode.singlePlan === true;
  const [selectedPlanSetId, setSelectedPlanSetId] = useState<string | null>(
    initialPlanSetId ?? plansContext?.defaultPlanSetId ?? null,
  );
  const readRelaunchPlans = async () => unwrapTakeoffActionResult(await readRelaunchPlanChoiceAction({
    projectId, predecessorJobId: predecessorJobId!, singlePlan, planSetId: selectedPlanSetId ?? undefined,
  }));
  const { data: relaunchPlans, error: relaunchPlansError, mutate: reloadRelaunchPlans } = useSWR(
    predecessorJobId ? ["takeoff-relaunch-plans", user?.tenantId, user?.profile?.id, projectId, predecessorJobId, singlePlan, selectedPlanSetId] : null,
    readRelaunchPlans,
    { revalidateOnMount: true, revalidateOnFocus: false, shouldRetryOnError: false },
  );
  const linkedPlanSetId = initialPlanSetId && (!relaunchPlans || relaunchPlans.eligiblePlanSetIds.includes(initialPlanSetId))
    ? initialPlanSetId : relaunchPlans?.planSetId ?? null;
  const [isSubmitting, setIsSubmitting] = useState(false);
  const savePreparationRef = useRef<(() => Promise<number | null>) | null>(null);
  const registerPreparationSave = useCallback((save: (() => Promise<number | null>) | null) => {
    savePreparationRef.current = save;
    onRegisterSave?.(save);
  }, [onRegisterSave]);
  useEffect(() => { onBusyChange?.(isSubmitting); }, [isSubmitting, onBusyChange]);
  const [launchSuccess, setLaunchSuccess] = useState(false);
  const [launchPlanFileCount, setLaunchPlanFileCount] = useState<number | null>(null);
  const [launchExistingAnalysis, setLaunchExistingAnalysis] = useState(false);
  const [launchAlreadyRunning, setLaunchAlreadyRunning] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [itemListRequired, setItemListRequired] = useState(false);
  const [paymentStale, setPaymentStale] = useState(false);
  const [explicitPaymentRequired, setExplicitPaymentRequired] = useState(false);
  // A relaunch whose analysis lost a plan's copy: the plans it may read instead, none chosen until the member ticks them.
  const [planChoice, setPlanChoice] = useState<{ preparationRevision: number; choice: TakeoffRelaunchChoice; paymentChoice?: TakeoffPaymentChoice } | null>(null);
  const [chosenPlans, setChosenPlans] = useState<Set<string>>(new Set());
  // An unanswered command of this member on the affaire (another tab's) whose content is not the plans now ticked.
  const [otherTabCommand, setOtherTabCommand] = useState<TakeoffLaunchCommand | null>(null);
  // The set the link names is applied when the page opens, and again when the link names another one. Once the member
  // picks in the select, that choice stands while the set still has files, however often the caller renders with new
  // arrays. Each choice records the link it was made under and the id picked: a fallback or a later link ends it.
  const memberPlanSetChoiceRef = useRef<{ linkPlanSetId: string | null; planSetId: string } | null>(null);
  const {
    data: fetchedPlanSets,
    error: planSetsLoadError,
    isLoading: isLoadingPlanSets,
    mutate: reloadPlanSets,
  } = useSWR<PlanSetListItem[]>(
    ["launch-metre-plan-sets", projectId],
    () => fetchPlanSetsForProject(projectId),
    {
      revalidateOnFocus: false,
    },
  );
  const fallbackPlanSet = useMemo<LaunchMetrePlanSetOption | null>(
    () =>
      plansContext?.defaultPlanSetId
        ? {
            id: plansContext.defaultPlanSetId,
            name: plansContext.defaultPlanSetName ?? "Plans de l'affaire",
            fileCount: plansContext.defaultPlanSetFileCount ?? 0,
          }
        : null,
    [plansContext],
  );
  const planSetOptions = useMemo(() => {
    const byId = new Map<string, LaunchMetrePlanSetOption>();
    for (const planSet of fetchedPlanSets ?? []) byId.set(planSet.id, toLaunchPlanSetOption(planSet));

    if (fallbackPlanSet && !byId.has(fallbackPlanSet.id)) {
      byId.set(fallbackPlanSet.id, fallbackPlanSet);
    }

    return [...byId.values()].filter((option) => !relaunchPlans || relaunchPlans.eligiblePlanSetIds.includes(option.id));
  }, [fallbackPlanSet, fetchedPlanSets, relaunchPlans]);
  const selectedPlanSet = useMemo(
    () =>
      planSetOptions.find((option) => option.id === selectedPlanSetId) ??
      null,
    [planSetOptions, selectedPlanSetId],
  );
  const hasRelaunchPlans = relaunchPlans && (!selectedPlanSet || relaunchPlans.checkedPlanSetId === selectedPlanSet.id);
  const hasPlanFiles = (selectedPlanSet?.fileCount ?? 0) > 0;
  const hasUsablePlanSet = planSetOptions.some((option) => option.fileCount > 0);

  useEffect(() => {
    if (predecessorJobId && !relaunchPlans) return;
    const memberChoice = memberPlanSetChoiceRef.current;
    const memberChoiceId = memberChoice?.linkPlanSetId === linkedPlanSetId ? memberChoice.planSetId : null;
    setSelectedPlanSetId((currentId) => {
      const byId = new Map(planSetOptions.map((option) => [option.id, option]));
      const isUsable = (id: string | null | undefined) =>
        Boolean(id && (byId.get(id)?.fileCount ?? 0) > 0);

      if (memberChoiceId !== null && currentId === memberChoiceId && isUsable(currentId)) return currentId;
      if (isUsable(linkedPlanSetId)) return linkedPlanSetId;
      if (isUsable(currentId)) return currentId;
      if (isUsable(plansContext?.defaultPlanSetId)) {
        return plansContext?.defaultPlanSetId ?? null;
      }

      const firstUsable = planSetOptions.find((option) => option.fileCount > 0);
      if (firstUsable) return firstUsable.id;
      if (linkedPlanSetId && byId.has(linkedPlanSetId)) return linkedPlanSetId;
      if (currentId && byId.has(currentId)) return currentId;
      return planSetOptions[0]?.id ?? null;
    });
  }, [linkedPlanSetId, planSetOptions, plansContext?.defaultPlanSetId, predecessorJobId, relaunchPlans]);

  const launchScope = useMemo(() => ({ tenantId: user?.tenantId ?? null, userId: user?.profile?.id ?? null, projectId }),
    [projectId, user?.profile?.id, user?.tenantId]);

  /** One command sent and its answer shown: the command keeps its key until an answer (a refusal included) settles it. */
  const sendRequestCommand = useCallback(async (command: TakeoffLaunchCommand, planFileCount: number, paymentChoice?: TakeoffPaymentChoice) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    setPlanChoice(null);
    setOtherTabCommand(null);
    try {
      const result = unwrapTakeoffActionResult(await relaunchTakeoffAction({
        projectId, planSetId: command.planSetId, preparationRevision: command.preparationRevision, intentKey: command.intentKey,
        predecessorJobId: command.predecessorJobId, ...(command.planFileIds ? { planFileIds: command.planFileIds } : {}),
        ...(paymentChoice && { paymentChoice }),
      }));
      settleTakeoffLaunch(launchScope, command.intentKey);
      // Nothing was recorded: a plan of the analysis has no copy now; the member chooses which of its other plans to read,
      // a new command that names them.
      if (result.outcome === "plans_to_choose" && result.choice) {
        setPlanChoice({ preparationRevision: command.preparationRevision, choice: result.choice, paymentChoice });
        setChosenPlans(new Set());
        return;
      }
      // The page itself then says what was launched: no notification repeats it.
      setLaunchPlanFileCount(result.outcome === "admitted" ? planFileCount : null);
      setLaunchExistingAnalysis(result.outcome === "replayed");
      setLaunchAlreadyRunning(result.outcome === "already_running");
      setLaunchSuccess(true);
      if (result.jobId) onLaunched?.(result.jobId);
    } catch (error) {
      // A refusal the server named decides the command: a new click is a new one. After a server error or a lost answer
      // the command may have been recorded: the next click replays it with the same key.
      if (error instanceof TakeoffActionError && error.status < 500) settleTakeoffLaunch(launchScope, command.intentKey);
      setItemListRequired(error instanceof TakeoffActionError && error.code === "ITEM_LIST_TO_PREPARE");
      setPaymentStale(error instanceof TakeoffActionError && error.reloadSettings);
      if (error instanceof TakeoffActionError && error.code === TAKEOFF_PAYMENT_CHOICE_REQUIRED) setExplicitPaymentRequired(true);
      setErrorMessage(error instanceof TakeoffActionError ? error.message : "Impossible de lancer l'analyse.");
    } finally {
      setIsSubmitting(false);
      wakeAnalysisProgress();
    }
  }, [launchScope, onLaunched, projectId]);

  const handleLaunch = useCallback(async (preparationRevision: number, planFileCount: number, planFileIds?: string[], paymentChoice?: TakeoffPaymentChoice) => {
    if (!selectedPlanSet || !hasPlanFiles || launchMode.kind !== "request") return;
    if (launchMode.planDispatch && launchMode.predecessorJobId && !planFileIds?.length) return;
    const content = { predecessorJobId: launchMode.predecessorJobId, planSetId: selectedPlanSet.id, preparationRevision,
      ...(planFileIds?.length ? { planFileIds } : {}),
      ...(paymentChoice && { paymentFingerprint: sha256Hex(JSON.stringify(paymentChoice)) }) };
    // A command still unanswered is settled first, with its own content (its analysis may have finished since, and the
    // page now names it): its replay answers with its receipt. Only an answered affaire offers a new command. The
    // plans the member ticks are sent as ticked: an unanswered command of other content (another tab's) is never sent in
    // their place. Setting it aside sends nothing. A new click confirms the selection then on screen.
    const outstanding = readOutstandingTakeoffLaunch(launchScope);
    if (outstanding?.planReading) {
      setOtherTabCommand(outstanding);
      return;
    }
    if (outstanding && ((planFileIds?.length || outstanding.planFileIds) && !isSameTakeoffLaunch(outstanding, content)
      || outstanding.paymentFingerprint !== content.paymentFingerprint)) {
      setOtherTabCommand(outstanding);
      return;
    }
    await sendRequestCommand(outstanding ?? beginTakeoffLaunch(launchScope, content), planFileCount, paymentChoice);
  }, [hasPlanFiles, launchMode, launchScope, selectedPlanSet, sendRequestCommand]);

  if (launchSuccess) return (
    <div aria-live="polite" className="flex max-w-lg flex-col items-start gap-4 rounded-card border border-border bg-surface p-6">
      <StateSign kind={launchAlreadyRunning ? "proposed" : "validated"} className="size-6" />
      <h3 className="text-lg font-semibold text-foreground">
        {launchAlreadyRunning ? "Une analyse de l'affaire est déjà en cours"
          : launchExistingAnalysis ? "Analyse existante retrouvée" : "Analyse transmise au traitement"}
      </h3>
      <p className="text-sm text-muted-foreground">
        Sans devis : la destination se choisit à l&apos;envoi
        {launchPlanFileCount !== null ? ` - ${launchPlanFileCount} plan${launchPlanFileCount > 1 ? "s" : ""}.` : "."}
        {launchAlreadyRunning ? " Aucune autre analyse n'a été lancée." : null}
      </p>
      {launchTracking}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" onClick={onClose}>Fermer</Button>
        {/* The tracking above already leads to this very analysis. */}
        {launchTracking ? null : <Link href={`/dashboard/affaires/${projectId}/takeoff`} className={buttonVariants()} onClick={onClose}>
          Voir dans Métrés
        </Link>}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {predecessorJobId && !hasRelaunchPlans && relaunchPlansError ? (
        <Alert variant="warning"><AlertDescription>
          Impossible de lire les plans à relancer. <button type="button" className="underline"
            onClick={() => void reloadRelaunchPlans()}>Réessayer</button>
        </AlertDescription></Alert>
      ) : predecessorJobId && !hasRelaunchPlans ? (
        <p role="status" className="text-sm text-muted-foreground">Chargement des plans à relancer…</p>
      ) : isLoadingPlanSets && !hasUsablePlanSet ? <p role="status" className="text-sm text-muted-foreground">Chargement des jeux de plans…</p> : selectedPlanSet && hasPlanFiles ? (
        <LazyTakeoffPreparationPanel
          key={predecessorJobId ? `${predecessorJobId}:${singlePlan}:${selectedPlanSet.id}` : undefined}
          projectId={projectId}
          planSetId={selectedPlanSet.id}
          disabled={pageNavigating || isSubmitting}
          launchDisabled={launchMode.kind === "save_only"}
          launchNotice={launchMode.kind === "save_only" ? launchMode.reason : null}
          launchRecovery={launchMode.kind === "save_only" ? launchRecovery : undefined}
          launchWaiting={launchMode.kind === "save_only" ? launchMode.waiting ?? null : null}
          // A launch request reads the list of items where the order is active: the page offers to choose it.
          itemListOrder
          planChoice={launchMode.kind === "request" && launchMode.planDispatch ? "required" : undefined}
          choiceOrigin={predecessorJobId ? `${predecessorJobId}:${singlePlan}` : "initial"}
          relaunchPlans={predecessorJobId ? relaunchPlans : undefined}
          onRefreshRelaunchPlans={predecessorJobId ? async () => {
            const latest = await readRelaunchPlans();
            await reloadRelaunchPlans(latest, { revalidate: false });
            return latest;
          } : undefined}
          onLaunch={handleLaunch}
          paymentSettingsStale={paymentStale}
          explicitPaymentRequired={explicitPaymentRequired}
          onPaymentSettingsChange={() => setPlanChoice(null)}
          onReloadPaymentSettings={() => { setPaymentStale(false); setErrorMessage(null); setPlanChoice(null); }}
          onBusyChange={setIsSubmitting}
          onRegisterSave={registerPreparationSave}
          documentControls={<div className="min-w-0 flex-1 basis-52">
            <label className="sr-only" htmlFor="launch-metre-plan-set">Jeu de plans à analyser</label>
            <NativeSelect size="sm" id="launch-metre-plan-set" value={selectedPlanSet.id} onChange={(event) => {
              const next = event.target.value;
              const linkPlanSetId = linkedPlanSetId;
              setErrorMessage(null);
              void Promise.resolve(savePreparationRef.current?.()).then(() => {
                memberPlanSetChoiceRef.current = { linkPlanSetId, planSetId: next };
                setSelectedPlanSetId(next);
              })
                .catch((cause) => setErrorMessage(cause instanceof TakeoffActionError ? cause.message : "Impossible d'enregistrer les options du métré."));
            }} disabled={pageNavigating || isSubmitting}>
              {planSetOptions.map((option) => <option key={option.id} value={option.id} disabled={option.fileCount === 0}>{option.name} - {option.fileCount} fichier{option.fileCount > 1 ? "s" : ""}{option.fileCount === 0 ? " - vide" : ""}</option>)}
            </NativeSelect>
            {planSetsLoadError && <Alert variant="warning"><AlertDescription>La liste complète des jeux n&apos;a pas pu être actualisée. <button type="button" className="underline" onClick={() => void reloadPlanSets()}>Réessayer</button></AlertDescription></Alert>}
          </div>}
        />
      ) : <div className="space-y-4 py-4 text-center"><p className="text-sm text-muted-foreground">Aucun plan exploitable dans cette affaire.</p><Link href={`/dashboard/affaires/${projectId}/plans`} className={buttonVariants({ variant: "outline" })}>Voir les plans</Link>{planSetsLoadError && <button type="button" className={buttonVariants({ variant: "outline" })} onClick={() => void reloadPlanSets()}>Réessayer</button>}</div>}
      {planChoice && (
        <section aria-label="Plans à relire" className="space-y-4 rounded-control border p-4">
          <p className="text-sm"><TakeoffReasonText message={describeTakeoffRelaunchChoice(planChoice.choice)} /></p>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Choisissez les plans de l&apos;analyse à relire</legend>
            {planChoice.choice.remaining.map((plan) => (
              <label key={plan.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={chosenPlans.has(plan.id)} disabled={pageNavigating || isSubmitting}
                  onChange={(event) => setChosenPlans((current) => {
                    const next = new Set(current);
                    if (event.target.checked) next.add(plan.id); else next.delete(plan.id);
                    return next;
                  })} />
                <span>{plan.name}</span>
              </label>
            ))}
          </fieldset>
          {planChoice.paymentChoice?.expectedMaxCostCents && <p className="text-sm">
            Plafond pour ces plans avec votre clé API OpenAI : {formatUsdCeiling(planChoice.paymentChoice.expectedMaxCostCents * TAKEOFF_NANO_USD_PER_CENT)}.
          </p>}
          <Button type="button" disabled={pageNavigating || isSubmitting || chosenPlans.size === 0 || paymentStale}
            onClick={() => void handleLaunch(planChoice.preparationRevision, chosenPlans.size, [...chosenPlans].sort(), planChoice.paymentChoice)}>
            Relancer les plans choisis
          </Button>
        </section>
      )}
      {otherTabCommand && (
        <Alert variant="warning">
          <AlertDescription>
            {otherTabCommand.planReading ? <>Une lecture de plan n&apos;est pas confirmée. Rouvrez ce plan dans les{" "}
              <Link className="underline" href={`/dashboard/affaires/${projectId}/takeoff`}>Métrés</Link>.</> : <>
            Un lancement envoyé depuis un autre onglet attend encore sa réponse. Mettez-le de côté,
            puis confirmez les plans que vous souhaitez lancer.
            <Button type="button" variant="ghost" size="sm" disabled={pageNavigating || isSubmitting} onClick={() => {
              settleTakeoffLaunch(launchScope, otherTabCommand.intentKey);
              setOtherTabCommand(null);
            }}>
              Le mettre de côté
            </Button></>}
          </AlertDescription>
        </Alert>
      )}
      {errorMessage && <Alert variant="danger"><AlertDescription>{errorMessage}
        {itemListRequired && selectedPlanSet && <> <Link className="underline" onClick={onClose}
          href={`/dashboard/affaires/${projectId}/takeoff?postes=liste&dossierPlans=${selectedPlanSet.id}#postes-a-mesurer`}>
          Préparer la liste des postes
        </Link></>}
      </AlertDescription></Alert>}
    </div>
  );
}
