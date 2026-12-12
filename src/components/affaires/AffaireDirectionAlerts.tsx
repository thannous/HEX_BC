"use client";

import { useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import {
  canDecideDirectionAlert, DirectionAlertDecisionActions, DirectionAlertNoteForm, useDirectionAlertDecision, type DirectionAlertDecision,
} from "@/components/direction/DirectionAlertDecision";
import { directionAlertHref } from "@/components/direction/RiskAlertBanner";
import { JourneyPanel } from "@/components/journey/JourneyPage";
import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { Badge } from "@/components/ui/badge";
import { NumberedItems, type NumberedItem } from "@/components/ui/numbered-items";
import { StateSign } from "@/components/ui/state-sign";
import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import type { PilotageExceptionSeverity } from "./AffairePilotagePanel.logic";
import "@/components/journey/journey.css";

// The direction's alerts on one affaire: points of its overview, decided in place through the direction's own
// decision (DirectionAlertDecision), and one quiet line in the hub's other sections while one is still to process.

/** A point's severity said in words, with the colour of the state it tells. */
export const SEVERITY_TAGS: Record<PilotageExceptionSeverity, ReactNode> = {
  critical: <Badge variant="danger">Bloquant</Badge>,
  warning: <Badge variant="warning">À trancher</Badge>,
  info: <Badge variant="neutral">À noter</Badge>,
};

const ALERT_STATUS_LABELS = { assumed: "Assumée", false_positive: "Fausse alerte" } as const;

const toProcess = (alerts: readonly DirectionSyntheticAlert[]) => alerts.filter((alert) => alert.status === "to_process");
const anchorOf = (alert: DirectionSyntheticAlert) => `direction-alert-${alert.alertKey}`;

/**
 * A direction alert's own point: its review, and its decision as quiet actions while it can be decided. A decision
 * opens its note under the point; the status editing itself is the direction's (DirectionAlertDecision).
 */
export function directionAlertPoint(alert: DirectionSyntheticAlert, decision: DirectionAlertDecision): NumberedItem {
  const editingStatus = decision.editingStatus(alert);
  const decidable = canDecideDirectionAlert(alert);
  return {
    id: alert.alertKey,
    anchorId: anchorOf(alert),
    title: alert.label,
    sentence: alert.reasons.join(" "),
    tag: alert.status === "to_process" ? SEVERITY_TAGS[alert.level] : <Badge variant="neutral">{ALERT_STATUS_LABELS[alert.status]}</Badge>,
    action: <div className="affaire-point-actions">
      <NavigationLink className="journey-text-action" href={directionAlertHref(alert)}>Ouvrir la revue<ArrowRight size={14} aria-hidden="true" /></NavigationLink>
      {decidable && !editingStatus ? <DirectionAlertDecisionActions alert={alert} decision={decision} tone="quiet" /> : null}
    </div>,
    content: decidable && editingStatus ? <DirectionAlertNoteForm alert={alert} decision={decision}
      confirmLabel="Confirmer" confirmVariant="outline" /> : undefined,
  };
}

/**
 * Brings the first alert still to process into view and gives it the focus, once for each request of the hub's line
 * (a count). Mounted late (the overview loads on its first opening), it still answers the request that opened it.
 */
export function useDirectionAlertFocus(alerts: readonly DirectionSyntheticAlert[], request: number) {
  const answered = useRef(0);
  const [first] = toProcess(alerts);
  const anchor = first ? anchorOf(first) : null;
  useEffect(() => {
    if (request <= answered.current || !anchor) return;
    answered.current = request;
    const element = document.getElementById(anchor);
    element?.scrollIntoView?.({ block: "center" });
    element?.focus({ preventScroll: true });
  }, [request, anchor]);
}

/**
 * The alerts as their own points, where the overview has no pilotage to hold them (a fresh-start affaire) and in the
 * pilotage's submission view.
 */
export function AffaireDirectionAlertsPanel({ alerts, focusRequest = 0 }: Readonly<{
  alerts: readonly DirectionSyntheticAlert[];
  focusRequest?: number;
}>) {
  const decision = useDirectionAlertDecision();
  useDirectionAlertFocus(alerts, focusRequest);
  if (alerts.length === 0) return null;
  return <JourneyPanel headingId="affaire-direction-alerts" title="Alertes de direction" actions={<span>{alerts.length}</span>}>
    <div className="journey-panel-body affaire-points">
      <NumberedItems label="Alertes de direction" items={alerts.map((alert) => directionAlertPoint(alert, decision))} />
    </div>
  </JourneyPanel>;
}

/**
 * Under the affaire's header, in the sections that do not show the alerts: the sign of the most severe one still to
 * process, how many there are (or its label when alone), and the way to them. Nothing once none is to process.
 */
export function AffaireDirectionAlertsLine({ alerts, href, onOpen }: Readonly<{
  alerts: readonly DirectionSyntheticAlert[];
  /** The overview's address: the link still opens in a new tab. */
  href: string;
  /** Opens the overview with the alerts in view and the focus on the first of them. */
  onOpen: () => void;
}>) {
  const pending = toProcess(alerts);
  if (pending.length === 0) return null;
  const single = pending.length === 1 ? pending[0] : null;
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen();
  };
  return <p className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-foreground-secondary">
    <StateSign kind={pending.some((alert) => alert.level === "critical") ? "blocking" : "proposed"} />
    <span className="min-w-0">{single ? <><span className="sr-only">Alerte de direction à traiter : </span>{single.label}</>
      : `${pending.length} alertes de direction à traiter`}</span>
    <a href={href} data-affaire-alert className="journey-text-action" onClick={open}>
      {single ? "Voir l’alerte" : "Voir les alertes"}<ArrowRight size={14} aria-hidden="true" />
    </a>
  </p>;
}
