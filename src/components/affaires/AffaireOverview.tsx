"use client";

import { Fragment, useState, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { useDirectionAlertDecision } from "@/components/direction/DirectionAlertDecision";
import { UiText } from "@/components/i18n/ui-copy";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { TakeoffReasonText } from "@/components/takeoff/TakeoffReasonText";
import { buttonVariants } from "@/components/ui/button";
import { type NumberedItem } from "@/components/ui/numbered-items";
import { Button } from "@/components/ui/button";
import { RegisterCard } from "@/components/ui/register-card";
import { Steps, type Step } from "@/components/ui/steps";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import type { AffaireHubPlansSummaryData } from "@/lib/affaires/hub-plans-summary";
import { affaireTakeoffZoneHref, type AffaireOverviewTab, type AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";
import { isAffaireRegisterEntryResolved, type AffaireRegisterEntry, type AffaireRegisterSummary, type AffaireRegisterTimelineEvent } from "@/lib/affaires/register";
import { affaireSectionHref } from "@/lib/affaires/sections";
import type { AffaireHubMarginCardData, AffaireHubTimelineResult } from "@/lib/affaires/server";
import type { EstimateApprovalDecisionJournal } from "@/lib/estimates/approval-decision-journal";
import type { AffaireTakeoffZoneData } from "@/lib/takeoff/affaire-takeoff-zone";
import { plural } from "@/lib/text/plural";
import { useUiLanguage } from "@/components/i18n/ui-copy";

import { buildPilotageExceptions } from "./AffairePilotagePanel.logic";
import { directionAlertPoint, useDirectionAlertFocus } from "./AffaireDirectionAlerts";
import { buildAffaireJourney } from "./AffaireJourneyPanel.model";
import {
  AffaireRemisePanel, JourneyAction, JourneyLink, JourneyStageContent, StageContent, StudyTools, type JourneyStageProps,
} from "./AffaireJourneyPanel";
import {
  buildOverviewSteps, dossierDeadline, estimateHref, keptDocuments, overviewReading, overviewStepsFact, readingSummary,
  type OverviewPhrase, type OverviewReading, type OverviewStep, type OverviewTask, type OverviewVersion,
} from "./AffaireOverview.model";
import {
  BLOCKING_TAG, OverviewPiecesCard, OverviewPointsCard, OverviewTotalCard, registerPoints, registerSummaryListed, SectionLink,
} from "./AffaireOverviewCards";
import { AffaireNotesCard, type NotesExit } from "./AffaireNotesCard";
import { AffaireOverviewAddPieces } from "./AffaireOverviewAddPieces";
import { buildAffaireActivity, OverviewActivityPanel, OverviewVersionsPanel } from "./AffaireOverviewHistory";
import { affaireManualEstimateHref } from "./useAffairePieceSources";
import { useAffaireTakeoffZoneRead } from "./useAffaireTakeoffZoneRead";
import "./AffaireOverview.css";

export type AffaireOverviewProps = JourneyStageProps & {
  notesViewer?: { id: string; onPricingSaved?: () => void; canEdit: boolean; registerExit?: (exit: NotesExit | null) => void };
  submissionDeadlineAt?: string | null;
  onImportDpgfPiece?: (documentId: string) => void;
  registerSummary: AffaireRegisterSummary | null;
  registerEntries: readonly AffaireRegisterEntry[];
  registerTimeline: readonly AffaireRegisterTimelineEvent[];
  approvalJournal: EstimateApprovalDecisionJournal | null;
  /** The zone as the server read it for this member: the overview follows it live while `takeoffOnView` is given. */
  takeoffZone: AffaireTakeoffZoneData | null;
  /**
   * The hub's overview follows the takeoff zone live, with the zone's own read (one per move of the affaire's takeoff
   * marker), while it is on view (true), and reads once when shown again if the takeoff moved meanwhile (false). Left
   * out, the overview shows the server's zone alone.
   */
  takeoffOnView?: boolean;
  /**
   * Reads the plans' summary again, through the dossier's own read: asked once when the reading followed live ends with
   * analyses the summary the page holds does not describe, since only that summary says whether their result has gaps.
   */
  reloadPlansSummary?: () => unknown;
  /** The current version's figures: its total, and its margin only where the page shows it (expert mode). */
  totalHtCents: number | null;
  marginPercent: number | null;
  marginAnalysis?: AffaireHubMarginCardData | null;
  versionsCount: number;
  acceptedVersionId: string | null;
  /** The versions' history, once read; `versionsPending` says where its read stands. */
  versions: AffaireHubTimelineResult | null;
  versionsPending?: ReactNode;
  directionAlerts?: DirectionSyntheticAlert[];
  /** Each new count brings the first alert still to process into view, with the focus (the hub's alerts line). */
  focusAlertsRequest?: number;
  hiddenExceptionIds?: string[];
  tab: AffaireOverviewTab;
  onTabChange: (tab: AffaireOverviewTab) => void;
  onSelectSection?: (section: AffaireWorkbenchSection) => void;
  /** « Remise » shows the remise's panel instead, the same element so that what the overview answered stays answered. */
  section?: "overview" | "submission";
  /** A director's review: the affaire is read, never prepared. */
  readOnlyReview?: boolean;
  /** The member may create an estimate (admins and estimators): without a version, the chiffrage step creates one. */
  canCreateEstimate?: boolean;
  /** The member may add pieces to the dossier: an empty dossier's step then offers them. */
  canAddPieces?: boolean;
  /** The affaire has never held a piece: the hub then mounts the upload and Drive hosts the small step's actions reach. */
  freshStart?: boolean;
};

/** A task's words with its count, written here so that the interface translates them. */
function TaskLabel({ task }: { task: OverviewTask }) {
  const many = task.count > 1;
  const values = { count: task.count };
  switch (task.id) {
    case "ecarts": return <UiText value={many ? "{count} écarts à trancher" : "{count} écart à trancher"} values={values} />;
    case "postes": return <UiText value={many ? "{count} postes à valider" : "{count} poste à valider"} values={values} />;
    case "questions": return <UiText value={many ? "{count} questions ouvertes" : "{count} question ouverte"} values={values} />;
  }
}

/** A fact of a step's row, written here so that the interface translates it. */
function PhraseText({ phrase }: { phrase: OverviewPhrase }) {
  switch (phrase.key) {
    case "plans-to-validate": return <UiText value={phrase.count > 1 ? "Quantités de {count} plans à valider" : "Quantités de {count} plan à valider"}
      values={{ count: phrase.count }} />;
    case "proposed-to-validate": return <UiText value="Quantités proposées à valider" />;
    case "retained": return <UiText value={phrase.count > 1 ? "{count} postes retenus sur {listed}" : "{count} poste retenu sur {listed}"}
      values={{ count: phrase.count, listed: phrase.listed }} />;
    case "without-gap": return <UiText value="Sans écart" />;
    case "reading-waits": return <UiText value="Lecture en attente" />;
    case "reading-held": return <UiText value="Lecture non démarrée" />;
    case "reading-stopped": return <UiText value="Lecture arrêtée" />;
    case "stopped-on": return <UiText value="Arrêtée le {date}" values={{ date: phrase.date }} />;
  }
}

/** A row's detail: its own words, or its facts joined by « · ». */
function StepDetail({ detail }: { detail: NonNullable<OverviewStep["detail"]> }) {
  if (typeof detail === "string") return detail;
  return detail.map((phrase, index) => <Fragment key={phrase.key}>{index > 0 ? " - " : null}<PhraseText phrase={phrase} /></Fragment>);
}

/** What is left to do on a step, each with its count, leading where it is done. */
function StepTasks({ tasks }: { tasks: readonly OverviewTask[] }) {
  return <ul className="affaire-overview-tasks" aria-label="À faire">
    {tasks.map((task) => <li key={task.id}>{task.href ? <JourneyLink href={task.href}><TaskLabel task={task} /></JourneyLink> : <TaskLabel task={task} />}</li>)}
  </ul>;
}

/**
 * What the current step asks now, under its row: never the row's title or detail again, only what is left to do (a
 * sentence, or the tasks with their counts) and its one ink action, the action only for a member it is open to.
 */
function CurrentStepContent({ step, props, journey, reading, canPrepareTakeoff }: {
  step: OverviewStep;
  props: AffaireOverviewProps;
  journey: ReturnType<typeof buildAffaireJourney>;
  reading: OverviewReading;
  canPrepareTakeoff: boolean;
}) {
  // Outlined: the page's head holds the one ink action.
  const primary = (label: string, href: string) =>
    <Link href={href} className={buttonVariants({ variant: "outline" })}><UiText value={label} /><ArrowRight aria-hidden="true" /></Link>;
  const zoneLink = (label: string, href: string) => canPrepareTakeoff ? primary(label, href) : null;
  switch (step.id) {
    case "pieces":
      // A dossier read without any piece: its step offers the dossier's sources in small, the full step staying the dossier's.
      if (props.freshStart && props.intakeWorkspace && keptDocuments(props.intakeWorkspace.documents).length === 0) {
        return <AffaireOverviewAddPieces projectId={props.projectId}
          canAddPieces={!props.readOnlyReview && props.canAddPieces === true}
          manualEstimateHref={!props.readOnlyReview && (props.currentVersion || props.canCreateEstimate)
            ? affaireManualEstimateHref(props.projectId, props.currentVersion) : null} />;
      }
      return <JourneyStageContent stage="cadrage" journey={journey} underStep {...props} />;
    case "brief":
      // The button says it all; an anchor of the page stays a plain link, for the page to hear its hash.
      if (props.intakeWorkspace?.briefOutdated && !journey.waitingCount && !journey.reviewCount && !journey.processingCount) {
        return <StageContent action={<a href="#brief" className={buttonVariants({ variant: "outline" })}>
          Actualiser le brief<ArrowRight aria-hidden="true" /></a>} />;
      }
      return <JourneyStageContent stage="cadrage" journey={journey} underStep {...props} />;
    case "preparation":
      // The row says the reading waits or did not start; the reason says why and what to do.
      if (reading.phase === "waiting" || reading.phase === "held") {
        return <StageContent sentence={reading.message !== null ? <TakeoffReasonText message={reading.message} /> : <UiText value={reading.phase === "held" ? "Ouvrez le métré pour la démarrer." : "Elle démarrera d'elle-même."} />}
          action={zoneLink("Ouvrir le métré", affaireTakeoffZoneHref(props.projectId))} />;
      }
      if (!canPrepareTakeoff) {
        return <StageContent
          sentence={<UiText value="Un membre qui chiffre l'affaire doit préparer les plans." />} />;
      }
      return <StageContent sentence={<UiText value="Choisissez les plans, leur échelle et les conventions." />}
        action={zoneLink("Préparer le métré", affaireTakeoffZoneHref(props.projectId, { openOptions: true }))}
        secondary={props.currentVersion || props.canCreateEstimate
          ? <JourneyLink href={estimateHref(props.projectId, props.currentVersion)}>Chiffrer sans métré</JourneyLink> : undefined} />;
    case "lecture":
      return step.state === "blocked"
        ? <StageContent sentence={reading.message !== null ? <TakeoffReasonText message={reading.message} /> : <UiText value="Le métré indique ce qui a arrêté la lecture." />}
          action={primary("Ouvrir le métré", affaireSectionHref(props.projectId, "takeoff"))} />
        : <StageContent sentence={<UiText value="Les quantités proposées seront à valider." />}
          action={primary("Suivre la lecture", affaireSectionHref(props.projectId, "takeoff"))} />;
    case "revue":
      return <StageContent
        items={step.tasks?.length ? <StepTasks tasks={step.tasks} /> : undefined}
        action={step.href ? primary("Ouvrir la revue", step.href) : null} />;
    case "chiffrage":
      // The page's head holds the action that opens the estimate (or creates it): never a second one here.
      return props.plansError
        ? <p role="alert" className="text-sm">Les métrés sont indisponibles. Rechargez la page avant de préparer la remise.</p> : null;
    case "remise":
      return <JourneyStageContent stage="remise" journey={journey} underStep {...props} />;
  }
}

/**
 * A reading that is over while the plans' summary does not describe it (or describes it still running), whether it ends
 * while the overview is open or ended between the server's two parallel reads: the summary is read once for it, so the
 * review says what the new result holds. Meanwhile the review step says it is to do, never
 * « sans écart ». A summary that describes it without the list's decisions (the page opened on another section, or a
 * dossier's poll) is read again with them once, when the overview is on view: the hub's other sections never pay it.
 */
function useFinishedReadingSummary(reading: OverviewReading, reviewed: AffaireHubPlansSummaryData | null, onView: boolean,
  reload: (() => unknown) | undefined) {
  const jobs = reading.jobs.join(" ");
  const unread = reading.phase !== "done" ? null : !reviewed ? jobs
    : reviewed.itemDecisions === undefined && onView ? `${jobs}:decisions` : null;
  // A first render that already lacks them (a summary read just before the reading ended, or a count the server could
  // not read) asks for them once, as a later change does.
  const seen = useRef<string | null>(null);
  const latestReload = useRef(reload);
  useLayoutEffect(() => { latestReload.current = reload; });
  useEffect(() => {
    if (unread === seen.current) return;
    seen.current = unread;
    if (unread !== null) latestReload.current?.();
  }, [unread]);
}

/** The list's decisions move with the members' work: asked again at most this often. */
const DECISIONS_REREAD_MS = 30_000;

/**
 * When each affaire's overview last asked for its list's decisions, and whether it was shown before in this tab: a
 * return through the browser's history restores the overview with the counts it had, so a mount after an earlier one
 * of the same affaire is a return too. The first visit reads them with the page and asks nothing more.
 */
const decisionsAsked = new Map<string, number>();
const overviewsShown = new Set<string>();

/**
 * The list's decisions, read again when the overview is shown again (another section left, a return through the
 * browser's history, the browser's tab back on view) while a finished reading's review is on the board: at most once
 * in 30 s for an affaire, never on a timer.
 */
function useDecisionsOnReturn(projectId: string, reviewed: boolean, onView: boolean, reload: (() => unknown) | undefined) {
  const latestReload = useRef(reload);
  useLayoutEffect(() => { latestReload.current = reload; });
  const key = projectId.toLowerCase();
  const wasOnView = useRef<boolean | null>(null);
  useEffect(() => {
    const ask = () => {
      // A clock set back (the device's, or a test's) never holds the next read off.
      const now = Date.now(), last = decisionsAsked.get(key) ?? 0;
      if (now >= last && now - last < DECISIONS_REREAD_MS) return;
      decisionsAsked.set(key, now);
      latestReload.current?.();
    };
    const firstRun = wasOnView.current === null;
    const shownBefore = overviewsShown.has(key);
    const returned = onView && (firstRun ? shownBefore : !wasOnView.current);
    wasOnView.current = onView;
    // The first visit's counts came with the page: it asks nothing, a later mount of the same affaire is a return.
    overviewsShown.add(key);
    if (!reviewed || !onView) return;
    if (returned) ask();
    const shown = () => { if (document.visibilityState === "visible") ask(); };
    const restored = (event: PageTransitionEvent) => { if (event.persisted) ask(); };
    document.addEventListener("visibilitychange", shown);
    window.addEventListener("pageshow", restored);
    return () => {
      document.removeEventListener("visibilitychange", shown);
      window.removeEventListener("pageshow", restored);
    };
  }, [key, onView, reviewed]);
}

/**
 * The affaire's overview, as the validated board: three tabs. « Avancement » holds « Du plan au prix » (seven steps,
 * the current one with what it asks), the dossier's pieces, the current total and the points to handle; « Activité »
 * what happened on the affaire; « Versions » its estimate versions. The tab is in the address (`tab`).
 */
export function AffaireOverview(props: AffaireOverviewProps) {
  const { projectId, intakeWorkspace, currentVersion, registerSummary, onSelectSection } = props;
  const [detail, setDetail] = useState(false);
  const { text: uiText } = useUiLanguage();
  // An analysis that starts, progresses or ends while the overview is open moves its steps without a navigation.
  const takeoffZone = useAffaireTakeoffZoneRead({ projectId, initialData: props.takeoffZone,
    enabled: props.takeoffOnView !== undefined, hold: props.takeoffOnView === false }).shown;
  const journey = buildAffaireJourney(props);
  const documents = intakeWorkspace ? intakeWorkspace.documents : null;
  const provisional = currentVersion?.status === "draft" && (journey.needsPricing || journey.missingPrices > 0);
  const version: OverviewVersion | null = currentVersion
    ? { ...currentVersion, totalHtCents: props.totalHtCents ?? 0 } : null;
  // The takeoff zone's own rule for this member (the preparation's write rule), never in a director's review.
  const canPrepareTakeoff = !props.readOnlyReview && takeoffZone?.canOperate === true;
  const stepInput = {
    projectId, journey, documents, briefDraft: intakeWorkspace?.briefDraft ?? null, takeoffEnabled: props.takeoffEnabled ?? false,
    plansError: props.plansError, plansSummary: props.plansSummary, takeoffZone, currentVersion: version, lineCount: props.lineCount, deadline: props.submissionDeadlineAt ?? dossierDeadline(documents),
    canPrepareTakeoff, canCreateEstimate: props.canCreateEstimate ?? false,
  };
  const steps = buildOverviewSteps(stepInput);
  const reading = overviewReading(stepInput);
  const reviewed = readingSummary(reading, props.plansSummary);
  const onView = props.takeoffOnView === true;
  useFinishedReadingSummary(reading, reviewed, onView, props.reloadPlansSummary);
  // A count the summary lacks is the hook above's to ask; this one reads a known count again.
  useDecisionsOnReturn(projectId, reviewed !== null && reviewed.itemDecisions !== undefined, onView, props.reloadPlansSummary);
  const currentIndex = steps.findIndex((step) => step.state === "current" || step.state === "blocked");

  const alertDecision = useDirectionAlertDecision();
  const { onTabChange } = props;
  const focusAlertsRequest = props.focusAlertsRequest ?? 0;
  // The hub's alerts line opens the overview on its alerts: they stand in « Avancement ».
  useEffect(() => { if (focusAlertsRequest > 0) onTabChange("avancement"); }, [focusAlertsRequest, onTabChange]);
  const submission = props.section === "submission";
  useDirectionAlertFocus(props.tab === "avancement" && !submission ? props.directionAlerts ?? [] : [], focusAlertsRequest);
  const missingCategories = (intakeWorkspace?.missingPieces ?? []).filter(piece =>
    !registerSummary?.briefPoints?.some(point => point.code === piece.code && point.documentDecision &&
      isAffaireRegisterEntryResolved(point.status)));
  const listed = registerPoints(projectId, props.registerEntries, missingCategories, intakeWorkspace?.briefDraft?.assumptions);
  const critical = registerSummary?.criticalOpenCount ?? 0;
  const openCount = Math.max(registerSummary?.openQuestionsCount ?? 0, listed.openCount);
  const criticalCategoryMissing = missingCategories.some((piece) => piece.severity === "critical");
  const hidden = new Set(props.hiddenExceptionIds ?? []);
  const exceptions = buildPilotageExceptions({ ...props, allowSurfaceActions: Boolean(props.onOpenSurface) })
    .filter((item) => /^(register|takeoff|dpgf)/.test(item.id))
    // A register summary gives way to its points once they are all listed one by one, never before.
    .filter((item) => !registerSummaryListed(item.id, registerSummary, listed))
    // The hub hides the plan launch its dominant action outranks or already carries (getAffaireHubHiddenPilotageExceptionIds).
    .filter((item) => !(/^(takeoff|dpgf)/.test(item.id) && hidden.has(item.id)));
  const blockingTag = (severity: "critical" | "warning" | "info") => severity === "critical" ? BLOCKING_TAG : undefined;
  const allPoints: NumberedItem[] = [
    ...listed.items,
    ...(missingCategories.length > 0 && props.onOpenSurface && !listed.hasOpenMissingPiece && critical === 0 ? [{
      id: "missing-pieces",
      title: uiText("Pièces complémentaires"),
      sentence: criticalCategoryMissing ? uiText("Le dossier reste incomplet sur des pièces critiques.") : undefined,
      tag: criticalCategoryMissing ? BLOCKING_TAG : undefined,
      action: <JourneyAction action={{ kind: "surface", label: uiText("Ajouter d'autres pièces"), surfaceId: "intake-upload" }} onOpenSurface={props.onOpenSurface} />,
    }] : []),
    ...exceptions.map((item) => ({
      id: item.id, title: item.title, sentence: item.summary, tag: blockingTag(item.severity),
      action: <JourneyAction action={item.action} onOpenSurface={props.onOpenSurface} />,
    })),
    ...(props.directionAlerts ?? []).map((alert) => {
      const point = directionAlertPoint(alert, alertDecision);
      // Once decided, its tag says how (« Assumée », « Fausse alerte »).
      return alert.status === "to_process" ? { ...point, tag: blockingTag(alert.level) } : point;
    }),
  ];
  // What blocks comes first, wherever it comes from.
  const blocks = (point: NumberedItem) => point.tag === BLOCKING_TAG;
  const points = [...allPoints.filter(blocks), ...allPoints.filter((point) => !blocks(point))];
  const plansReceived = keptDocuments(documents).filter(doc => doc.detectedCategory === "plans").length;
  const plansReady = props.plansSummary?.planFileCount ?? 0;
  const importedLines = props.structureMode?.importedLineCount ?? 0;
  const received = plansReceived === plansReady ? (plansReceived ? plural(plansReceived, "reçu", "reçus") : "Aucun")
    : [documents === null ? null : plural(plansReceived, "reçu", "reçus"), plural(plansReady, "synchronisé", "synchronisés")].filter(Boolean).join(" - ");
  // Where the affaire stands, each fact once: what the current step's own action says, and what the total's card says
  // (no estimate, no line), is left to them.
  const current = steps[currentIndex]?.id;
  const noPiece = documents !== null && keptDocuments(documents).length === 0;
  const statuses = ([
    noPiece && current === "pieces" ? null
      : ["Pièces", documents === null ? "Indisponibles" : journey.waitingCount ? `${journey.waitingCount} à classer`
        : journey.reviewCount ? `${journey.reviewCount} à vérifier`
        : journey.processingCount ? "En traitement" : noPiece ? "Aucune" : plural(keptDocuments(documents).length, "reçue", "reçues")],
    current === "brief" && (intakeWorkspace?.briefOutdated || !intakeWorkspace?.briefDraft) ? null
      : ["Brief", documents === null ? "Indisponible" : intakeWorkspace?.briefOutdated ? "À actualiser" : journey.briefConfirmed ? "Confirmé"
        : intakeWorkspace?.briefDraft ? "À relire" : "À préparer"],
    noPiece && !plansReady && current === "pieces" ? null
      : !props.takeoffEnabled ? ["Métré", "Non utilisé"] : props.plansError ? ["Métré", "Indisponible"]
      : reading.phase === "running" ? ["Métré", "En cours"] : reading.phase === "done" ? ["Métré", "Lecture terminée"]
        : ["Plans", documents === null && !plansReady ? "Indisponibles" : received],
    version && props.lineCount > 0 ? ["Devis", plural(props.lineCount, "ligne", "lignes")] : null,
  ] as const).filter((status) => status !== null);
  const stepRows: Step[] = steps.map((step, index) => {
    // A step the work went past with what is left to do on it (postes waiting) stays reachable, its tasks under it.
    const leftToDo = index !== currentIndex && step.state !== "skipped" && (step.tasks?.length ?? 0) > 0;
    const startedEstimate = step.id === "chiffrage" && step.state === "upcoming" && props.lineCount > 0;
    const reachable = (step.state !== "upcoming" || leftToDo || startedEstimate) && step.href !== null;
    // « à venir » is for a step after the current one that has no words of its own.
    const ahead = step.state === "upcoming" && !step.detail && (currentIndex < 0 || index > currentIndex);
    const sharedReason = step.state === "skipped" && steps[index - 1]?.state === "skipped" && step.detail === steps[index - 1].detail;
    return {
      id: step.id,
      title: step.title,
      description: step.detail && !sharedReason ? <StepDetail detail={step.detail} /> : undefined,
      state: step.state,
      href: reachable ? step.href! : undefined,
      end: step.value ? <span className="typo-data">{step.value}</span>
        : startedEstimate ? <span className="affaire-overview-later">En cours</span>
          : ahead ? <span className="affaire-overview-later">à venir</span>
          : step.state === "skipped" ? <span className="affaire-overview-later">sans objet</span> : undefined,
      progress: step.progress,
      content: index === currentIndex
        ? <CurrentStepContent step={step} props={props} journey={journey} reading={reading} canPrepareTakeoff={canPrepareTakeoff} />
        : leftToDo ? <StepTasks tasks={step.tasks!} /> : undefined,
      contentOpen: leftToDo || undefined,
    };
  });
  const purchases = journey.showPurchases
    ? <JourneyStageContent stage="achats" journey={journey} {...props} />
    : currentVersion && (!props.finishLineSummary || props.finishLineSummary.readyToOrder.status === "unavailable")
      ? <JourneyLink href="#finish-line-orders">Consulter les commandes existantes</JourneyLink> : null;

  if (submission) return <AffaireRemisePanel {...props} />;
  return (
    <Tabs value={props.tab} onValueChange={(value) => onTabChange(value as AffaireOverviewTab)} className="affaire-overview">
      <TabsList variant="line" aria-label="Vue d'ensemble" className="affaire-overview-tabs">
        <TabsTrigger value="avancement">Avancement</TabsTrigger>
        <TabsTrigger value="activite">Activité</TabsTrigger>
        <TabsTrigger value="versions">Versions <span className="typo-data">{props.versions?.pagination.total_count ?? props.versionsCount}</span></TabsTrigger>
      </TabsList>
      <TabsContent value="avancement" keepMounted>
        <div className="affaire-overview-grid">
          <RegisterCard title="Du plan au prix" className="affaire-overview-steps"
            fact={detail ? overviewStepsFact(steps) : undefined}
            actions={<Button type="button" variant="link" size="sm" className="journey-text-action" aria-expanded={detail} onClick={() => setDetail(value => !value)}>
              {detail ? "Vue synthétique" : "Détail du parcours"}
            </Button>}>
            {detail ? <Steps label="Du plan au prix" steps={stepRows} /> : <>
              <dl className="mb-4 flex flex-wrap gap-x-12 gap-y-4 text-sm">
                {statuses.map(([label, state]) => <div key={label} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-semibold">{state}</dd>
                </div>)}
              </dl>
              {importedLines > 0 && !props.dpgfSource && <p className="text-sm text-muted-foreground">
                {plural(importedLines, "ligne issue", "lignes issues")} d&apos;une DPGF, historique d&apos;import non accessible.
              </p>}
              {props.takeoffEnabled && plansReceived > 0 && !plansReady && !props.plansError && (
                <SectionLink projectId={projectId} section="dossier" onSelect={onSelectSection}>Vérifier le classement et les zones des plans</SectionLink>
              )}
              {currentIndex >= 0 ? stepRows[currentIndex].content : null}
            </>}
            {/* The study's tools (the estimate's base, the takeoffs), folded, whatever the step. */}
            <StudyTools>{props.studyContent}</StudyTools>
            {purchases ? <div className="affaire-overview-after">{purchases}</div> : null}
          </RegisterCard>
          <div className="affaire-overview-aside">
            <OverviewTotalCard version={version} provisional={provisional} missingPrices={journey.missingPrices}
              lineCount={props.lineCount} marginPercent={props.marginPercent} marginAnalysis={props.marginAnalysis} />
            <OverviewPointsCard
              items={points}
              unavailable={registerSummary === null && points.length === 0}
              // One way to the register: this one, unless « N points à traiter au registre » stands for a list not read.
              footer={openCount > 0 && !points.some((point) => point.id === "register-open")
                ? <SectionLink projectId={projectId} section="register" onSelect={onSelectSection}>
                  {openCount > listed.items.length ? `Tous les points (${openCount})` : "Ouvrir le registre"}<ArrowRight size={14} aria-hidden="true" />
                </SectionLink> : undefined}
            />
          </div>
          {/* A dossier read without any piece has no table: its « Pièces reçues » step says so and offers to add them. */}
          <div className="affaire-overview-pieces-slot">
            {documents === null || keptDocuments(documents).length > 0 ? (
              <OverviewPiecesCard onImport={props.onImportDpgfPiece} importedDpgf={importedLines > 0 && props.dpgfSource?.importStatus === "completed" ? props.dpgfSource : null} projectId={projectId} documents={documents} onSelectSection={onSelectSection} />
            ) : null}
            {props.notesViewer && (
              <AffaireNotesCard key={projectId + ":" + props.notesViewer.id} projectId={projectId}
                onPricingSaved={props.notesViewer.onPricingSaved} briefNotes={intakeWorkspace?.briefNotes}
                generatedAt={intakeWorkspace?.briefDraft?.lastGeneratedAt}
                onOpenBrief={onSelectSection ? () => onSelectSection("dossier") : undefined}
                viewerId={props.notesViewer.id} canEdit={props.notesViewer.canEdit} registerExit={props.notesViewer.registerExit} />
            )}
          </div>
        </div>
      </TabsContent>
      <TabsContent value="activite">
        <OverviewActivityPanel pending={props.versionsPending} events={buildAffaireActivity({
          projectId, documents, briefDraft: intakeWorkspace?.briefDraft ?? null, takeoffZone, versions: props.versions,
          registerTimeline: props.registerTimeline, approvalJournal: props.approvalJournal,
        })} />
      </TabsContent>
      <TabsContent value="versions">
        <OverviewVersionsPanel versions={props.versions} pending={props.versionsPending} currentVersionId={currentVersion?.id ?? null}
          acceptedVersionId={props.acceptedVersionId} allHref={`${affaireSectionHref(projectId, "estimate")}#timeline`} />
      </TabsContent>
    </Tabs>
  );
}
