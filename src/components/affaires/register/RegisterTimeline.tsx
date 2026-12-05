"use client";

import { useId, useState } from "react";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard } from "@/components/ui/register-card";
import {
  AFFAIRE_REGISTER_EVENT_LABELS,
  AFFAIRE_REGISTER_KIND_LABELS,
  AFFAIRE_REGISTER_STATUS_LABELS,
  type AffaireRegisterTimelineEvent,
} from "@/lib/affaires/register";
import { cn } from "@/lib/utils";

import { formatDateTime } from "./registerViewModel";

type RegisterTimelineProps = {
  timelineEvents: AffaireRegisterTimelineEvent[];
};

/**
 * Who did what on the register, as the section's second card: folded until asked for, its events as rows (date, event,
 * author) once opened.
 */
export function RegisterTimeline({
  timelineEvents,
}: Readonly<RegisterTimelineProps>) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  const count = timelineEvents.length;

  return (
    <RegisterCard
      flush
      title="Historique du registre"
      fact={`${count} événement${count > 1 ? "s" : ""}`}
      actions={
        <Button variant="ghost" size="sm" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen(!open)}>
          {open ? "Masquer" : "Afficher"}
          <ChevronDown aria-hidden="true" className={cn("transition-transform duration-150 motion-reduce:transition-none", open && "rotate-180")} />
        </Button>
      }
    >
      <div id={bodyId} hidden={!open} className="register-table-frame">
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
                      {" · "}{AFFAIRE_REGISTER_KIND_LABELS[event.entryKind]}{statusChange ? " · " + statusChange : null}
                    </span>
                    <span className="affaire-register-event-entry" title={`${event.scopeLabel}: ${event.entryText}`}>
                      {event.scopeLabel}: {event.entryText}
                    </span>
                    {event.comment ? <span className="block text-foreground-secondary">« {event.comment} »</span> : null}
                    <div data-unfold-below="36" className="text-muted-foreground"><OneLine>{author}</OneLine></div>
                  </td>
                  <td data-fold-below="36" className="text-muted-foreground"><OneLine className="max-w-48">{author}</OneLine></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </RegisterCard>
  );
}
