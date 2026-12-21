"use client";

import { useId } from "react";

import { Disclosure } from "@/components/ui/disclosure";
import {
  AFFAIRE_REGISTER_EVENT_LABELS,
  registerKindLabel,
  AFFAIRE_REGISTER_STATUS_LABELS,
  type AffaireRegisterTimelineEvent,
} from "@/lib/affaires/register";

import { formatDateTime } from "./registerViewModel";

type RegisterTimelineProps = {
  timelineEvents: AffaireRegisterTimelineEvent[];
};

const HISTORY_TITLE = "Historique récent du registre";

/**
 * Who did what lately on the register, folded at the end of the points' card: one row named by what it opens, then its
 * events as rows (date, event and the point it touched, author) under a heading of the card's section.
 */
export function RegisterTimeline({
  timelineEvents,
}: Readonly<RegisterTimelineProps>) {
  const headingId = useId();
  const count = timelineEvents.length;

  return (
    <Disclosure
      label={HISTORY_TITLE}
      count={`${count} événement${count > 1 ? "s" : ""}`}
      className="affaire-register-history-fold"
      contentClassName="affaire-register-history-content"
    >
      <section aria-labelledby={headingId}>
        {/* The row above already shows these words: the heading places the history in the page's outline. */}
        <h3 id={headingId} className="sr-only">{HISTORY_TITLE}</h3>
        <div className="register-table-frame">
          <table className="register-table affaire-register-history" data-register="synthese" aria-label="Événements du registre">
            <thead>
              <tr>
                <th scope="col" data-fold-below="36">Date</th>
                <th scope="col">Événement</th>
                <th scope="col" data-fold-below="36">Auteur</th>
              </tr>
            </thead>
            <tbody>
              {timelineEvents.map((event) => {
                const author = event.actorUserName || "Système";
                const date = formatDateTime(event.createdAt);
                const statusChange = event.beforeStatus && event.afterStatus && event.beforeStatus !== event.afterStatus
                  ? `${AFFAIRE_REGISTER_STATUS_LABELS[event.beforeStatus]} → ${AFFAIRE_REGISTER_STATUS_LABELS[event.afterStatus]}`
                  : null;
                return (
                  <tr key={event.id}>
                    <td data-fold-below="36" className="typo-data text-muted-foreground">{date}</td>
                    <td className="affaire-register-event">
                      <div data-unfold-below="36" className="typo-data text-muted-foreground">{date}</div>
                      <span className="font-medium text-foreground">{AFFAIRE_REGISTER_EVENT_LABELS[event.eventType]}</span>
                      <span className="text-muted-foreground">
                        {" · "}{registerKindLabel({ kind: event.entryKind, code: event.entryCode })}{statusChange ? " · " + statusChange : null}
                      </span>
                      {/* Whole: on a tablet there is no tooltip to read a cut sentence from. */}
                      <span className="affaire-register-event-entry">{event.scopeLabel}: {event.entryText}</span>
                      {event.comment ? <span className="block text-foreground-secondary">« {event.comment} »</span> : null}
                      <div data-unfold-below="36" className="affaire-register-author text-muted-foreground">{author}</div>
                    </td>
                    <td data-fold-below="36" className="affaire-register-author text-muted-foreground">{author}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </Disclosure>
  );
}
