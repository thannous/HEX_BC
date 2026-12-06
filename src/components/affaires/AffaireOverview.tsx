"use client";

import { useEffect, type ReactNode } from "react";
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
import { describeAffaireTakeoffRequest, type AffaireTakeoffZoneData } from "@/lib/takeoff/affaire-takeoff-zone";
import { plural } from "@/lib/text/plural";

import { buildPilotageExceptions } from "./AffairePilotagePanel.logic";
import { directionAlertPoint, SEVERITY_TAGS, useDirectionAlertFocus } from "./AffaireDirectionAlerts";
import { buildAffaireJourney } from "./AffaireJourneyPanel.model";
import {
  AffaireRemisePanel, JourneyAction, JourneyLink, JourneyStageContent, StageContent, StudyTools, type JourneyStageProps,
} from "./AffaireJourneyPanel";
import { buildOverviewSteps, dossierDeadline, estimateHref, type OverviewStep, type OverviewVersion } from "./AffaireOverview.model";
import { OverviewPiecesCard, OverviewPointsCard, OverviewTotalCard, registerPoints, SectionLink } from "./AffaireOverviewCards";
import { buildAffaireActivity, OverviewActivityPanel, OverviewVersionsPanel } from "./AffaireOverviewHistory";
import { criticalCountLabel } from "./affaire-page-navigation";
import "./AffaireOverview.css";

/** The register's summed points, listed one by one here when the register's entries are known. */
const REGISTER_SUMMED = new Set(["register-critical", "register-clarify", "register-open"]);

export type AffaireOverviewProps = JourneyStageProps & {
  registerSummary: AffaireRegisterSummary | null;
  registerEntries: readonly AffaireRegisterEntry[];
  registerTimeline: readonly AffaireRegisterTimelineEvent[];
  approvalJournal: EstimateApprovalDecisionJournal | null;
  takeoffZone: AffaireTakeoffZoneData | null;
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
};

/** What the current step asks now: its sentence and its one ink action. */
function CurrentStepContent({ step, props, journey }: { step: OverviewStep; props: AffaireOverviewProps; journey: ReturnType<typeof buildAffaireJourney> }) {
  const request = props.takeoffZone?.request ?? null;
  switch (step.id) {
    case "pieces":
    case "brief":
      return <JourneyStageContent stage="cadrage" journey={journey} {...props} />;
    case "preparation":
      return <StageContent title="Préparer le métré" sentence="Choisissez les plans à lire, leur échelle et les conventions avant la lecture."
        action={<Link href={affaireTakeoffZoneHref(props.projectId, { openOptions: true })} className={buttonVariants({ variant: "primary", size: "lg" })}>Préparer le métré<ArrowRight aria-hidden="true" /></Link>}
        secondary={<JourneyLink href={estimateHref(props.projectId, props.currentVersion)}>Chiffrer sans métré</JourneyLink>} />;
    case "lecture":
      return <StageContent title={step.state === "blocked" ? "Lecture arrêtée" : "Lecture des plans en cours"}
        sentence={step.state === "blocked" ? step.detail : request ? describeAffaireTakeoffRequest(request).message ?? step.detail : step.detail}
        action={<Link href={affaireSectionHref(props.projectId, "takeoff")} className={buttonVariants({ variant: "primary", size: "lg" })}>Suivre la lecture<ArrowRight aria-hidden="true" /></Link>} />;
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
 * The affaire's overview, as the validated board: three tabs. « Avancement » holds « Du plan au prix » (seven steps,
 * the current one with what it asks), the dossier's pieces, the current total and the points to handle; « Activité »
 * what happened on the affaire; « Versions » its estimate versions. The tab is in the address (`tab`).
 */
export function AffaireOverview(props: AffaireOverviewProps) {
  const { projectId, intakeWorkspace, currentVersion, takeoffZone, registerSummary, onSelectSection } = props;
  const journey = buildAffaireJourney(props);
  const documents = intakeWorkspace ? intakeWorkspace.documents : null;
  const version: OverviewVersion | null = currentVersion
    ? { ...currentVersion, totalHtCents: props.totalHtCents ?? 0 } : null;
  const steps = buildOverviewSteps({
    projectId, journey, documents, briefDraft: intakeWorkspace?.briefDraft ?? null, takeoffEnabled: props.takeoffEnabled ?? false,
    plansSummary: props.plansSummary, takeoffZone, currentVersion: version, lineCount: props.lineCount, deadline: dossierDeadline(documents),
  });
  const currentIndex = steps.findIndex((step) => step.state === "current" || step.state === "blocked");
  const doneCount = steps.filter((step) => step.state === "done").length;

  const alertDecision = useDirectionAlertDecision();
  const { onTabChange } = props;
  const focusAlertsRequest = props.focusAlertsRequest ?? 0;
  // The hub's alerts line opens the overview on its alerts: they stand in « Avancement ».
  useEffect(() => { if (focusAlertsRequest > 0) onTabChange("avancement"); }, [focusAlertsRequest, onTabChange]);
  const submission = props.section === "submission";
  useDirectionAlertFocus(props.tab === "avancement" && !submission ? props.directionAlerts ?? [] : [], focusAlertsRequest);
  const listed = registerPoints(projectId, props.registerEntries);
  const hidden = new Set(props.hiddenExceptionIds ?? []);
  const exceptions = buildPilotageExceptions({ ...props, allowSurfaceActions: Boolean(props.onOpenSurface) })
    .filter((item) => /^(missing|register|takeoff|dpgf)/.test(item.id))
    .filter((item) => item.id !== "missing-pieces" || (registerSummary?.criticalOpenCount ?? 0) === 0)
    .filter((item) => !(listed.items.length > 0 && REGISTER_SUMMED.has(item.id)))
    // The hub hides the plan launch its dominant action outranks or already carries (getAffaireHubHiddenPilotageExceptionIds).
    .filter((item) => !(/^(takeoff|dpgf)/.test(item.id) && hidden.has(item.id)));
  const points: NumberedItem[] = [
    ...listed.items,
    ...exceptions.map((item) => ({
      id: item.id, title: item.title, sentence: item.summary, tag: SEVERITY_TAGS[item.severity],
      action: <JourneyAction action={item.action} onOpenSurface={props.onOpenSurface} />,
    })),
    ...(props.directionAlerts ?? []).map((alert) => directionAlertPoint(alert, alertDecision)),
  ];
  const critical = registerSummary?.criticalOpenCount ?? 0;
  const moreRegisterPoints = Math.max(registerSummary?.openQuestionsCount ?? 0, listed.openCount) - listed.items.length;

  const stepRows: Step[] = steps.map((step, index) => {
    const reachable = step.state !== "upcoming" && step.href !== null;
    return {
      id: step.id,
      title: step.title,
      description: step.detail,
      state: step.state,
      href: reachable ? step.href! : undefined,
      end: step.value ? <span className="typo-data">{step.value}</span>
        : step.state === "upcoming" ? <span className="affaire-overview-later">à venir</span> : undefined,
      progress: step.progress,
      content: index === currentIndex ? <CurrentStepContent step={step} props={props} journey={journey} /> : undefined,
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
            fact={currentIndex >= 0 ? `Étape ${currentIndex + 1} sur ${steps.length}` : `${doneCount} étapes sur ${steps.length} faites`}>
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
          <div className="affaire-overview-pieces-slot">
            <OverviewPiecesCard projectId={projectId} documents={documents} onSelectSection={onSelectSection} />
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
