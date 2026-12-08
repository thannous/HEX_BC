"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { useDirectionAlertDecision } from "@/components/direction/DirectionAlertDecision";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { buttonVariants } from "@/components/ui/button";
import { type NumberedItem } from "@/components/ui/numbered-items";
import { RegisterCard } from "@/components/ui/register-card";
import { Steps, type Step } from "@/components/ui/steps";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import { affaireTakeoffZoneHref, type AffaireOverviewTab, type AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";
import type { AffaireRegisterEntry, AffaireRegisterSummary, AffaireRegisterTimelineEvent } from "@/lib/affaires/register";
import { affaireSectionHref } from "@/lib/affaires/sections";
import type { AffaireHubMarginCardData, AffaireHubTimelineResult } from "@/lib/affaires/server";
import type { EstimateApprovalDecisionJournal } from "@/lib/estimates/approval-decision-journal";
import type { AffaireTakeoffZoneData } from "@/lib/takeoff/affaire-takeoff-zone";
import { plural } from "@/lib/text/plural";
import { useUiLanguage } from "@/components/i18n/ui-copy";

import { buildPilotageExceptions } from "./AffairePilotagePanel.logic";
import { directionAlertPoint, SEVERITY_TAGS, useDirectionAlertFocus } from "./AffaireDirectionAlerts";
import { buildAffaireJourney } from "./AffaireJourneyPanel.model";
import {
  AffaireRemisePanel, JourneyAction, JourneyLink, JourneyStageContent, StageContent, StudyTools, type JourneyStageProps,
} from "./AffaireJourneyPanel";
import {
  buildOverviewSteps, dossierDeadline, estimateHref, keptDocuments, overviewReading, overviewStepsFact, readingSummary,
  type OverviewReading, type OverviewStep, type OverviewVersion,
} from "./AffaireOverview.model";
import {
  OverviewPiecesCard, OverviewPointsCard, OverviewTotalCard, registerPoints, registerSummaryListed, SectionLink,
} from "./AffaireOverviewCards";
import { AffaireOverviewAddPieces } from "./AffaireOverviewAddPieces";
import { buildAffaireActivity, OverviewActivityPanel, OverviewVersionsPanel } from "./AffaireOverviewHistory";
import { affaireManualEstimateHref } from "./useAffairePieceSources";
import { useAffaireTakeoffZoneRead } from "./useAffaireTakeoffZoneRead";
import { criticalCountLabel } from "./affaire-page-navigation";
import "./AffaireOverview.css";

export type AffaireOverviewProps = JourneyStageProps & {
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

/** What the current step asks now: its sentence and its one ink action, the action only for a member it is open to. */
function CurrentStepContent({ step, props, journey, reading, canPrepareTakeoff }: {
  step: OverviewStep;
  props: AffaireOverviewProps;
  journey: ReturnType<typeof buildAffaireJourney>;
  reading: OverviewReading;
  canPrepareTakeoff: boolean;
}) {
  const zoneLink = (label: string, href: string) => canPrepareTakeoff
    ? <Link href={href} className={buttonVariants({ variant: "primary", size: "lg" })}>{label}<ArrowRight aria-hidden="true" /></Link> : null;
  switch (step.id) {
    case "pieces":
      // A dossier read without any piece: its step offers the dossier's sources in small, the full step staying the dossier's.
      if (props.freshStart && props.intakeWorkspace && keptDocuments(props.intakeWorkspace.documents).length === 0) {
        return <AffaireOverviewAddPieces projectId={props.projectId}
          canAddPieces={!props.readOnlyReview && props.canAddPieces === true}
          manualEstimateHref={!props.readOnlyReview && (props.currentVersion || props.canCreateEstimate)
            ? affaireManualEstimateHref(props.projectId, props.currentVersion) : null} />;
      }
      return <JourneyStageContent stage="cadrage" journey={journey} {...props} />;
    case "brief":
      return <JourneyStageContent stage="cadrage" journey={journey} {...props} />;
    case "preparation":
      if (reading.phase === "waiting" || reading.phase === "held") {
        return <StageContent title={reading.phase === "held" ? "Lecture non démarrée" : "Lecture en attente"} sentence={reading.message}
          action={zoneLink("Ouvrir le métré", affaireTakeoffZoneHref(props.projectId))} />;
      }
      if (!canPrepareTakeoff) {
        return <StageContent title="Préparation du métré"
          sentence="Les plans attendent leur préparation : un membre qui chiffre l’affaire choisit les plans à lire, leur échelle et les conventions." />;
      }
      return <StageContent title="Préparer le métré" sentence="Choisissez les plans à lire, leur échelle et les conventions avant la lecture."
        action={zoneLink("Préparer le métré", affaireTakeoffZoneHref(props.projectId, { openOptions: true }))}
        secondary={props.currentVersion || props.canCreateEstimate
          ? <JourneyLink href={estimateHref(props.projectId, props.currentVersion)}>Chiffrer sans métré</JourneyLink> : undefined} />;
    case "lecture":
      return <StageContent title={step.state === "blocked" ? "Lecture arrêtée" : "Lecture des plans en cours"} sentence={step.detail}
        action={<Link href={affaireSectionHref(props.projectId, "takeoff")} className={buttonVariants({ variant: "primary", size: "lg" })}>
          {step.state === "blocked" ? "Ouvrir le métré" : "Suivre la lecture"}<ArrowRight aria-hidden="true" /></Link>} />;
    case "revue":
      return <StageContent title="Revoir les quantités" sentence={`${step.detail}. Vérifiez les quantités proposées avant de les envoyer au devis.`}
        action={step.href ? <Link href={step.href} className={buttonVariants({ variant: "primary", size: "lg" })}>Revoir les quantités<ArrowRight aria-hidden="true" /></Link> : null} />;
    case "chiffrage":
      return <JourneyStageContent stage="etude" journey={journey} {...props} />;
    case "remise":
      return <JourneyStageContent stage="remise" journey={journey} {...props} />;
  }
}

/**
 * A reading that ends while the overview is open, with analyses the plans' summary does not describe: the summary is read
 * once, on that change only (never at the first render, whose summary the server read beside its zone), so the review
 * says what the new result holds. Meanwhile the review step says it is to do, never « sans écart ».
 */
function useFinishedReadingSummary(reading: OverviewReading, described: boolean, reload: (() => unknown) | undefined) {
  const unread = reading.phase === "done" && !described ? reading.jobs.join(" ") : null;
  const seen = useRef(unread);
  useEffect(() => {
    if (unread === seen.current) return;
    seen.current = unread;
    if (unread !== null) reload?.();
  }, [reload, unread]);
}

/**
 * The affaire's overview, as the validated board: three tabs. « Avancement » holds « Du plan au prix » (seven steps,
 * the current one with what it asks), the dossier's pieces, the current total and the points to handle; « Activité »
 * what happened on the affaire; « Versions » its estimate versions. The tab is in the address (`tab`).
 */
export function AffaireOverview(props: AffaireOverviewProps) {
  const { projectId, intakeWorkspace, currentVersion, registerSummary, onSelectSection } = props;
  const { text: uiText } = useUiLanguage();
  // An analysis that starts, progresses or ends while the overview is open moves its steps without a navigation.
  const takeoffZone = useAffaireTakeoffZoneRead({ projectId, initialData: props.takeoffZone,
    enabled: props.takeoffOnView !== undefined, hold: props.takeoffOnView === false }).shown;
  const journey = buildAffaireJourney(props);
  const documents = intakeWorkspace ? intakeWorkspace.documents : null;
  const version: OverviewVersion | null = currentVersion
    ? { ...currentVersion, totalHtCents: props.totalHtCents ?? 0 } : null;
  // The takeoff zone's own rule for this member (the preparation's write rule), never in a director's review.
  const canPrepareTakeoff = !props.readOnlyReview && takeoffZone?.canOperate === true;
  const stepInput = {
    projectId, journey, documents, briefDraft: intakeWorkspace?.briefDraft ?? null, takeoffEnabled: props.takeoffEnabled ?? false,
    plansSummary: props.plansSummary, takeoffZone, currentVersion: version, lineCount: props.lineCount, deadline: dossierDeadline(documents),
    canPrepareTakeoff, canCreateEstimate: props.canCreateEstimate ?? false,
  };
  const steps = buildOverviewSteps(stepInput);
  const reading = overviewReading(stepInput);
  useFinishedReadingSummary(reading, readingSummary(reading, props.plansSummary) !== null, props.reloadPlansSummary);
  const currentIndex = steps.findIndex((step) => step.state === "current" || step.state === "blocked");

  const alertDecision = useDirectionAlertDecision();
  const { onTabChange } = props;
  const focusAlertsRequest = props.focusAlertsRequest ?? 0;
  // The hub's alerts line opens the overview on its alerts: they stand in « Avancement ».
  useEffect(() => { if (focusAlertsRequest > 0) onTabChange("avancement"); }, [focusAlertsRequest, onTabChange]);
  const submission = props.section === "submission";
  useDirectionAlertFocus(props.tab === "avancement" && !submission ? props.directionAlerts ?? [] : [], focusAlertsRequest);
  const missingCategories = intakeWorkspace?.missingPieces ?? [];
  const listed = registerPoints(projectId, props.registerEntries, missingCategories);
  const critical = registerSummary?.criticalOpenCount ?? 0;
  const criticalCategoryMissing = missingCategories.some((piece) => piece.severity === "critical");
  const hidden = new Set(props.hiddenExceptionIds ?? []);
  const exceptions = buildPilotageExceptions({ ...props, allowSurfaceActions: Boolean(props.onOpenSurface) })
    .filter((item) => /^(register|takeoff|dpgf)/.test(item.id))
    // A register summary gives way to its points once they are all listed one by one, never before.
    .filter((item) => !registerSummaryListed(item.id, registerSummary, listed))
    // The hub hides the plan launch its dominant action outranks or already carries (getAffaireHubHiddenPilotageExceptionIds).
    .filter((item) => !(/^(takeoff|dpgf)/.test(item.id) && hidden.has(item.id)));
  const points: NumberedItem[] = [
    ...listed.items,
    ...(missingCategories.length > 0 && props.onOpenSurface && !listed.hasOpenMissingPiece && critical === 0 ? [{
      id: "missing-pieces",
      title: uiText("Pièces complémentaires"),
      sentence: criticalCategoryMissing
        ? uiText("Le dossier reste incomplet sur des pièces critiques.")
        : uiText("Le dossier peut avancer, mais certaines pièces restent utiles pour fiabiliser la suite."),
      tag: SEVERITY_TAGS[criticalCategoryMissing ? "critical" : "info"],
      action: <JourneyAction action={{ kind: "surface", label: uiText("Ajouter d’autres pièces"), surfaceId: "intake-upload" }} onOpenSurface={props.onOpenSurface} />,
    }] : []),
    ...exceptions.map((item) => ({
      id: item.id, title: item.title, sentence: item.summary, tag: SEVERITY_TAGS[item.severity],
      action: <JourneyAction action={item.action} onOpenSurface={props.onOpenSurface} />,
    })),
    ...(props.directionAlerts ?? []).map((alert) => directionAlertPoint(alert, alertDecision)),
  ];
  const moreRegisterPoints = Math.max(registerSummary?.openQuestionsCount ?? 0, listed.openCount) - listed.items.length;

  const stepRows: Step[] = steps.map((step, index) => {
    const reachable = step.state !== "upcoming" && step.href !== null;
    // « à venir » is for the steps after the current one; one left behind it says its own words.
    const ahead = step.state === "upcoming" && (currentIndex < 0 || index > currentIndex);
    return {
      id: step.id,
      title: step.title,
      description: step.detail,
      state: step.state,
      href: reachable ? step.href! : undefined,
      end: step.value ? <span className="typo-data">{step.value}</span>
        : ahead ? <span className="affaire-overview-later">à venir</span>
          : step.state === "skipped" ? <span className="affaire-overview-later">sans objet</span> : undefined,
      progress: step.progress,
      content: index === currentIndex
        ? <CurrentStepContent step={step} props={props} journey={journey} reading={reading} canPrepareTakeoff={canPrepareTakeoff} /> : undefined,
    };
  });
  const purchases = journey.showPurchases
    ? <JourneyStageContent stage="achats" journey={journey} {...props} />
    : currentVersion && (!props.finishLineSummary || props.finishLineSummary.readyToOrder.status === "unavailable")
      ? <JourneyLink href="#finish-line-orders">Consulter les commandes existantes</JourneyLink> : null;

  if (submission) return <AffaireRemisePanel {...props} />;
  return (
    <Tabs value={props.tab} onValueChange={(value) => onTabChange(value as AffaireOverviewTab)} className="affaire-overview">
      <TabsList variant="line" aria-label="Vue d’ensemble" className="affaire-overview-tabs">
        <TabsTrigger value="avancement">Avancement</TabsTrigger>
        <TabsTrigger value="activite">Activité</TabsTrigger>
        <TabsTrigger value="versions">Versions <span className="typo-data">{props.versionsCount}</span></TabsTrigger>
      </TabsList>
      <TabsContent value="avancement" keepMounted>
        <div className="affaire-overview-grid">
          <RegisterCard title="Du plan au prix" className="affaire-overview-steps"
            fact={overviewStepsFact(steps)}>
            <Steps label="Du plan au prix" steps={stepRows} />
            {/* The study's tools (the estimate's base, the takeoffs), folded, whatever the step. */}
            <StudyTools>{props.studyContent}</StudyTools>
            {purchases ? <div className="affaire-overview-after">{purchases}</div> : null}
          </RegisterCard>
          <div className="affaire-overview-aside">
            <OverviewTotalCard version={version} lineCount={props.lineCount} marginPercent={props.marginPercent} marginAnalysis={props.marginAnalysis} />
            <OverviewPointsCard
              fact={critical > 0 ? criticalCountLabel(critical) : registerSummary === null && points.length === 0 ? undefined
                : plural(points.length, "ouvert", "ouverts")}
              items={points}
              unavailable={registerSummary === null && points.length === 0}
              footer={moreRegisterPoints > 0 || listed.items.length > 0
                ? <SectionLink projectId={projectId} section="register" onSelect={onSelectSection}>
                  {moreRegisterPoints > 0 ? `Tous les points (${moreRegisterPoints} de plus)` : "Ouvrir le registre"}<ArrowRight size={14} aria-hidden="true" />
                </SectionLink> : undefined}
            />
          </div>
          {/* A dossier read without any piece has no table: its « Pièces reçues » step says so and offers to add them. */}
          {documents === null || keptDocuments(documents).length > 0 ? <div className="affaire-overview-pieces-slot">
            <OverviewPiecesCard projectId={projectId} documents={documents} onSelectSection={onSelectSection} />
          </div> : null}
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
