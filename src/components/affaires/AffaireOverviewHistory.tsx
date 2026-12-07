"use client";

import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { RegisterCard, RegisterCardNote, RegisterTableScroll } from "@/components/ui/register-card";
import { AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS, type AffaireIntakeBriefDraft } from "@/lib/affaires/intake";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import {
  AFFAIRE_REGISTER_EVENT_LABELS,
  AFFAIRE_REGISTER_KIND_LABELS,
  buildAffaireRegisterHubHref,
  type AffaireRegisterTimelineEvent,
} from "@/lib/affaires/register";
import type { AffaireHubTimelineResult } from "@/lib/affaires/server";
import type { EstimateApprovalDecisionJournal } from "@/lib/estimates/approval-decision-journal";
import { formatCurrency, formatEUR, normalizeEstimateCurrency } from "@/lib/money";
import type { AffaireTakeoffZoneData, AffaireTakeoffZoneJob } from "@/lib/takeoff/affaire-takeoff-zone";
import { plural } from "@/lib/text/plural";

import { OverviewLink, pieceHref } from "./AffaireOverviewCards";
import { longDate, VERSION_STATUS_WORDS } from "./AffaireOverview.model";

const DATE_TIME = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris",
});

const DECISION_LABELS = {
  approved: "Version validée",
  approved_with_reservations: "Version validée avec réserves",
  changes_requested: "Corrections demandées",
} as const;

/** What the activity groups an event under: the dossier, the takeoff, the estimate, the register, the validation. */
type ActivitySource = "Dossier" | "Métré" | "Chiffrage" | "Registre" | "Validation";

export type ActivityEvent = {
  id: string;
  at: string;
  source: ActivitySource;
  title: string;
  detail: string | null;
  href: string | null;
};

const capitalized = (text: string) => `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`;

/**
 * The affaire's recent activity, most recent first, gathered from what the page already read: the dossier's pieces and
 * its brief, the takeoff's latest analyses, the versions' first page, the register's latest events and the
 * validation's decisions. Not the whole history: each source gives its latest.
 */
export function buildAffaireActivity(input: {
  projectId: string;
  documents: AffaireIntakeWorkspace["documents"] | null;
  briefDraft: AffaireIntakeBriefDraft | null;
  takeoffZone: AffaireTakeoffZoneData | null;
  versions: AffaireHubTimelineResult | null;
  registerTimeline: readonly AffaireRegisterTimelineEvent[];
  approvalJournal: EstimateApprovalDecisionJournal | null;
}): ActivityEvent[] {
  const { projectId } = input;
  const events: ActivityEvent[] = [];
  for (const document of input.documents ?? []) {
    if (document.isBeingDeleted || !document.classificationUpdatedAt || document.classificationStatus !== "classified") continue;
    events.push({ id: `document-${document.documentId}`, at: document.classificationUpdatedAt, source: "Dossier",
      title: `Pièce classée : ${AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS[document.detectedCategory]}`, detail: document.fileName,
      href: pieceHref(projectId, document.documentId, "activite") });
  }
  const brief = input.briefDraft;
  if (brief?.lastGeneratedAt) events.push({ id: "brief-generated", at: brief.lastGeneratedAt, source: "Dossier", title: "Brief préparé",
    detail: brief.projectObject, href: "#brief" });
  if (brief?.confirmedAt) events.push({ id: "brief-confirmed", at: brief.confirmedAt, source: "Dossier", title: "Brief confirmé",
    detail: brief.lots.join(", ") || null, href: "#brief" });
  const jobs = new Map<string, AffaireTakeoffZoneJob>();
  for (const job of [...(input.takeoffZone?.request?.jobs ?? []), input.takeoffZone?.latestJob, input.takeoffZone?.latestReview]) {
    if (job) jobs.set(job.id, job);
  }
  for (const job of jobs.values()) {
    events.push({ id: `job-${job.id}`, at: job.createdAt, source: "Métré", title: "Lecture des plans lancée", detail: job.name, href: null });
    if (job.finishedAt) events.push({ id: `job-end-${job.id}`, at: job.finishedAt, source: "Métré", title: job.statusLabel,
      detail: job.failure ?? job.name, href: job.reviewHref });
  }
  for (const version of input.versions?.items ?? []) {
    events.push({ id: `version-${version.id}`, at: version.created_at, source: "Chiffrage", title: `Version V${version.version_number} créée`,
      detail: version.author_name ? `Par ${version.author_name}` : null, href: `/dashboard/estimates/${version.id}` });
  }
  for (const event of input.registerTimeline) {
    events.push({ id: `register-${event.id}`, at: event.createdAt, source: "Registre", title: AFFAIRE_REGISTER_EVENT_LABELS[event.eventType],
      detail: `${AFFAIRE_REGISTER_KIND_LABELS[event.entryKind]} · ${event.entryText}${event.actorUserName ? ` · ${event.actorUserName}` : ""}`,
      href: `${buildAffaireRegisterHubHref({ projectId, focusEntryId: event.entryId })}#register` });
  }
  for (const decision of input.approvalJournal?.events ?? []) {
    events.push({ id: `approval-${decision.id}`, at: decision.occurredAt, source: "Validation", title: DECISION_LABELS[decision.decision],
      detail: [decision.perimeterLabel, decision.actorName].filter(Boolean).join(" · ") || null, href: "#approval" });
  }
  return events.sort((left, right) => right.at.localeCompare(left.at));
}

/** « Activité »: the affaire's recent events in one table, each leading to where it happened. */
export function OverviewActivityPanel({ events, pending }: { events: ActivityEvent[]; pending?: ReactNode }) {
  return (
    <RegisterCard title="Activité récente" flush fact={events.length ? plural(events.length, "événement", "événements") : undefined}>
      {pending ? <div className="px-6 pb-4">{pending}</div> : null}
      {events.length > 0 ? <RegisterTableScroll label="Activité récente">
        <table className="register-table" data-register="synthese" aria-label="Activité récente">
          <thead><tr><th scope="col">Date</th><th scope="col">Événement</th><th scope="col">Source</th></tr></thead>
          <tbody>
            {events.map((event) => (
              <tr key={event.id}>
                <td className="typo-data text-muted-foreground whitespace-nowrap">{DATE_TIME.format(new Date(event.at))}</td>
                <th scope="row">
                  <div className="affaire-overview-event">
                    {event.href ? <OverviewLink href={event.href}>{event.title}</OverviewLink> : <span>{event.title}</span>}
                    {event.detail ? <span className="text-muted-foreground">{event.detail}</span> : null}
                  </div>
                </th>
                <td>{event.source}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </RegisterTableScroll> : <RegisterCardNote>Aucune activité enregistrée pour l’instant.</RegisterCardNote>}
    </RegisterCard>
  );
}

/** « Versions »: the affaire's estimate versions, their state, date and total, each opening its estimate. */
export function OverviewVersionsPanel({ versions, pending, currentVersionId, acceptedVersionId, allHref }: {
  versions: AffaireHubTimelineResult | null;
  pending?: ReactNode;
  currentVersionId: string | null;
  acceptedVersionId: string | null;
  /** Where the whole history lies, when it holds more than this page. */
  allHref: string;
}) {
  const items = versions?.items ?? [];
  const total = versions?.pagination.total_count ?? items.length;
  return (
    <RegisterCard title="Versions du devis" flush fact={versions ? `${total} version${total > 1 ? "s" : ""}` : undefined}
      actions={versions && versions.pagination.total_pages > 1 ? <OverviewLink className="journey-text-action" href={allHref}>Tout l’historique</OverviewLink> : undefined}>
      {pending ? <div className="px-6 pb-4">{pending}</div> : null}
      {items.length > 0 ? <RegisterTableScroll label="Versions du devis">
        <table className="register-table" data-register="synthese" aria-label="Versions du devis">
          <thead><tr><th scope="col">Version</th><th scope="col">État</th><th scope="col">Créée le</th><th scope="col" data-figure>Total HT</th></tr></thead>
          <tbody>
            {items.map((version) => {
              const currency = normalizeEstimateCurrency(version.currency);
              return (
                <tr key={version.id} aria-current={version.id === currentVersionId ? "true" : undefined}>
                  <th scope="row">
                    <OverviewLink className="affaire-overview-piece" href={`/dashboard/estimates/${version.id}`}>
                      <span className="typo-data">V{version.version_number}</span>
                      {version.title ? <span className="truncate">{version.title}</span> : null}
                    </OverviewLink>
                  </th>
                  <td>
                    <span className="inline-flex flex-wrap items-center gap-2">
                      {capitalized(VERSION_STATUS_WORDS[version.status])}
                      {version.id === currentVersionId ? <Badge variant="info" size="sm">Courante</Badge> : null}
                      {version.id === acceptedVersionId && version.status === "accepted" ? <Badge variant="success" size="sm">Dernière acceptée</Badge> : null}
                    </span>
                  </td>
                  <td className="typo-data">{longDate(version.created_at)}</td>
                  <td data-figure className="typo-data">{currency ? formatCurrency(version.total_ht_cents, currency) : formatEUR(version.total_ht_cents)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </RegisterTableScroll> : !pending ? <RegisterCardNote>{versions ? "Aucune version pour l’instant." : "Les versions n’ont pas pu être lues."}</RegisterCardNote> : null}
    </RegisterCard>
  );
}
