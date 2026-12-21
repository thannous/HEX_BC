"use client";

import { UiText } from "@/components/i18n/ui-copy";
import { AFFAIRE_INTAKE_PROCESSING_LABEL } from "@/lib/affaires/intake";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { affaireSectionHref } from "@/lib/affaires/sections";
import { Button, buttonVariants } from "@/components/ui/button";
import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import type { CockpitSurfaceId } from "@/lib/cockpit/suggestions";
import type { PilotageAction } from "./AffairePilotagePanel.logic";
import { AffaireDirectionAlertsPanel } from "./AffaireDirectionAlerts";
import { buildAffaireJourney, type JourneyInput, type JourneyStage } from "./AffaireJourneyPanel.model";
import { AffaireFinishLineActions } from "./AffaireFinishLineActions";
import { AffaireOrderDraftsPanel } from "./AffaireOrderDraftsPanel";
import { estimateHref } from "./AffaireOverview.model";
import "@/components/journey/journey.css";

export type JourneyStageProps = JourneyInput & {
  projectId: string;
  projectName: string;
  /** TI-768: the e-mail of the affaire's interlocutor, the recipient « Préparer l'envoi » proposes. */
  recipientEmail?: string | null;
  onOpenSurface?: (surfaceId: CockpitSurfaceId) => void;
  onOpenDocuments?: () => void;
  studyContent?: ReactNode;
  /** The page has not read its address (its hash) yet: the purchases hold their first read (AffaireOrderDraftsPanel). */
  addressPending?: boolean;
};

function subscribeHash(callback: () => void) {
  window.addEventListener("hashchange", callback);
  return () => window.removeEventListener("hashchange", callback);
}
const readHash = () => window.location.hash;
const emptyHash = () => "";

/** The page's hash, read again when the browser announces a new one; empty on the server. */
export function usePageHash() {
  return useSyncExternalStore(subscribeHash, readHash, emptyHash);
}

/**
 * A link of the journey. An anchor of the affaire page is a plain link: the browser then announces the new hash
 * (`hashchange`), which opens the section and reveals the purchases. The router changes the address without it.
 */
export function JourneyLink({ href, children }: { href: string; children: ReactNode }) {
  const content = <>{children}<ArrowRight size={14} aria-hidden="true" /></>;
  return href.startsWith("#") ? <a className="journey-text-action" href={href}>{content}</a> : <Link className="journey-text-action" href={href}>{content}</Link>;
}

export function JourneyAction({ action, onOpenSurface }: { action: PilotageAction; onOpenSurface?: JourneyStageProps["onOpenSurface"] }) {
  if (action.kind === "href") return <JourneyLink href={action.href}>{action.label}</JourneyLink>;
  return onOpenSurface ? <Button variant="link" size="sm" onClick={() => onOpenSurface(action.surfaceId)}>{action.label}<ArrowRight aria-hidden="true" /></Button> : null;
}

/**
 * The open stage: what to do now in a sentence (or a list, `items`), its one ink action, then what else it offers.
 * Without a title under a step of the overview, whose row already names it.
 */
export function StageContent({ title, sentence, items, action, secondary, children }: {
  title?: string;
  sentence?: ReactNode;
  items?: ReactNode;
  action?: ReactNode;
  secondary?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="affaire-stage">
      {title ? <h3>{title}</h3> : null}
      {sentence ? <p>{sentence}</p> : null}
      {items}
      {action || secondary ? <div className="affaire-stage-actions">{action}{secondary}</div> : null}
      {children}
    </div>
  );
}

/** The study's tools (the estimate's base and the takeoffs), folded under the step that leads the study. */
export function StudyTools({ children }: { children?: ReactNode }) {
  return children ? <details className="affaire-stage-tools"><summary>Choisir la base du devis et les métrés</summary>{children}</details> : null;
}

/**
 * What a stage of the affaire asks now: the dossier and its brief (cadrage), the estimate (étude), the remise and its
 * documents, the purchases. Shared by the overview's current step and the remise section. `underStep`: under a step's
 * row, which already says the stage and where it stands, it has no title and its sentence only adds what is left to do.
 */
export function JourneyStageContent({ stage, journey, hash = "", underStep = false, ...props }: JourneyStageProps & {
  stage: JourneyStage;
  journey: ReturnType<typeof buildAffaireJourney>;
  hash?: string;
  underStep?: boolean;
}) {
  const titled = (title: string) => underStep ? undefined : title;
  const { projectId, projectName, intakeWorkspace, currentVersion, onOpenDocuments, onOpenSurface } = props;
  const documents = intakeWorkspace?.documents ?? [];
  if (stage === "cadrage" && !intakeWorkspace) return <StageContent title={titled("Dossier indisponible")}
    sentence="Rechargez la page pour vérifier les documents et le brief de l'affaire."
    action={<Button size="lg" onClick={() => window.location.reload()}>Recharger</Button>} />;
  if (stage === "cadrage" && journey.waitingCount > 0) {
    return <StageContent title={titled("Pièces à classer")}
      sentence="Classez les nouvelles pièces avant de revoir le brief."
      action={onOpenDocuments ? <Button size="lg" onClick={onOpenDocuments}>Ouvrir les documents<ArrowRight aria-hidden="true" /></Button>
        : <JourneyLink href={affaireSectionHref(projectId, "dossier")}>Voir le dossier</JourneyLink>} />;
  }
  if (stage === "cadrage" && intakeWorkspace?.briefOutdated && !journey.reviewCount && !journey.processingCount) {
    return <StageContent title={titled("Brief à actualiser")}
      sentence="Actualisez le brief avant le métré pour reprendre le dossier, les notes de chiffrage et les décisions du registre."
      action={<JourneyLink href="#brief">Actualiser le brief</JourneyLink>} />;
  }
  if (stage === "cadrage" && intakeWorkspace?.briefDraft && !journey.briefConfirmed &&
    !journey.reviewCount && !journey.processingCount) {
    return <StageContent title={titled("Vérifier le périmètre")}
      sentence={intakeWorkspace.briefDraft.scope[0] || "Vérifiez les lots, les hypothèses et les pièces manquantes."}
      action={onOpenSurface
        ? <Button size="lg" onClick={() => onOpenSurface("brief-confirm")}>Ouvrir le brief<ArrowRight aria-hidden="true" /></Button>
        : <JourneyLink href="#brief">Consulter le brief</JourneyLink>}
      secondary={onOpenDocuments ? <Button variant="ghost" onClick={onOpenDocuments}>Ouvrir les documents</Button> : undefined} />;
  }
  if (stage === "cadrage" && !intakeWorkspace?.briefDraft && documents.length > 0 && !journey.reviewCount && !journey.processingCount &&
    documents.every(doc => doc.classificationStatus === "classified")) {
    return <StageContent title={titled("Préparer le brief")}
      sentence="Les pièces sont classées. Précisez les lots et les consignes pour l’équipe."
      action={<JourneyLink href={affaireSectionHref(projectId, "dossier")}>Préparer le brief</JourneyLink>}
      secondary={onOpenDocuments ? <Button variant="ghost" onClick={onOpenDocuments}>Ouvrir les documents</Button> : undefined} />;
  }
  if (stage === "cadrage") return <StageContent
    title={titled(documents.length === 0 ? "Documents de l'affaire" : journey.reviewCount ? "Vérifier les documents reçus" : journey.processingCount ? AFFAIRE_INTAKE_PROCESSING_LABEL : journey.briefConfirmed ? "Dossier confirmé" : "Confirmer le brief de l'affaire")}
    sentence={journey.reviewCount ? underStep ? <UiText value="Vérifiez le classement des pièces avant de confirmer le périmètre." /> : `${journey.reviewCount} pièce${journey.reviewCount > 1 ? "s restent" : " reste"} à classer avant de confirmer le périmètre de l'étude.`
      : journey.processingCount ? underStep ? <UiText value="Vous pouvez déjà consulter les pièces reçues." /> : "Le classement se poursuit. Vous pouvez consulter les pièces déjà reçues."
        : journey.briefConfirmed ? underStep ? <UiText value="Les documents restent consultables." /> : "Le périmètre de l'étude a été confirmé. Les documents restent consultables."
          : "Confirmez le classement des pièces pour préparer le brief."}
    action={onOpenDocuments ? <Button size="lg" onClick={onOpenDocuments}>Ouvrir les documents<ArrowRight aria-hidden="true" /></Button> : null}
    secondary={intakeWorkspace?.briefDraft ? <JourneyLink href="#brief">Consulter le brief</JourneyLink> : null}
  />;
  if (stage === "etude") return <StageContent
    title={titled(props.lineCount > 0 ? "Poursuivre le chiffrage" : "Structurer le devis")}
    sentence={props.lineCount > 0 ? underStep ? <UiText value="Vérifiez les quantités, les prix et les preuves utiles à l'étude." />
      : `${props.lineCount} ligne${props.lineCount > 1 ? "s" : ""} dans la version courante. Vérifiez les quantités, les prix et les preuves utiles à l'étude.` : "Démarrez en manuel ou choisissez la base du devis selon les pièces du dossier."}
    action={<Link href={estimateHref(projectId, currentVersion)} className={buttonVariants({ variant: "primary", size: "lg" })}>{currentVersion ? "Reprendre le devis" : "Créer un devis"}<ArrowRight aria-hidden="true" /></Link>}
  >
    {props.plansError ? <p role="alert">Les métrés sont indisponibles. Rechargez la page avant de préparer la remise.</p> : null}
  </StageContent>;
  if (stage === "remise") return <StageContent
    title={titled(journey.accepted ? "Devis accepté par le client" : currentVersion?.status === "archived" ? "Version archivée" : currentVersion?.status === "sent" ? "Devis envoyé au client" : currentVersion?.status === "sending" ? "Envoi à reprendre" : "Remettre l’offre au client")}
    sentence={journey.accepted ? "L'accord du client est enregistré sur cette version." : currentVersion?.status === "sent" ? underStep ? <UiText value="Retrouvez le document de cette version ci-dessous." />
      : "La réponse du client reste attendue. Retrouvez le document de cette version ci-dessous." : "Vérifiez la validation et les points bloquants, puis préparez le PDF et l'email client."}
  >
    {journey.canShowOutput ? <AffaireFinishLineActions projectId={projectId} projectName={projectName} currentVersion={currentVersion} finishLineSummary={props.finishLineSummary} recipientEmail={props.recipientEmail} /> : null}
  </StageContent>;
  return currentVersion && journey.showPurchases ? <AffaireOrderDraftsPanel projectId={projectId} currentVersion={currentVersion} allowCreate={Boolean(onOpenSurface) && (journey.accepted || hash === "#finish-line-orders")} refreshSignal={props.finishLineSummary?.readyToOrder} addressPending={props.addressPending} /> : null;
}

/** The remise section: the direction's alerts, the remise's documents and send, then the purchases. */
export function AffaireRemisePanel(props: JourneyStageProps & { directionAlerts?: DirectionSyntheticAlert[] }) {
  const hash = usePageHash();
  const journey = buildAffaireJourney({ ...props, revealPurchases: hash === "#finish-line-orders" });
  useEffect(() => {
    if (["#finish-line-output", "#finish-line-orders"].includes(hash)) {
      document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
    }
  }, [hash]);
  return <section className="affaire-journey space-y-6" aria-label="Remise et commandes">
    {/* The alerts are no less to handle at the remise: the same points, decided in the same way. */}
    <AffaireDirectionAlertsPanel alerts={props.directionAlerts ?? []} />
    {journey.canShowOutput ? <div className="journey-panel journey-panel-body"><JourneyStageContent stage="remise" journey={journey} hash={hash} {...props} /></div> : null}
    {journey.showPurchases ? <JourneyStageContent stage="achats" journey={journey} hash={hash} {...props} />
      : props.currentVersion ? <JourneyLink href="#finish-line-orders">{(props.finishLineSummary?.readyToOrder.counts?.totalSupplierLines ?? 0) > 0 ? "Préparer les achats de cette version" : "Consulter les commandes existantes"}</JourneyLink> : null}
  </section>;
}
