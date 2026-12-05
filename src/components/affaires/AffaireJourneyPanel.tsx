"use client";

import { AFFAIRE_INTAKE_PROCESSING_LABEL } from "@/lib/affaires/intake";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { canDecideDirectionAlert, DirectionAlertNoteForm, useDirectionAlertDecision, type DirectionAlertDecision } from "@/components/direction/DirectionAlertDecision";
import { directionAlertHref } from "@/components/direction/RiskAlertBanner";
import { JourneyPanel } from "@/components/journey/JourneyPage";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { NumberedItems, type NumberedItem } from "@/components/ui/numbered-items";
import { Steps, type StepState } from "@/components/ui/steps";
import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import type { AffaireRegisterSummary } from "@/lib/affaires/register";
import type { CockpitSurfaceId } from "@/lib/cockpit/suggestions";
import { formatEUR } from "@/lib/money";
import { buildPilotageExceptions, type PilotageAction, type PilotageExceptionSeverity } from "./AffairePilotagePanel.logic";
import { buildAffaireJourney, type JourneyInput, type JourneyStage } from "./AffaireJourneyPanel.model";
import { AffaireFinishLineActions } from "./AffaireFinishLineActions";
import { AffaireOrderDraftsPanel } from "./AffaireOrderDraftsPanel";
import "@/components/journey/journey.css";

type Props = JourneyInput & {
  projectId: string;
  projectName: string;
  registerSummary: AffaireRegisterSummary | null;
  onOpenSurface?: (surfaceId: CockpitSurfaceId) => void;
  onOpenDocuments?: () => void;
  studyContent?: ReactNode;
  hiddenExceptionIds?: string[];
  workspaceView?: "overview" | "submission";
  /** The current version's total, shown as the overview's key figure once the estimate has one. */
  totalHtCents?: number | null;
  /** The applied margin, given only where the page already shows it (expert mode). */
  marginPercent?: number | null;
  /** The direction's takeoff alerts on this affaire: points to handle like the others. */
  directionAlerts?: DirectionSyntheticAlert[];
};

/** A point's severity said in words, with the colour of the state it tells. */
const SEVERITY_TAGS: Record<PilotageExceptionSeverity, ReactNode> = {
  critical: <Badge variant="danger">Bloquant</Badge>,
  warning: <Badge variant="warning">À trancher</Badge>,
  info: <Badge variant="neutral">À noter</Badge>,
};

const ALERT_STATUS_LABELS = { assumed: "Assumée", false_positive: "Fausse alerte" } as const;

const MARGIN = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function subscribeHash(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}
const readHash = () => window.location.hash;
const emptyHash = () => "";

/**
 * A link of the journey. An anchor of the affaire page is a plain link: the browser then announces the new hash
 * (`hashchange`), which opens the section and reveals the purchases. The router changes the address without it.
 */
function JourneyLink({ href, children }: { href: string; children: ReactNode }) {
  const content = <>{children}<ArrowRight size={14} aria-hidden="true" /></>;
  return href.startsWith("#") ? <a className="journey-text-action" href={href}>{content}</a> : <Link className="journey-text-action" href={href}>{content}</Link>;
}

function JourneyAction({ action, onOpenSurface }: { action: PilotageAction; onOpenSurface?: Props["onOpenSurface"] }) {
  if (action.kind === "href") return <JourneyLink href={action.href}>{action.label}</JourneyLink>;
  return onOpenSurface ? <Button variant="link" size="sm" onClick={() => onOpenSurface(action.surfaceId)}>{action.label}<ArrowRight aria-hidden="true" /></Button> : null;
}

/**
 * A direction alert's own point: its review, and its decision as quiet actions while it can be decided. A decision
 * opens its note under the point; the status editing itself is the direction's (DirectionAlertDecision).
 */
function directionAlertPoint(alert: DirectionSyntheticAlert, decision: DirectionAlertDecision): NumberedItem {
  const editingStatus = decision.editingStatus(alert);
  const decidable = canDecideDirectionAlert(alert);
  const key = (status: string) => `${alert.alertKey}:${status}`;
  return {
    id: alert.alertKey,
    title: alert.label,
    sentence: alert.reasons.join(" "),
    tag: alert.status === "to_process" ? SEVERITY_TAGS[alert.level] : <Badge variant="neutral">{ALERT_STATUS_LABELS[alert.status]}</Badge>,
    action: <div className="affaire-point-actions">
      <JourneyLink href={directionAlertHref(alert)}>Ouvrir la revue</JourneyLink>
      {decidable && !editingStatus ? alert.status === "to_process" ? <>
        <Button variant="link" size="sm" ref={decision.triggerRef(key("assumed"))} disabled={decision.isPending}
          onClick={() => decision.open(alert, "assumed", key("assumed"))}>Assumer</Button>
        <Button variant="link" size="sm" ref={decision.triggerRef(key("false_positive"))} disabled={decision.isPending}
          onClick={() => decision.open(alert, "false_positive", key("false_positive"))}>Fausse alerte</Button>
      </> : <Button variant="link" size="sm" ref={decision.triggerRef(key("to_process"))} disabled={decision.isPending}
          onClick={() => decision.reset(alert, key("to_process"))}>Remettre à traiter</Button> : null}
    </div>,
    content: decidable && editingStatus ? <DirectionAlertNoteForm alert={alert} decision={decision}
      confirmLabel="Confirmer" confirmVariant="outline" /> : undefined,
  };
}

/** The open stage: what to do now in a sentence, its one ink action, then what else it offers. */
function StageContent({ title, sentence, action, secondary, children }: {
  title: string;
  sentence: ReactNode;
  action?: ReactNode;
  secondary?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="affaire-stage">
      <h3>{title}</h3>
      <p>{sentence}</p>
      {action || secondary ? <div className="affaire-stage-actions">{action}{secondary}</div> : null}
      {children}
    </div>
  );
}

export function AffairePilotagePanel(props: Props) {
  const { projectId, projectName, intakeWorkspace, registerSummary, currentVersion, onOpenDocuments, onOpenSurface, studyContent } = props;
  const hash = useSyncExternalStore(subscribeHash, readHash, emptyHash);
  const alertDecision = useDirectionAlertDecision();
  const journey = buildAffaireJourney({ ...props, revealPurchases: hash === "#finish-line-orders" });
  const scope = `${projectId}:${currentVersion?.id ?? "none"}:${journey.current}`;
  const [selection, setSelection] = useState<{ scope: string; hash: string; stage: JourneyStage | null } | null>(null);
  const hashStage = hash === "#finish-line-orders" && journey.showPurchases ? "achats"
    : ["#finish-line-output", "#approval"].includes(hash) && journey.canShowOutput ? "remise" : null;
  const expanded = selection?.scope === scope && selection.hash === hash ? selection.stage : hashStage ?? journey.current;
  useEffect(() => {
    if (["#finish-line-output", "#finish-line-orders"].includes(hash)) {
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
    }
  }, [hash, props.workspaceView]);
  const currentIndex = journey.stages.findIndex((stage) => stage.key === journey.current);
  const editHref = currentVersion ? `/dashboard/estimates/${currentVersion.id}${currentVersion.status === "draft" ? "/edit" : ""}` : `/dashboard/estimates/new?projectId=${projectId}`;
  const exceptions = buildPilotageExceptions({ ...props, allowSurfaceActions: Boolean(onOpenSurface) })
    .filter((item) => item.id !== "intake-review" && item.id !== "brief-confirm")
    .filter((item) => item.id !== "missing-pieces" || (registerSummary?.criticalOpenCount ?? 0) === 0);
  // The hub hides the plan launch its dominant action outranks or already carries
  // (getAffaireHubHiddenPilotageExceptionIds), e.g. behind a client clarification or a revalidation.
  const hiddenExceptionIds = new Set(props.hiddenExceptionIds ?? []);
  const points: NumberedItem[] = [
    ...exceptions.filter((item) => /^(missing|register)/.test(item.id) || (/^(takeoff|dpgf)/.test(item.id) && !hiddenExceptionIds.has(item.id)))
      .map((item) => ({
        id: item.id, title: item.title, sentence: item.summary, tag: SEVERITY_TAGS[item.severity],
        action: <JourneyAction action={item.action} onOpenSurface={onOpenSurface} />,
      })),
    // Every alert of this affaire: its groups are few (one per kind of signal), unlike the direction's portfolio.
    ...(props.directionAlerts ?? []).map((alert) => directionAlertPoint(alert, alertDecision)),
  ];
  const documents = intakeWorkspace?.documents ?? [];
  const validPlans = documents.filter((doc) => doc.uploadStatus === "uploaded" && doc.detectedCategory === "plans" && doc.classificationStatus === "classified" && !doc.isBeingDeleted).length;

  function stageContent(stage: JourneyStage) {
    if (stage === "cadrage" && !intakeWorkspace) return <StageContent title="Dossier indisponible"
      sentence="Rechargez la page pour vérifier les documents et le brief de l'affaire."
      action={<Button size="lg" onClick={() => window.location.reload()}>Recharger</Button>} />;
    if (stage === "cadrage") return <StageContent
      title={documents.length === 0 ? "Documents de l'affaire" : journey.reviewCount ? "Vérifier les documents reçus" : journey.processingCount ? AFFAIRE_INTAKE_PROCESSING_LABEL : journey.briefConfirmed ? "Dossier confirmé" : "Confirmer le brief de l'affaire"}
      sentence={journey.reviewCount ? `${journey.reviewCount} pièce${journey.reviewCount > 1 ? "s restent" : " reste"} à classer avant de confirmer le périmètre de l'étude.` : journey.processingCount ? "Le classement se poursuit. Vous pouvez consulter les pièces déjà reçues." : journey.briefConfirmed ? "Le périmètre de l'étude a été confirmé. Les documents restent consultables." : "Relisez les hypothèses, le périmètre et les pièces attendues avant de confirmer le brief."}
      action={onOpenDocuments ? <Button size="lg" onClick={onOpenDocuments}>Ouvrir les documents<ArrowRight aria-hidden="true" /></Button> : null}
      secondary={intakeWorkspace?.briefDraft && !journey.briefConfirmed && journey.reviewCount === 0 && journey.processingCount === 0 ? <JourneyAction action={onOpenSurface ? { kind: "surface", surfaceId: "brief-confirm", label: "Ouvrir le brief" } : { kind: "href", href: "#brief", label: "Consulter le brief" }} onOpenSurface={onOpenSurface} /> : null}
    />;
    if (stage === "etude") return <StageContent
      title={props.lineCount > 0 ? "Poursuivre le chiffrage" : "Structurer le devis"}
      sentence={props.lineCount > 0 ? `${props.lineCount} ligne${props.lineCount > 1 ? "s" : ""} dans la version courante. Vérifiez les quantités, les prix et les preuves utiles à l'étude.` : "Démarrez en manuel ou choisissez la base du devis selon les pièces du dossier."}
      action={<Link href={editHref} className={buttonVariants({ variant: "primary", size: "lg" })}>{currentVersion ? "Reprendre le devis" : "Créer un devis"}<ArrowRight aria-hidden="true" /></Link>}
    >
      {props.plansError ? <p role="alert">Les métrés sont indisponibles. Rechargez la page avant de préparer la remise.</p> : null}
      {studyContent ? <details className="affaire-stage-tools"><summary>Choisir la base du devis et les métrés</summary>{studyContent}</details> : null}
    </StageContent>;
    if (stage === "remise") return <StageContent
      title={journey.accepted ? "Devis accepté par le client" : currentVersion?.status === "archived" ? "Version archivée" : currentVersion?.status === "sent" ? "Devis envoyé au client" : currentVersion?.status === "sending" ? "Envoi à reprendre" : "Préparer la remise du devis"}
      sentence={journey.accepted ? "L'accord du client est enregistré sur cette version." : currentVersion?.status === "sent" ? "La réponse du client reste attendue. Retrouvez le document de cette version ci-dessous." : "Vérifiez la validation et les points bloquants, puis préparez le PDF et l'email client."}
    >
      {journey.canShowOutput ? <AffaireFinishLineActions projectId={projectId} projectName={projectName} currentVersion={currentVersion} finishLineSummary={props.finishLineSummary} /> : null}
    </StageContent>;
    return currentVersion && journey.showPurchases ? <AffaireOrderDraftsPanel projectId={projectId} currentVersion={currentVersion} allowCreate={Boolean(onOpenSurface) && (journey.accepted || hash === "#finish-line-orders")} refreshSignal={props.finishLineSummary?.readyToOrder} /> : null;
  }

  if (props.workspaceView === "submission") {
    return <section className="affaire-journey space-y-6" aria-label="Remise et commandes">
      {journey.canShowOutput ? <div className="journey-panel journey-panel-body">{stageContent("remise")}</div> : null}
      {journey.showPurchases ? stageContent("achats") : currentVersion ? <JourneyLink href="#finish-line-orders">{(props.finishLineSummary?.readyToOrder.counts?.totalSupplierLines ?? 0) > 0 ? "Préparer les achats de cette version" : "Consulter les commandes existantes"}</JourneyLink> : null}
    </section>;
  }

  const showTotal = Boolean(currentVersion) && typeof props.totalHtCents === "number" && (props.totalHtCents !== 0 || props.lineCount > 0);
  return <section className="affaire-journey affaire-pilotage" aria-label="Pilotage de l'affaire">
    {/* A plain card, not a JourneyPanel: the section already is the « Pilotage de l'affaire » region. */}
    <div className="journey-panel affaire-pilotage-main">
      <header className="journey-panel-heading"><h2>Pilotage de l&apos;affaire</h2><span>Étape {currentIndex + 1} sur {journey.stages.length}</span></header>
      <div className="journey-panel-body"><Steps
        label="Étapes de l'affaire"
        mode="expand"
        open={expanded}
        onOpenChange={(stage) => setSelection({ scope, hash, stage: stage as JourneyStage | null })}
        steps={journey.stages.map((stage, index) => {
          const done = index < currentIndex || (stage.key === "remise" && journey.issued && currentVersion?.status !== "sending");
          const available = stage.key === "etude" || index <= currentIndex || (stage.key === "achats" && journey.showPurchases);
          const state: StepState = done ? "done" : index === currentIndex ? "current" : "upcoming";
          return {
            id: stage.key,
            title: stage.label,
            description: stage.description,
            state,
            disabled: !available,
            end: <Badge variant={done ? "success" : index === currentIndex ? "info" : "neutral"}>{done ? "Terminé" : stage.key === "achats" && !journey.accepted ? hash === "#finish-line-orders" ? "Préparation" : "Existants" : index === currentIndex ? "En cours" : "À venir"}</Badge>,
            content: available ? stageContent(stage.key) : undefined,
          };
        })}
      /></div>
    </div>
    <div className="affaire-pilotage-aside">
      <JourneyPanel headingId="affaire-pilotage-facts" title="Repères du dossier">
        <div className="journey-panel-body affaire-pilotage-facts">
          <DefinitionList items={[
            { term: "Documents reçus", value: intakeWorkspace ? `${documents.length} pièce${documents.length > 1 ? "s" : ""}` : "Indisponible" },
            { term: "Plans confirmés", value: intakeWorkspace ? `${validPlans} plan${validPlans > 1 ? "s" : ""}` : "Indisponible" },
            { term: "Brief", value: !intakeWorkspace ? "Indisponible" : journey.briefConfirmed ? "Confirmé" : intakeWorkspace.briefDraft ? "À confirmer" : "Non renseigné" },
          ]} />
          {intakeWorkspace?.briefDraft ? <JourneyLink href="#brief">Consulter le brief</JourneyLink> : null}
          {currentVersion && !journey.showPurchases && (!props.finishLineSummary || props.finishLineSummary.readyToOrder.status === "unavailable") ? <JourneyLink href="#finish-line-orders">Consulter les commandes existantes</JourneyLink> : null}
        </div>
      </JourneyPanel>
      {showTotal ? <div className="journey-panel journey-panel-body">
        <KeyFigure label="Total HT" value={formatEUR(props.totalHtCents ?? 0)}
          note={typeof props.marginPercent === "number" ? `Marge ${MARGIN.format(props.marginPercent)} %` : undefined} />
      </div> : null}
      {points.length > 0 ? <JourneyPanel headingId="affaire-pilotage-points" title="Points à traiter" actions={<span>{points.length}</span>}>
        <div className="journey-panel-body affaire-points">
          <NumberedItems label="Points à traiter" items={points} />
        </div>
      </JourneyPanel> : null}
    </div>
  </section>;
}
