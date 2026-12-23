import { FileDownIcon } from "lucide-react";

import { EstimateExplanationTrigger } from "@/components/estimates/EstimateExplanationTrigger";
import { EmptyState } from "@/components/layout/empty-state";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { RegisterCard, RegisterCardNote } from "@/components/ui/register-card";
import { formatPercent } from "@/lib/format/fr";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import reading from "./estimate-reading.module.css";
import { plural } from "@/lib/text/plural";
import { NO_LINE_CHANGED, changeCounts } from "./version-changes";
import type {
  EstimateVersionChangelog,
  EstimateVersionChangelogChange,
  EstimateVersionChangelogField,
} from "@/lib/estimates/changelog";

type EstimateChangelogViewProps = {
  versionId: string;
  compareVersionId: string;
  changelog: EstimateVersionChangelog;
  previousVersionLabel: string;
  currentVersionLabel: string;
  exportPdfHref: string | null;
  currency: SupportedEstimateCurrency;
};

const NUMBER_FORMATTER = new Intl.NumberFormat("fr-FR", {
  maximumFractionDigits: 3,
});

/** « HT +120,00 € »: a difference, neither good nor bad. */
function deltaAmount(label: "HT" | "TTC", cents: number, currency: SupportedEstimateCurrency) {
  return <span className={reading.money}>{label} {cents > 0 ? "+" : ""}{formatCurrency(cents, currency)}</span>;
}

function formatFieldValue(
  field: EstimateVersionChangelogField,
  value: string | number | null,
  currency: SupportedEstimateCurrency,
) {
  if (value === null) return "—";

  if (field.kind === "money") {
    if (typeof value !== "number") return value;
    return <span className={reading.money}>{formatCurrency(value, currency)}</span>;
  }

  if (field.kind === "percent") {
    if (typeof value !== "number") return value;
    return formatPercent(value / 100, 2);
  }

  if (field.kind === "number") {
    if (typeof value !== "number") return value;
    return NUMBER_FORMATTER.format(value);
  }

  return String(value);
}

function changeTypeLabel(changeType: EstimateVersionChangelogChange["changeType"]) {
  if (changeType === "added") return "Ajout";
  if (changeType === "removed") return "Suppression";
  return "Modification";
}

function changeTypeBadgeVariant(
  changeType: EstimateVersionChangelogChange["changeType"]
): BadgeProps["variant"] {
  if (changeType === "added") return "success";
  if (changeType === "removed") return "danger";
  return "warning";
}

function ExportPdfLink({ href }: { href: string }) {
  return (
    <a
      className={buttonVariants({ variant: "outline", size: "sm" })}
      href={href}
      target="_blank"
      rel="noreferrer noopener"
    >
      <FileDownIcon aria-hidden="true" />
      Exporter le journal (PDF)
      <span className="sr-only"> (nouvel onglet)</span>
    </a>
  );
}

function entityTypeLabel(entityType: EstimateVersionChangelogChange["entityType"]) {
  if (entityType === "section") return "Section";
  return "Ligne";
}

export function EstimateChangelogView({
  versionId,
  compareVersionId,
  changelog,
  previousVersionLabel,
  currentVersionLabel,
  exportPdfHref,
  currency,
}: Readonly<EstimateChangelogViewProps>) {
  const { summary } = changelog;
  const hasTotalDelta = summary.deltaHtCents !== 0 || summary.deltaTtcCents !== 0;
  if (summary.totalChangeCount === 0 && !hasTotalDelta) {
    return (
      <EmptyState
        title="Aucun changement détecté"
        description="Contenu et totaux identiques."
        headingLevel={2}
        action={exportPdfHref ? <ExportPdfLink href={exportPdfHref} /> : undefined}
      />
    );
  }

  return (
    <RegisterCard
      flush
      title="Journal des modifications"
      fact={changeCounts(summary)}
      actions={
        <>
          {currency === "EUR" ? <EstimateExplanationTrigger
            kind="delta"
            versionId={versionId}
            compareVersionId={compareVersionId}
            currentVersionLabel={currentVersionLabel}
            compareVersionLabel={previousVersionLabel}
            triggerLabel="Expliquer l’écart"
            surfaceLabel="Explication de l’écart entre versions"
          /> : null}
          {exportPdfHref ? <ExportPdfLink href={exportPdfHref} /> : null}
        </>
      }
    >
      {summary.totalChangeCount === 0 ? <RegisterCardNote>{NO_LINE_CHANGED}</RegisterCardNote> : null}

      <div className="divide-y divide-border-subtle border-t border-border-subtle empty:hidden">
        {changelog.sections.map((section, sectionIndex) => (
          <Disclosure
            key={section.key}
            className="px-6"
            label={section.label}
            count={<>
              {plural(section.changes.length, "changement")} · {deltaAmount("HT", section.deltaHtCents, currency)} · {deltaAmount("TTC", section.deltaTtcCents, currency)}
            </>}
            defaultOpen={sectionIndex === 0}
          >
            <ul className="divide-y divide-border-subtle">
              {section.changes.map((change) => (
                <li key={change.key} className="py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                      <Badge variant={changeTypeBadgeVariant(change.changeType)} size="sm">
                        {changeTypeLabel(change.changeType)}
                      </Badge>
                      <h3 className="min-w-0 text-sm font-medium break-words text-foreground">{change.designation}</h3>
                      <span className="typo-meta">{entityTypeLabel(change.entityType)}</span>
                    </div>
                    <span className="typo-data">
                      {deltaAmount("HT", change.deltaHtCents, currency)} · {deltaAmount("TTC", change.deltaTtcCents, currency)}
                    </span>
                  </div>

                  {change.fields.length > 0 ? (
                    <div className={reading.comparisonFieldPanel}>
                      <table className={reading.comparisonFields}>
                        <thead>
                          <tr>
                            <th scope="col">Champ</th>
                            <th scope="col">{previousVersionLabel}</th>
                            <th scope="col">{currentVersionLabel}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {change.fields.map((field) => (
                            <tr key={`${change.key}:${field.field}`}>
                              <td className="font-medium">{field.label}</td>
                              <td className="text-muted-foreground">
                                {formatFieldValue(field, field.beforeValue, currency)}
                              </td>
                              <td className="font-semibold text-foreground">
                                {formatFieldValue(field, field.afterValue, currency)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </Disclosure>
        ))}
      </div>
    </RegisterCard>
  );
}
