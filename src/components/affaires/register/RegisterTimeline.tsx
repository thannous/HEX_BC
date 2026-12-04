import {
  AFFAIRE_REGISTER_EVENT_LABELS,
  AFFAIRE_REGISTER_KIND_LABELS,
  AFFAIRE_REGISTER_STATUS_LABELS,
  type AffaireRegisterTimelineEvent,
} from "@/lib/affaires/register";

import { formatDateTime } from "./registerViewModel";

type RegisterTimelineProps = {
  timelineEvents: AffaireRegisterTimelineEvent[];
};

export function RegisterTimeline({
  timelineEvents,
}: Readonly<RegisterTimelineProps>) {
  return (
    <section className="mt-6 rounded-card border border-border bg-surface-subtle/70 p-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            Historique récent du registre
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">
            Actions historisées pour expliciter qui a fait quoi sur les points du dossier.
          </p>
        </div>
        <div className="rounded-full bg-surface px-2 py-1 text-xs text-muted-foreground">
          {timelineEvents.length} événement{timelineEvents.length > 1 ? "s" : ""}
        </div>
      </div>
      {timelineEvents.length === 0 ? (
        <div className="mt-4 rounded-card border border-dashed border-border bg-surface px-4 py-6 text-center">
          <p className="text-sm font-medium text-foreground-secondary">
            Aucun événement récent pour cette vue du registre.
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            Les créations, changements de statut et commentaires de trace remonteront ici.
          </p>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {timelineEvents.map((event) => (
            <article
              key={event.id}
              className="rounded-card border border-border bg-surface px-4 py-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
                      {AFFAIRE_REGISTER_EVENT_LABELS[event.eventType]}
                    </span>
                    <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium text-muted-foreground">
                      {AFFAIRE_REGISTER_KIND_LABELS[event.entryKind]}
                    </span>
                  </div>
                  <p className="mt-4 text-sm font-medium text-foreground">
                    {event.scopeLabel}: {event.entryText}
                  </p>
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>
                      {event.actorUserName || "Système"} · {formatDateTime(event.createdAt)}
                    </span>
                    {event.beforeStatus &&
                    event.afterStatus &&
                    event.beforeStatus !== event.afterStatus ? (
                      <span>
                        {AFFAIRE_REGISTER_STATUS_LABELS[event.beforeStatus]} →{" "}
                        {AFFAIRE_REGISTER_STATUS_LABELS[event.afterStatus]}
                      </span>
                    ) : null}
                  </div>
                  {event.comment ? (
                    <p className="mt-2 rounded-control border border-primary/15 bg-primary/5 px-4 py-2 text-sm text-foreground-secondary">
                      {event.comment}
                    </p>
                  ) : null}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
