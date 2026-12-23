"use client";

import { useEffect, useId, useState, useTransition } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { useToast } from "@/components/feedback/toast-provider";
import {
  downloadEstimateApprovalDecisionJournalCsv,
  fetchEstimateApprovalDecisionJournal,
} from "@/lib/estimates/approval-journal-client";
import type {
  EstimateApprovalDecisionFilter,
  EstimateApprovalDecisionJournal,
} from "@/lib/estimates/approval-decision-journal";
import {
  APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM,
  APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM,
} from "@/lib/estimates/approval-decision-journal";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { plural } from "@/lib/text/plural";

const FILTERS_FROM = 6;

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const DECISION_META: Record<
  EstimateApprovalDecisionFilter,
  {
    label: string;
    variant: NonNullable<BadgeProps["variant"]>;
  }
> = {
  approved: {
    label: "Approuvée",
    variant: "success",
  },
  approved_with_reservations: {
    label: "Approuvée sous réserve",
    variant: "warning",
  },
  changes_requested: {
    label: "À corriger",
    variant: "danger",
  },
};

const SCOPE_LABELS = {
  project: "Affaire",
  lot: "Lot",
  line: "Ligne",
  exception: "Exception",
  hypothesis: "Hypothèse",
  approval_rule: "Exception",
} as const;

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return DATE_TIME_FORMATTER.format(date);
}

function resolveActorLabel(input: {
  actorUserId: string | null;
  actorName: string | null;
}) {
  if (input.actorName && input.actorName.trim().length > 0) {
    return input.actorName;
  }

  if (input.actorUserId) {
    return `Utilisateur ${input.actorUserId.slice(0, 8)}`;
  }

  return "Système";
}

function parseDecisionFilter(value: string | null): EstimateApprovalDecisionFilter | "" {
  switch (value) {
    case "approved":
    case "approved_with_reservations":
    case "changes_requested":
      return value;
    default:
      return "";
  }
}

export function EstimateApprovalDecisionJournalCard({
  versionId,
  initialJournal,
  title = "Journal des décisions",
}: Readonly<{
  versionId: string;
  initialJournal: EstimateApprovalDecisionJournal;
  title?: string;
}>) {
  const toast = useToast();
  const fieldId = useId();
  const authorSelectId = `${fieldId}-author`;
  const statusSelectId = `${fieldId}-status`;
  const [journal, setJournal] = useState(initialJournal);
  const [selectedAuthor, setSelectedAuthor] = useState(
    initialJournal.filters.actorUserId ?? ""
  );
  const [selectedDecision, setSelectedDecision] = useState(
    initialJournal.filters.decision ?? ""
  );
  const [error, setError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    setJournal(initialJournal);
    setSelectedAuthor(initialJournal.filters.actorUserId ?? "");
    setSelectedDecision(initialJournal.filters.decision ?? "");
    setError(null);
  }, [initialJournal]);

  function loadJournal(nextFilters?: {
    authorUserId?: string | null;
    decision?: EstimateApprovalDecisionFilter | null;
  }) {
    startTransition(() => {
      void (async () => {
        try {
          const nextJournal = await fetchEstimateApprovalDecisionJournal(versionId, {
            authorUserId:
              nextFilters?.authorUserId !== undefined
                ? nextFilters.authorUserId
                : selectedAuthor || null,
            decision:
              nextFilters?.decision !== undefined
                ? nextFilters.decision
                : ((selectedDecision as EstimateApprovalDecisionFilter | "") || null),
          });

          setJournal(nextJournal);
          setError(null);
        } catch (loadError) {
          setError(userErrorMessage(loadError, "Impossible de charger le journal de décision."));
        }
      })();
    });
  }

  function updateUrlFilters(nextFilters: {
    authorUserId?: string | null;
    decision?: EstimateApprovalDecisionFilter | null;
  }) {
    if (typeof window === "undefined") {
      return;
    }

    const params = new URLSearchParams(window.location.search);
    const nextAuthor = nextFilters.authorUserId ?? null;
    const nextDecision = nextFilters.decision ?? null;

    if (nextAuthor) {
      params.set(APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM, nextAuthor);
    } else {
      params.delete(APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM);
    }

    if (nextDecision) {
      params.set(APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM, nextDecision);
    } else {
      params.delete(APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM);
    }

    const nextSearch = params.toString();
    const nextUrl = nextSearch
      ? `${window.location.pathname}?${nextSearch}`
      : window.location.pathname;
    window.history.replaceState(window.history.state, "", nextUrl);
  }

  function applyFilters(nextFilters: {
    authorUserId?: string | null;
    decision?: EstimateApprovalDecisionFilter | null;
  }) {
    setSelectedAuthor(nextFilters.authorUserId ?? "");
    setSelectedDecision(nextFilters.decision ?? "");
    setError(null);
    updateUrlFilters(nextFilters);
    loadJournal(nextFilters);
  }

  const hasActiveFilters = Boolean(selectedAuthor || selectedDecision);

  const count = journal.events.length;
  // A few decisions read at a glance; the filters stay while one is set, to be cleared.
  const showFilters = hasActiveFilters || count >= FILTERS_FROM;

  return (
    <Disclosure
      label={title}
      count={<span aria-live="polite">{count > 0 ? plural(count, "décision") : "Aucune décision"}</span>}
      defaultOpen={hasActiveFilters}
      className="rounded-card border border-border bg-surface px-6 py-2"
      aria-busy={isPending}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={isPending}
          onClick={() =>
            loadJournal({
              authorUserId: selectedAuthor || null,
              decision:
                (selectedDecision as EstimateApprovalDecisionFilter | "") || null,
            })
          }
        >
          {isPending ? "Chargement…" : "Actualiser"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={isExporting || journal.events.length === 0}
          onClick={() => {
            setIsExporting(true);
            void (async () => {
              try {
                await downloadEstimateApprovalDecisionJournalCsv(versionId, {
                  authorUserId: selectedAuthor || null,
                  decision:
                    (selectedDecision as EstimateApprovalDecisionFilter | "") || null,
                });
                toast.success({
                  title: "Export prêt",
                  description: "Le journal de décision a été exporté en CSV.",
                });
              } catch (downloadError) {
                toast.error({
                  title: "Export impossible",
                  description: userErrorMessage(downloadError, "Impossible d'exporter le journal de décision."),
                });
              } finally {
                setIsExporting(false);
              }
            })();
          }}
        >
          {isExporting ? "Export…" : "Exporter en CSV"}
        </Button>
      </div>

      {showFilters ? <div className="mt-4 flex flex-wrap gap-4">
        <div className="flex min-w-0 flex-1 basis-[180px] flex-col gap-2">
          <FieldLabel htmlFor={authorSelectId}>Auteur</FieldLabel>
          <NativeSelect
            id={authorSelectId}
            size="sm"
            name="approval-journal-author"
            value={selectedAuthor}
            disabled={isPending}
            onChange={(event) => {
              const nextAuthor = event.target.value;
              applyFilters({
                authorUserId: nextAuthor || null,
                decision:
                  (selectedDecision as EstimateApprovalDecisionFilter | "") || null,
              });
            }}
          >
            <option value="">Tous les auteurs</option>
            {journal.availableAuthors.map((author) => (
              <option key={author.userId} value={author.userId}>
                {author.actorName}
              </option>
            ))}
          </NativeSelect>
        </div>

        <div className="flex min-w-0 flex-1 basis-[180px] flex-col gap-2">
          <FieldLabel htmlFor={statusSelectId}>Statut</FieldLabel>
          <NativeSelect
            id={statusSelectId}
            size="sm"
            name="approval-journal-status"
            value={selectedDecision}
            disabled={isPending}
            onChange={(event) => {
              const nextDecision = parseDecisionFilter(event.target.value);
              applyFilters({
                authorUserId: selectedAuthor || null,
                decision: nextDecision || null,
              });
            }}
          >
            <option value="">Tous les statuts</option>
            {Object.entries(DECISION_META).map(([decision, meta]) => (
              <option key={decision} value={decision}>
                {meta.label}
              </option>
            ))}
          </NativeSelect>
        </div>
      </div> : null}

      {error ? (
        <Alert variant="danger" className="mt-4">
          {error}
        </Alert>
      ) : null}

      {count === 0 ? (
        hasActiveFilters ? (
          <p className="mt-4 text-sm text-foreground-secondary">Aucune décision ne correspond aux filtres actifs.</p>
        ) : null
      ) : (
        <ul className="mt-2 divide-y divide-border-subtle">
          {journal.events.map((event) => {
            const meta = DECISION_META[event.decision];
            const actorLabel = resolveActorLabel({
              actorUserId: event.actorUserId,
              actorName: event.actorName,
            });

            return (
              <li
                key={event.id}
                className="py-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={meta.variant}>{meta.label}</Badge>
                      {event.cycleNumber !== null ? (
                        <Badge variant="neutral" size="sm">
                          Cycle {event.cycleNumber}
                        </Badge>
                      ) : null}
                    </div>

                    <p className="mt-2 break-words text-sm font-semibold text-foreground">
                      {event.perimeterLabel}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {actorLabel} · {formatDateTime(event.occurredAt)}
                    </p>
                  </div>

                  <div className="text-xs text-muted-foreground sm:text-right">
                    <p>{plural(event.commentCount, "commentaire")}</p>
                    <p>{plural(event.scopeCount, "portée")}</p>
                  </div>
                </div>

                {event.rulesTriggered.length > 0 ? (
                  <ul className="mt-4 flex flex-wrap gap-2" aria-label="Règles déclenchées">
                    {event.rulesTriggered.map((rule) => (
                      <li key={`${event.id}-${rule.ruleId}`} className="max-w-full">
                        <Badge variant="outline" size="sm" className="max-w-full">
                          <span className="truncate">{rule.label}</span>
                        </Badge>
                        {rule.message ? <span className="sr-only">{` : ${rule.message}`}</span> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}

                {event.comments.length > 0 ? (
                  <ul className="mt-2 space-y-2">
                    {event.comments.map((comment, index) => (
                      <li
                        key={`${event.id}-${comment.scopeType}-${comment.scopeId ?? "project"}-${index}`}
                      >
                        <p className="typo-meta">{SCOPE_LABELS[comment.scopeType]}</p>
                        <p className="mt-1 break-words text-sm font-semibold text-foreground">
                          {comment.scopeLabel}
                        </p>
                        <p className="mt-2 break-words text-sm text-foreground-secondary">
                          {comment.comment}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </Disclosure>
  );
}
