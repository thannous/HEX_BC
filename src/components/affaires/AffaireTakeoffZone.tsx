"use client";

import { ConsultationEntry } from "@/components/estimates/consultation/ConsultationEntry";
import dynamic from "next/dynamic";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeftIcon, BellIcon, SlidersHorizontalIcon } from "lucide-react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import type { LaunchMetreDialogMode } from "@/components/affaires/LaunchMetreDialog";
import { briefLaunchHold } from "@/components/affaires/brief-launch-notice";
import { TakeoffAssumeControls } from "@/components/takeoff/TakeoffAssumeControls";
import { TakeoffLaunchCancelControl } from "@/components/takeoff/TakeoffLaunchCancelControl";
import { TakeoffLaunchStopControl } from "@/components/takeoff/TakeoffLaunchStopControl";
import { TakeoffReadingProgress } from "@/components/takeoff/TakeoffReadingProgress";
import { TakeoffReasonText, uiTakeoffReason, useTakeoffReason } from "@/components/takeoff/TakeoffReasonText";
import { useToast } from "@/components/feedback/toast-provider";
import { UiText, uiString } from "@/components/i18n/ui-copy";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import { Disclosure } from "@/components/ui/disclosure";
import { OneLine } from "@/components/ui/one-line";
import { PreparationHeaderSlot } from "@/components/takeoff/preparation-header-slot";
import { AFFAIRE_TAKEOFF_ZONE_ID } from "@/lib/affaires/hub-panels";
import type { AffaireDossierState, AffaireIntakeBriefDraft, BriefReviewSection } from "@/lib/affaires/intake";
import type { AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";
import { TakeoffActionError } from "@/lib/takeoff/action-result";
import {
  buildAffaireTakeoffZone,
  formatAffaireTakeoffZoneDate,
  type AffaireTakeoffZoneData,
  type AffaireTakeoffZoneLink,
  type AffaireTakeoffZoneModel,
  type AffaireTakeoffZoneReviewName,
  type AffaireTakeoffZoneTone,
} from "@/lib/takeoff/affaire-takeoff-zone";
import type { TakeoffLaunchGestureResult } from "@/lib/takeoff/launch-payer-server";
import { takeoffRequestHold } from "@/lib/takeoff/operator-state";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

import { factsLine } from "./affaire-page-meta";
import { useAffaireTakeoffZoneRead } from "./useAffaireTakeoffZoneRead";

// The status card and its focus target are immediately available.
function LoadingPreparation() {
  return <p role="status">Chargement des options de métré…</p>;
}

const LaunchMetreDialog = dynamic(
  () => import("./LaunchMetreDialog").then(module => module.LaunchMetreDialog),
  { loading: LoadingPreparation },
);
const BriefTakeoffPreparation = dynamic(
  () => import("./BriefTakeoffPreparation").then(module => module.BriefTakeoffPreparation),
  { loading: LoadingPreparation },
);

const TONE_BADGE: Record<AffaireTakeoffZoneTone, NonNullable<BadgeProps["variant"]>> = {
  neutral: "neutral", info: "info", progress: "brand", success: "success", warning: "warning", danger: "danger",
};
const ACTION_CLASS = "min-h-11 max-sm:w-full sm:min-h-10";

const OMITTED_PLAN: Record<string, string> = {
  alternate: "autre version retenue", identical_copy: "copie identique", unsupported_format: "format non lu",
  not_requested: "lu par une analyse précédente",
  not_selected: "non lu dans cette demande",
};
const OMITTED_REFERENCE: Record<string, string> = {
  unreadable: "illisible", unsupported_format: "format non lu", limit: "limite atteinte",
  no_text: "sans texte lisible, non transmis au lecteur de plans",
  no_prescription: "aucun passage de prescription à transmettre au lecteur de plans",
};

type AffaireTakeoffZoneProps = {
  projectId: string;
  /** What the server read for the page; null when that read failed. */
  initialData: AffaireTakeoffZoneData | null;
  dossier: AffaireDossierState | null;
  planFileCount: number;
  receivedPlanCount?: number;
  canOperate: boolean;
  /** For the options of a launch on a version, while the automatic start is off. */
  currentVersion: { id: string; status: string; versionNumber: number } | null;
  availableVersions: Array<{ id: string; versionNumber: number }>;
  plansContext: AffaireHubPlansSummaryData | null;
  /** A deep link opened the options (`metreOptions=1`): opening them launches nothing. */
  initialOptionsOpen?: boolean;
  initialPlanSetId?: string | null;
  briefDraft?: AffaireIntakeBriefDraft | null;
  briefOutdated?: boolean;
  viewerProfileId?: string | null;
  reviewedBriefSections?: BriefReviewSection[];
  onOpenOptions: () => void;
  onOptionsClose?: () => void;
  onFollowLaunch?: () => void;
  onTrackingChange?: (tracking: boolean) => void;
  onRegisterPreparationExit?: (exit: ((navigate: () => void) => Promise<void>) | null) => void;
  /**
   * The zone is on view (the hub keeps it mounted in sections that hide it): while it is not, it reads nothing and reads
   * once when shown again if the affaire's takeoff moved meanwhile.
   */
  onView?: boolean;
  onReviewBrief: () => void;
  onOpenDocuments: () => void;
  /** Names of the dossier's pieces still « En attente de lancement », as the affaire's documents show them. */
  waitingPieces?: readonly string[];
  onAddDocuments: () => void;
  /** After a gesture or a launch: the rest of the page reads the affaire again. */
  onChanged: () => void;
  /**
   * The « Chiffrage » section's zone: one line of state with its cause and « Ouvrir le métré », everything else under one
   * fold. Each new `revealRequest` (a link to the zone or to the plans) opens that fold.
   */
  condensed?: boolean;
  revealRequest?: number;
  /** The affaire's plans: in the condensed zone's fold, with the cause its line already says; alone when the zone is empty. */
  renderPlans?: (zone: { saidCause: string | null } | null) => ReactNode;
};


/** A review's name in the zone's words, which the interface translates. */
function ReviewName({ name }: { name: AffaireTakeoffZoneReviewName }) {
  switch (name.kind) {
    case "analysis": return <UiText value="Revoir l’analyse" />;
    case "previous": return <UiText value="Revoir l’analyse précédente" />;
    case "latest-plan": return <UiText value="Revoir le dernier plan lu" />;
    case "plan": return name.name ? <UiText value="Revoir {name}" values={{ name: name.name }} />
      : <UiText value="Revoir le plan {rank}" values={{ rank: name.rank }} />;
  }
}

function ZoneLink({ link, className: size, onReviewBrief, onOpenDocuments, onAddDocuments }: {
  link: AffaireTakeoffZoneLink; className?: string; onReviewBrief: () => void; onOpenDocuments: () => void; onAddDocuments: () => void;
}) {
  const className = cn(buttonVariants({ variant: "outline", size: "md" }), size);
  if (link.kind === "href" && link.key === "profile") return (
    <Link href={link.href} className={className} target="_blank" rel="noopener noreferrer">
      {link.label}<span className="sr-only"> dans Mon profil (nouvel onglet)</span>
    </Link>
  );
  if (link.kind === "href") return <Link href={link.href} className={className}>{link.label}</Link>;
  const onClick = link.kind === "brief" ? onReviewBrief : link.kind === "documents" ? onOpenDocuments : onAddDocuments;
  return <button type="button" className={className} onClick={onClick}>{link.label}</button>;
}

/**
 * The takeoff's one place on the affaire: its state, the gesture it allows, its reviews, the end of its analysis and the
 * access to its options. Every former « Préparer le métré » of the affaire leads here; nothing here launches on mount.
 */
export function AffaireTakeoffZone(props: AffaireTakeoffZoneProps) {
  const { projectId, canOperate } = props;
  const toast = useToast();
  const takeoffReason = useTakeoffReason();
  const optionsOpen = Boolean(props.initialOptionsOpen && canOperate);
  const [launchedJob, setLaunchedJob] = useState<string | null>(null);
  const { onTrackingChange } = props;
  useEffect(() => {
    if (!launchedJob || !onTrackingChange) return;
    onTrackingChange(true);
    return () => onTrackingChange(false);
  }, [launchedJob, onTrackingChange]);
  const [checkingOptions, setCheckingOptions] = useState<"options" | "relaunch" | null>(null);
  const preparationTitle = useRef<HTMLHeadingElement>(null);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const savePreparation = useRef<(() => Promise<number | null>) | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const registerSave = useCallback((save: (() => Promise<number | null>) | null) => { savePreparation.current = save; }, []);

  const leavePreparation = useCallback(async (navigate?: () => void) => {
    if (!navigate || preparing || resuming || leaving) return;
    setLeaving(true);
    setLeaveError(null);
    try {
      await savePreparation.current?.();
      navigate();
    } catch (cause) {
      setLeaveError(cause instanceof TakeoffActionError ? cause.message : "L’enregistrement a échoué. Vos réponses restent affichées.");
    } finally {
      setLeaving(false);
    }
  }, [leaving, preparing, resuming]);
  const { onRegisterPreparationExit } = props;
  useEffect(() => {
    if (!optionsOpen || !onRegisterPreparationExit) return;
    onRegisterPreparationExit(leavePreparation);
    return () => onRegisterPreparationExit(null);
  }, [leavePreparation, onRegisterPreparationExit, optionsOpen]);
  useEffect(() => {
    if (!optionsOpen) return;
    preparationTitle.current?.scrollIntoView?.({ block: "start" });
    preparationTitle.current?.focus({ preventScroll: true });
  }, [optionsOpen]);
  // The gesture reads « avec ma clé API »: the reason beside it then names no plan to resume with.
  const [gestureViaKey, setGestureViaKey] = useState(false);
  const revealRequest = props.revealRequest ?? 0;
  const [unfolded, setUnfolded] = useState(revealRequest > 0);
  const [seenRequest, setSeenRequest] = useState(revealRequest);
  if (revealRequest !== seenRequest) {
    setSeenRequest(revealRequest);
    if (revealRequest > seenRequest) setUnfolded(true);
  }
  const zoneOf = useCallback((zoneData: AffaireTakeoffZoneData | null) => buildAffaireTakeoffZone({
    projectId, data: zoneData, dossier: props.dossier, planFileCount: props.planFileCount, receivedPlanCount: props.receivedPlanCount, canOperate,
  }), [canOperate, projectId, props.dossier, props.planFileCount, props.receivedPlanCount]);
  // A request or an analysis in flight changes without a gesture of this member: the zone is read again when the
  // affaire's takeoff marker moved, not on a timer of its own (useAffaireTakeoffZoneRead). While the member chooses in the
  // options, the zone keeps what they opened them on (a new answer would replace the plans they are choosing from): it
  // reads itself when they close them, and a launch on a stale choice is answered by the server (« La sélection a été
  // actualisée »). Everything below renders from this answer alone, validated for this member.
  const { shown, error, mutate, isValidating, refreshForOptions } = useAffaireTakeoffZoneRead({ projectId, initialData: props.initialData,
    hold: checkingOptions !== null || (optionsOpen && !launchedJob) || props.onView === false });
  const model: AffaireTakeoffZoneModel | null = useMemo(() => zoneOf(shown), [shown, zoneOf]);
  // A launch may be replayed. Never present an earlier request as the one that has just been accepted.
  const request = shown?.request;
  const tracksRequest = request && (!launchedJob || request.jobs.some(job => job.id === launchedJob));
  const latest = shown?.latestJob;
  const tracked = tracksRequest && (!shown.unrequestedRunning || launchedJob) ? request.jobs
    : latest && (!launchedJob || latest.id === launchedJob) ? [latest] : [];
  const readings = tracked.flatMap(job => job.reading ? [job.reading] : []);
  const progress = readings.length > 0 ? <TakeoffReadingProgress readings={readings} projectId={projectId} /> : null;

  const refresh = useCallback(() => {
    void mutate();
    props.onChanged();
  }, [mutate, props]);

  // A run can start and finish between two markers, even while the screen
  // still says it is preparing. Refresh any live state before freezing the choices.
  async function openOptions(fromButton: "options" | "relaunch") {
    if (!model?.live) return props.onOpenOptions();
    const from = window.location.href;
    setCheckingOptions(fromButton);
    try {
      const current = await refreshForOptions();
      if (window.location.href !== from) return;
      if (current?.canOperate) props.onOpenOptions();
      else toast.error({ title: "Préparation indisponible. Actualisez l’affaire." });
    } catch {
      if (window.location.href === from) toast.error({ title: "État du métré indisponible. Réessayez." });
    } finally {
      setCheckingOptions(null);
    }
  }

  const options = model?.options;
  // The request waiting can be resumed: the last step offers it with the source chosen now, as the zone does (#1577).
  const recovery = options?.mode === "save_only" && !shown?.unrequestedRunning && model?.gesture?.kind === "resume" ? model.gesture : null;
  const keyReplaced = recovery && shown?.request?.reason === "API_KEY_CONNECTION_CHANGED";
  const dialogMode: LaunchMetreDialogMode | null = !options ? null : options.mode === "version" ? { kind: "version" }
    : options.mode === "request" ? { kind: "request", predecessorJobId: options.predecessorJobId, planDispatch: shown?.planDispatch }
    : { kind: "save_only", reason: !recovery ? options.reason : keyReplaced && model?.message ? takeoffReason(model.message)
      : "La demande de métré est en attente : reprenez-la dans « Vérifier et lancer ».",
      // Launched and not started yet (no analysis runs): the page names it and says why it waits, from the request.
      ...(shown?.request && shown.request.state !== "admitted" && !shown.unrequestedRunning && { waiting: {
        label: shown.request.state === "evaluating" ? "En préparation" : "En attente", itemList: shown.request.reason === "ITEM_LIST_TO_PREPARE",
        // The recovery says why the request waits, beside its button and for the source chosen: it is not said twice.
        reason: model?.message && !recovery ? takeoffReason(model.message) : null,
        // Canceled, the zone is read again at once: its options then launch with the current preparation.
        ...(model?.cancel && { cancel: <TakeoffLaunchCancelControl key={model.cancel.requestId} projectId={projectId}
          requestId={model.cancel.requestId} disabled={leaving || preparing || resuming} onCanceled={() => {
            toast.success({ title: "Lancement annulé", description: "Vos options restent enregistrées : lancez le métré quand vous voulez.",
              durationMs: 6000 });
            refresh();
          }} /> }),
      } }),
      // Launched and running: the page says it runs, since when and on how many plans (the zone is not read again while
      // the options are open, so no count that would stay still), and offers to stop the plans not read yet.
      ...(shown?.request?.state === "admitted" && { waiting: {
        label: "En cours", itemList: false, reason: null,
        running: {
          progress: [shown.request.admittedAt ? `démarré le ${formatAffaireTakeoffZoneDate(shown.request.admittedAt)}` : null,
            shown.request.units.expected ? `${shown.request.units.expected} ${shown.request.units.expected > 1 ? "plans" : "plan"} à lire` : null]
            .filter(Boolean).join(" · ") || null,
          ...(model?.stop && { stop: <TakeoffLaunchStopControl key={model.stop.requestId} projectId={projectId}
            requestId={model.stop.requestId} disabled={leaving || preparing || resuming} onStopped={(outcome) => {
              if (outcome === "stopped") toast.success({ title: "Métré arrêté",
                description: "Les plans déjà lus restent dans l’analyse. Vous pouvez relancer le métré.", durationMs: 6000 });
              else toast.info({ title: "Le métré était déjà terminé", durationMs: 6000 });
              refresh();
            }} /> }),
        },
      } }) };
  function gestureChanged(result: TakeoffLaunchGestureResult | null, viaKey: boolean) {
    if (!result) { void mutate(); return; }
    // Taken on, said as such only once it started (checked or admitted); otherwise it waits or did not start, its reason
    // under the title, as the brief's confirmation and the activity say it.
    const held = takeoffRequestHold(result.state, result.reason);
    const verb = model?.gesture?.kind === "resume" ? "Métré repris" : "Métré pris en charge";
    if (held) toast.warning({ title: held === "waiting" ? uiString("Métré en attente") : uiString("Métré non démarré"), description: result.message ? uiTakeoffReason(result.message) : undefined,
      durationMs: 6000 });
    else toast.success({ title: `${verb} avec ${viaKey ? "votre clé API" : "votre forfait"}`,
      description: result.message ? uiTakeoffReason(result.message) : "Le Mac connecté vérifie les plans avant de lancer l’analyse détaillée.", durationMs: 6000 });
    refresh();
  }
  if (optionsOpen) return (
    <section id={AFFAIRE_TAKEOFF_ZONE_ID} aria-labelledby="affaire-takeoff-preparation-title" className="w-full min-w-0 space-y-2">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Button type="button" variant="link" className="h-auto! min-h-11 min-w-11 px-0 text-muted-foreground hover:text-foreground sm:min-h-0 sm:min-w-0" disabled={preparing || resuming} loading={leaving}
          onClick={() => void leavePreparation(props.onOptionsClose)}>
          <ArrowLeftIcon aria-hidden="true" /><span className="sr-only">Retour aux métrés</span>
        </Button>
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h2 id="affaire-takeoff-preparation-title" ref={preparationTitle} tabIndex={-1}
            className="scroll-mt-24 text-lg font-semibold tracking-tight outline-none">{launchedJob ? "Suivi du métré" : "Préparer le métré"}</h2>
          {/* The preparation below portals its save state here. */}
          <span ref={setHeaderSlot} className="min-w-0" />
        </div>
      </header>
      {leaveError && <Alert variant="danger"><AlertDescription>{leaveError}</AlertDescription></Alert>}
      <PreparationHeaderSlot.Provider value={headerSlot}>
      {props.briefOutdated ? <div className="flex flex-wrap items-center gap-2 text-sm">
        <p>Le dossier a changé. Actualisez le brief avant de préparer le métré.</p>
        <Button variant="outline" onClick={() => void leavePreparation(props.onReviewBrief)}>Revoir le brief</Button>
      </div> : props.briefDraft?.status === "a_confirmer" ? <BriefTakeoffPreparation
        projectId={projectId}
        profileId={props.viewerProfileId}
        brief={props.briefDraft}
        reviewedSections={props.reviewedBriefSections ?? []}
        planSetId={props.plansContext?.defaultPlanSetId ?? null}
        analysisAvailable={Boolean(shown?.active && options && !shown.unrequestedRunning && shown.request?.state !== "admitted")}
        launchHold={briefLaunchHold(shown ? { active: shown.active, hasOptions: Boolean(options),
          analysisRunning: shown.unrequestedRunning || shown.request?.state === "admitted" } : null)}
        waitingPieces={props.waitingPieces}
        onOpenDocuments={() => void leavePreparation(props.onOpenDocuments)}
        pageNavigating={leaving}
        onRegisterSave={registerSave}
        onBusyChange={setPreparing}
        onReviewBrief={() => void leavePreparation(props.onReviewBrief)}
        onConfirmed={(withAnalysis) => {
          refresh();
          if (withAnalysis) (props.onFollowLaunch ?? props.onOptionsClose)?.();
          else props.onReviewBrief();
        }}
      /> : dialogMode ? <LaunchMetreDialog
        asPage
        pageNavigating={leaving || resuming}
        onRegisterSave={registerSave}
        onBusyChange={setPreparing}
        launchRecovery={recovery && <div className="space-y-2">
          <h4 className="text-sm font-semibold">Reprendre la demande existante</h4>
          <p className="text-sm text-muted-foreground">Si son périmètre est déjà fixé, la demande le garde ; vos nouvelles options serviront au prochain métré.</p>
          <TakeoffAssumeControls key={`${recovery.requestId}:${recovery.revision}`}
            projectId={projectId} requestId={recovery.requestId} revision={recovery.revision} action="resume"
            waitingReason={!keyReplaced && model?.message && shown?.request?.reason ? { code: shown.request.reason, message: model.message } : undefined}
            label={recovery.label} busyLabel="Reprise du métré…" disabled={leaving || preparing} requireExplicitPayment onBusyChange={setResuming}
            beforeConfirm={async () => {
              const save = savePreparation.current;
              if (!save) throw new Error("Préparation non chargée.");
              await save();
            }}
            onChanged={(result, viaKey) => {
              gestureChanged(result, viaKey);
              if (result) props.onOptionsClose?.();
            }} />
        </div>}
        open
        onOpenChange={(open) => {
          if (!open) {
            setLaunchedJob(null);
            props.onOptionsClose?.();
            void mutate();
          }
        }}
        projectId={projectId}
        launchMode={dialogMode}
        currentVersion={props.currentVersion}
        plansContext={props.plansContext}
        availableVersions={props.availableVersions}
        initialPlanSetId={props.initialPlanSetId ?? null}
        onLaunched={(jobId) => { setLaunchedJob(jobId); refresh(); }}
        launchTracking={launchedJob && <div className="w-full space-y-4">
          {progress}
          {error ? <Button type="button" variant="outline" onClick={() => void mutate()}>Actualiser le suivi</Button>
            : !progress && <p role="status" className="text-sm">{isValidating ? "Lecture de l’état du métré…"
              : "Cette analyse ne figure pas dans le dernier lancement. Ouvrez son suivi pour consulter son état."}</p>}
          <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm font-medium text-primary">
            <Link href={`/dashboard/affaires/${projectId}/takeoff?job=${launchedJob}`}>Voir le suivi et les actions</Link>
            <Link href={`/dashboard/affaires/${projectId}/takeoff?job=${launchedJob}&structureDevis=1`}>
              Voir la structure du devis
            </Link>
          </div>
        </div>}
      /> : <p role="status" className="text-sm text-muted-foreground">
        {error ? "Impossible de charger l’état du métré." : shown ? "Ajoutez des plans au dossier pour préparer le métré." : "Chargement de la préparation…"}
      </p>}
      </PreparationHeaderSlot.Provider>
    </section>
  );
  if (!model) return props.renderPlans?.(null) ?? null;
  const waitingReason = model.gesture && model.message && shown?.request?.reason && model.links.some(link => link.key === "profile")
    ? { code: shown.request.reason, message: model.message } : undefined;
  const coverage = shown?.request?.coverage ?? null;
  const omitted = coverage ? [
    ...coverage.plansOmitted.map((piece) => `${piece.name} (${OMITTED_PLAN[piece.reason]})`),
    ...coverage.referencesOmitted.map((piece) => `${piece.name} (${OMITTED_REFERENCE[piece.reason]})`),
  ] : [];
  // One muted line of short facts (« 11 plans · 7 déc., 23:53 »): the badge says the state, the sentence what to do.
  const factLine = [
    ...(coverage ? [<UiText key="plans" value={coverage.plansRetained > 1 ? "{count} plans" : "{count} plan"} values={{ count: coverage.plansRetained }} />] : []),
    ...model.facts.map((fact) => <TakeoffReasonText key={fact} message={fact} />),
  ].map((fact, index) => <Fragment key={index}>{index > 0 ? " · " : null}{fact}</Fragment>);
  const facts: DefinitionItem[] = [
    ...(model.pieces.length > 0 ? [{ term: "Pièces concernées", mono: false, value: <ul aria-label="Pièces concernées" className="grid">
      {model.pieces.map((piece) => <li key={piece.id} className="min-w-0"><OneLine>{piece.name}</OneLine></li>)}
    </ul> }] : []),
    // Which piece was not read, and why, is read in the zone itself (as main said it), never behind a press.
    ...(omitted.length > 0 ? [{ term: "Pièces non lues", mono: false, value: <ul aria-label="Pièces non lues" className="grid">
      {omitted.map((piece, index) => <li key={`${index}-${piece}`} className="min-w-0"><OneLine>{piece}</OneLine></li>)}
    </ul> }] : []),
  ];
  const withheldPassages = (coverage?.referencesWithheld ?? []).filter((piece) => piece.passages > 0);
  const message = (model.gesture && gestureViaKey ? model.messageWithKey : null) ?? model.message;
  // The cause of a failure is said once: the end's reason repeats the one the message already gives.
  const noticeReason = model.notice?.reason && !message?.includes(model.notice.reason) ? model.notice.reason : null;
  const unreadPages = (coverage?.referencesWithheld ?? []).filter((piece) => piece.unreadPages);

  const condensed = props.condensed === true;
  const actionClass = condensed ? undefined : ACTION_CLASS;
  const links = model.links.filter((link) => (!waitingReason || link.key !== "profile") && (!condensed || link.key !== "activity"));
  const title = <h2 id="affaire-takeoff-zone-title" className="text-lg font-semibold tracking-tight text-foreground">Métré de l’affaire</h2>;
  const badge = <Badge variant={TONE_BADGE[model.tone]}>{model.status}</Badge>;
  const messageLine = message ? <p className="text-sm text-foreground-secondary"><TakeoffReasonText message={message} /></p> : null;
  const factText = factLine.length ? factLine : null;
  const dossierChanged = model.dossierChange ? (
    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground"><Badge variant="warning">À noter</Badge>Dossier modifié depuis l’analyse</p>
  ) : null;
  const interrupted = (
    <>
      {error && shown && <p className="text-sm text-warning">Dernier état connu. Actualisation interrompue.{" "}
        <Button type="button" variant="link" onClick={() => void mutate()}>Réessayer</Button>
      </p>}
    </>
  );
  const details = (
    <>
      {progress}
      {request && !shown?.unrequestedRunning && (request.state === "admitted" || request.state === "evaluating") &&
        <Link className="inline-flex min-h-11 items-center text-sm font-medium text-primary"
          href={`/dashboard/affaires/${projectId}/takeoff?request=${request.id}&structureDevis=1`}>
          Voir la structure du devis
        </Link>}
      {condensed ? null : interrupted}
      {/* Values may be lists of file names: their column shrinks and each name keeps one line. */}
      {facts.length > 0 ? <DefinitionList items={facts} className="border-t border-border-subtle pt-4 [&_dd]:min-w-0" /> : null}
      {withheldPassages.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Passages chiffrés du CCTP non transmis au lecteur : {withheldPassages
            .map((piece) => `${piece.name} (${piece.passages})`).join(", ")}.
        </p>
      ) : null}
      {unreadPages.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Pages du CCTP lues en partie, non transmises au lecteur de plans : {unreadPages
            .map((piece) => `${piece.name} (${piece.unreadPages})`).join(", ")}.
        </p>
      ) : null}
      {model.dossierChange ? (
        <div className="border-t border-border-subtle pt-4 text-sm">
          {condensed ? null : dossierChanged}
          <ul className="mt-2 space-y-1 text-foreground-secondary">
            {model.dossierChange.added.length > 0 ? <li>Ajoutés : {model.dossierChange.added.map((piece) => piece.name).join(", ")}</li> : null}
            {model.dossierChange.replaced.length > 0 ? <li>Remplacés : {model.dossierChange.replaced.map((piece) => piece.name).join(", ")}</li> : null}
            {model.dossierChange.removed.length > 0 ? <li>Retirés : {model.dossierChange.removed.map((piece) => piece.name).join(", ")}</li> : null}
          </ul>
          <p className="mt-1 text-xs text-muted-foreground">L’analyse n’en tient pas compte tant que vous ne la relancez pas.</p>
          {dialogMode ? <Button type="button" variant="link" className="h-auto! min-h-11 px-0 sm:min-h-0"
            onClick={() => openOptions("relaunch")} loading={checkingOptions === "relaunch"} disabled={checkingOptions !== null}>
            Relancer depuis les options
          </Button> : null}
        </div>
      ) : null}
      {model.notice?.title ? (
        <p className="flex items-start gap-2 text-sm text-foreground-secondary">
          <BellIcon aria-hidden="true" className="mt-1 size-4 shrink-0 text-muted-foreground" />
          <span>
            <span className="font-medium text-foreground">{model.notice.title}</span> · {model.notice.at}
            {noticeReason ? <span className="block text-xs text-muted-foreground"><TakeoffReasonText message={noticeReason} /></span> : null}
          </span>
        </p>
      ) : noticeReason ? <p className="text-xs text-muted-foreground"><TakeoffReasonText message={noticeReason} /></p> : null}
      {model.awayFromMac ? (
        <p className="text-sm text-muted-foreground">Pour reprendre avec votre forfait, ouvrez MergeOne sur le Mac connecté.</p>
      ) : null}
    </>
  );
  const hasActions = model.gesture !== null || model.reviews.length > 0 || links.length > 0 || dialogMode !== null;
  const actions = (
    <>
      {model.gesture ? (
        <TakeoffAssumeControls key={`${model.gesture.requestId}:${model.gesture.revision}`} projectId={projectId}
          requestId={model.gesture.requestId} revision={model.gesture.revision} action={model.gesture.kind}
          label={model.gesture.label} busyLabel="Prise en charge…" size="md" className={actionClass} wrapperClassName="max-sm:w-full"
          waitingReason={waitingReason} onSource={setGestureViaKey}
          onChanged={gestureChanged} />
      ) : null}
      {/* One next action in ink: the gesture when there is one, else the first review; on « Chiffrage », the estimate's. */}
      {model.reviews.map((review, index) => (
        <Link key={review.key} href={review.href} className={cn(buttonVariants({ variant: condensed || model.gesture || index > 0 ? "outline" : "primary", size: "md" }), actionClass)}>
          <ReviewName name={review.name} />
        </Link>
      ))}
      {links.map((link) => (
        <ZoneLink key={link.key} link={link} className={actionClass} onReviewBrief={props.onReviewBrief} onOpenDocuments={props.onOpenDocuments}
          onAddDocuments={props.onAddDocuments} />
      ))}
      {dialogMode ? (
        <Button variant={condensed ? "outline" : "link"} size="md"
          className={condensed ? undefined : "min-h-11 px-2 text-muted-foreground hover:text-foreground sm:min-h-10"}
          onClick={() => openOptions("options")} loading={checkingOptions === "options"} disabled={checkingOptions !== null}>
          <SlidersHorizontalIcon aria-hidden="true" />
          Options du métré
        </Button>
      ) : null}
    </>
  );
  const planReviews = (
    <>
      {/* A reading of several plans: each plan's review under one disclosure, by name, never as many identical buttons. */}
      {model.planReviews.length > 0 ? (
        <Disclosure label="Revoir un plan" count={model.planReviews.length} className="mt-2">
          <ul aria-label="Plans de l’analyse" className="grid gap-1 sm:grid-cols-2">
            {model.planReviews.map((review) => (
              <li key={review.key} className="min-w-0">
                <Link href={review.href} className="flex min-h-11 items-center rounded-control px-2 text-sm text-primary hover:bg-secondary">
                  {review.name ? <OneLine>{review.name}</OneLine> : <UiText value="Plan {rank}" values={{ rank: review.rank }} />}
                </Link>
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </>
  );
  const frame = {
    id: AFFAIRE_TAKEOFF_ZONE_ID, "aria-labelledby": "affaire-takeoff-zone-title", tabIndex: -1, "data-slot": "card",
    className: "scroll-mt-24 rounded-card border border-border bg-surface p-6 outline-none focus-visible:ring-2 focus-visible:ring-primary max-sm:p-4",
  };

  if (condensed) {
    // What the reading lacks stays on the line; which piece, and why, is under the fold.
    const line = [factText,
      omitted.length > 0 ? plural(omitted.length, "pièce non lue", "pièces non lues") : null,
      unreadPages.length > 0 ? "CCTP lu en partie" : null];
    return (
      <section {...frame}>
        <div className="flex items-start justify-between gap-4">
          <div aria-live="polite" className="min-w-0 space-y-2">
            <div className="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-1">{title}{badge}<span className="text-xs text-muted-foreground">{factsLine(line)}</span></div>
            {/* Under the open fold, the gesture says the reason that holds it, and the plan's reading its own failure. */}
            {unfolded && (waitingReason || readings.some(({ reason }) => reason && message?.includes(reason))) ? null : messageLine}
            {dossierChanged}
            {interrupted}
          </div>
          <Link href={`/dashboard/affaires/${projectId}/takeoff`} className={buttonVariants({ variant: "outline" })}>Ouvrir le métré</Link>
        </div>
        <Disclosure label="Détails et actions du métré" open={unfolded} onOpenChange={setUnfolded} className="mt-2" contentClassName="space-y-4">
          {details}
          <div className="flex flex-wrap items-start gap-2">
            {actions}
            {canOperate ? <ConsultationEntry key={projectId} projectId={projectId} /> : null}
          </div>
          {planReviews}
          {props.renderPlans?.({ saidCause: message })}
        </Disclosure>
      </section>
    );
  }

  return (
    <section {...frame}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {title}
        {canOperate && <ConsultationEntry key={projectId} projectId={projectId} />}
        {badge}
      </div>
      <div aria-live="polite" className="mt-4 space-y-4">
        {waitingReason ? null : messageLine}
        {factText ? <p className="text-xs text-muted-foreground">{factText}</p> : null}
        {details}
      </div>
      {hasActions ? <div className="mt-4 flex flex-wrap gap-2">{actions}</div> : null}
      {planReviews}
    </section>
  );
}
