import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";

import { EstimateExplanationTrigger } from "@/components/estimates/EstimateExplanationTrigger";
import { EmptyState } from "@/components/layout/empty-state";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { formatPercent } from "@/lib/format/fr";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import reading from "./estimate-reading.module.css";
import { displayUnit } from "@/lib/units/display";
import { cn } from "@/lib/utils";
import type {
  EstimateDiffEntry,
  EstimateDiffFieldChange,
  EstimateDiffMode,
  EstimateDiffResult,
} from "@/lib/estimates/diff";

import type { VariantPlanEvidence } from "@/lib/estimates/variant-plan-evidence-server";

type EstimateDiffViewProps = {
  diff: EstimateDiffResult;
  mode: EstimateDiffMode;
  planEvidence?: ReadonlyMap<string, VariantPlanEvidence[]>;
  versionId: string;
  compareVersionId: string;
  previousVersionLabel: string;
  currentVersionLabel: string;
  currency?: SupportedEstimateCurrency;
};

const NUMERIC_FORMATTER = new Intl.NumberFormat("fr-FR", {
  maximumFractionDigits: 3,
});

function formatNumericValue(value: number) {
  return NUMERIC_FORMATTER.format(value);
}

function formatPercentValue(value: number) {
  return formatPercent(value / 100, 2);
}

function formatFieldValue(
  change: EstimateDiffFieldChange,
  value: string | number | null,
  currency: SupportedEstimateCurrency,
  unit?: string | null,
) {
  if (value === null) return "-";
  if (change.kind === "money") {
    if (typeof value !== "number") return value;
    return <span className={reading.money}>{formatCurrency(value, currency)}</span>;
  }
  if (change.kind === "percent") {
    if (typeof value !== "number") return value;
    return formatPercentValue(value);
  }
  if (change.kind === "number") {
    if (typeof value !== "number") return value;
    return change.field === "quantity" && unit
      ? `${formatNumericValue(value)} ${displayUnit(unit)}`
      : formatNumericValue(value);
  }
  return String(value);
}

function changeLabel(changeType: EstimateDiffEntry["changeType"]) {
  if (changeType === "added") return "Ajout";
  if (changeType === "removed") return "Suppression";
  return "Modification";
}

function changeBadgeVariant(changeType: EstimateDiffEntry["changeType"]): BadgeProps["variant"] {
  if (changeType === "added") return "success";
  if (changeType === "removed") return "danger";
  return "warning";
}

/** Coloured left edge: the change type stays readable without relying on a tinted background. */
function changeCardClass(changeType: EstimateDiffEntry["changeType"]) {
  if (changeType === "added") return "border-l-success";
  if (changeType === "removed") return "border-l-danger";
  return "border-l-warning";
}

function EntryHeader({ entry }: { entry: EstimateDiffEntry }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={changeBadgeVariant(entry.changeType)} size="sm">
            {changeLabel(entry.changeType)}
          </Badge>
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {formatItemType(entry.entityType)}
          </span>
        </div>
        <h3 className="break-words text-sm font-semibold text-foreground">{entry.title}</h3>
        <p className="text-xs text-muted-foreground">
          Section : {formatSectionPath(entry.sectionPath)}
        </p>
      </div>
    </header>
  );
}

const entryCardClass = "rounded-card border border-l-4 border-border bg-surface p-4 shadow-card";

function formatItemType(itemType: EstimateDiffEntry["entityType"]) {
  return itemType === "section" ? "Section" : "Ligne";
}

function formatSectionPath(sectionPath: string[]) {
  if (sectionPath.length === 0) return "Racine";
  return sectionPath.join(" / ");
}

function formatDelta(cents: number, currency: SupportedEstimateCurrency) {
  const prefix = cents > 0 ? "+" : "";
  return `${prefix}${formatCurrency(cents, currency)}`;
}

function renderSnapshotLine(entry: EstimateDiffEntry, currency: SupportedEstimateCurrency) {
  const item = entry.afterItem ?? entry.beforeItem;
  if (!item || item.item_type !== "line") return null;
  const quantity = item.quantity === null ? "—" : formatNumericValue(item.quantity);
  const money = (cents: number | null) => cents === null ? "—" : formatCurrency(cents, currency);
  const unitPrice = item.pricing_status && item.pricing_status !== "priced"
    ? null
    : item.pu_ht_cents ?? item.unit_price_ht_cents;

  return (
    <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-[length:var(--type-table)] text-foreground-secondary">
      <span>Quantité : {quantity} {item.unit_code}</span>
      <span>PU HT : <span className={reading.money}>{money(unitPrice)}</span></span>
      <span>Total HT : <span className={reading.money}>{money(item.line_total_ht_cents)}</span></span>
      <span>Total TTC : <span className={reading.money}>{money(item.line_total_ttc_cents)}</span></span>
    </div>
  );
}

const evidenceScope = { before: "Référence", after: "Version comparée", both: "Deux versions" } as const;
const proofStatus = {
  available: "Comptage envoyé",
  changed: "Repères corrigés après l’envoi",
  unknown: "Révision des repères indisponible",
  unavailable: "Source du comptage envoyé indisponible",
} as const;

function EquipmentPlanEvidence({ title, proofs }: { title: string; proofs?: VariantPlanEvidence[] }) {
  if (!proofs?.length) return null;
  return (
    <div className="mt-4 space-y-1 text-sm">
      <p className="font-medium">Équipements sur le plan</p>
      <ul className="list-disc space-y-1 pl-4">
        {proofs.map(({ key, href, fileName, page, state, scope }) => (
          <li key={key}>
            {href ? <Link href={href} prefetch={false} className="inline-block min-h-6 text-primary underline underline-offset-2">
              {fileName} · p. {page} · {proofStatus[state]}<span className="sr-only"> pour {title}</span>
            </Link> : <span>{fileName ?? "Plan"} · p. {page} · {proofStatus[state]}</span>}
            <span className="ml-2 text-xs text-muted-foreground">{evidenceScope[scope]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function InlineEntry({ entry, currency, proofs }: { entry: EstimateDiffEntry; currency: SupportedEstimateCurrency; proofs?: VariantPlanEvidence[] }) {
  return (
    <article className={cn(entryCardClass, changeCardClass(entry.changeType))}>
      <EntryHeader entry={entry} />

      {entry.changeType === "modified" ? (
        <div className="mt-4 space-y-2">
          {entry.fieldChanges.map((change) => (
            <div
              key={`${entry.key}:${change.field}`}
              className={reading.inlineChange}
            >
              <span className="font-medium text-foreground-secondary">{change.label}</span>
              <span className="text-muted-foreground">
                <span className="sr-only">Avant : </span>
                {formatFieldValue(change, change.beforeValue, currency, entry.beforeItem?.unit_code)}
              </span>
              <ArrowRightIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
              <span className="font-medium text-foreground">
                <span className="sr-only">Après : </span>
                {formatFieldValue(change, change.afterValue, currency, entry.afterItem?.unit_code)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        renderSnapshotLine(entry, currency)
      )}
      <EquipmentPlanEvidence title={entry.title} proofs={proofs} />
    </article>
  );
}

function SideBySideEntry({
  entry,
  previousVersionLabel,
  currentVersionLabel,
  currency,
  proofs,
}: {
  entry: EstimateDiffEntry;
  proofs?: VariantPlanEvidence[];
  previousVersionLabel: string;
  currentVersionLabel: string;
  currency: SupportedEstimateCurrency;
}) {
  return (
    <article className={cn(entryCardClass, changeCardClass(entry.changeType))}>
      <EntryHeader entry={entry} />

      {entry.changeType === "modified" ? (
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
              {entry.fieldChanges.map((change) => (
                <tr key={`${entry.key}:${change.field}`}>
                  <td className="font-medium">{change.label}</td>
                  <td className="text-muted-foreground">
                    {formatFieldValue(change, change.beforeValue, currency, entry.beforeItem?.unit_code)}
                  </td>
                  <td className="font-semibold text-foreground">
                    {formatFieldValue(change, change.afterValue, currency, entry.afterItem?.unit_code)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {entry.changeType !== "added" ? (
            <div className="rounded-control border border-border bg-surface p-4 text-sm">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {previousVersionLabel}
              </p>
              <p className="font-medium text-foreground">
                {entry.beforeItem ? entry.beforeItem.title : "-"}
              </p>
              {renderSnapshotLine(entry, currency)}
            </div>
          ) : null}
          {entry.changeType !== "removed" ? (
            <div className="rounded-control border border-border bg-surface p-4 text-sm">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {currentVersionLabel}
              </p>
              <p className="font-medium text-foreground">
                {entry.afterItem ? entry.afterItem.title : "-"}
              </p>
              {renderSnapshotLine(entry, currency)}
            </div>
          ) : null}
        </div>
      )}
      <EquipmentPlanEvidence title={entry.title} proofs={proofs} />
    </article>
  );
}

export function EstimateDiffView({
  diff,
  mode,
  planEvidence,
  versionId,
  compareVersionId,
  previousVersionLabel,
  currentVersionLabel,
  currency = "EUR",
}: Readonly<EstimateDiffViewProps>) {
  // Une remise, un coefficient global ou un arrondi modifie le total de version
  // sans changer aucune ligne (diff.entries reste vide). Ne masquer le résumé
  // que lorsqu'il n'y a NI changement de ligne NI écart de total.
  const hasTotalDelta =
    diff.summary.deltaHtCents !== 0 || diff.summary.deltaTtcCents !== 0;

  if (diff.entries.length === 0 && !hasTotalDelta) {
    return (
      <EmptyState
        title="Aucun changement détecté"
        description="Les deux versions sélectionnées ont le même contenu et les mêmes totaux."
        headingLevel={2}
      />
    );
  }

  return (
    <div className="space-y-4">
      <Card className="p-card">
        <section aria-labelledby="estimate-diff-summary-title">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <h2 id="estimate-diff-summary-title" className={reading.panelTitle}>
              Résumé des changements
            </h2>
            {currency === "EUR" ? <EstimateExplanationTrigger
              kind="delta"
              versionId={versionId}
              compareVersionId={compareVersionId}
              currentVersionLabel={currentVersionLabel}
              compareVersionLabel={previousVersionLabel}
              triggerLabel="Expliquer l’écart"
              surfaceLabel="Explication de l’écart entre versions"
            /> : null}
          </div>
          <dl className={reading.changeStats}>
            <div className="rounded-control border border-border bg-surface px-4 py-2">
              <dt className="text-xs text-muted-foreground">Ajouts</dt>
              <dd className="text-lg font-semibold tabular-nums text-success">
                {diff.summary.addedCount}
              </dd>
            </div>
            <div className="rounded-control border border-border bg-surface px-4 py-2">
              <dt className="text-xs text-muted-foreground">Suppressions</dt>
              <dd className="text-lg font-semibold tabular-nums text-danger">
                {diff.summary.removedCount}
              </dd>
            </div>
            <div className="rounded-control border border-border bg-surface px-4 py-2">
              <dt className="text-xs text-muted-foreground">Modifications</dt>
              <dd className="text-lg font-semibold tabular-nums text-warning">
                {diff.summary.modifiedCount}
              </dd>
            </div>
            <div className="rounded-control border border-border bg-surface px-4 py-2">
              <dt className="text-xs text-muted-foreground">Écart net HT</dt>
              <dd
                className={cn(
                  "text-lg font-semibold tabular-nums",
                  diff.summary.deltaHtCents >= 0 ? "text-success" : "text-danger"
                )}
              >
                {formatDelta(diff.summary.deltaHtCents, currency)}
              </dd>
            </div>
            <div className="rounded-control border border-border bg-surface px-4 py-2">
              <dt className="text-xs text-muted-foreground">Écart TTC</dt>
              <dd
                className={cn(
                  "text-lg font-semibold tabular-nums",
                  diff.summary.deltaTtcCents >= 0 ? "text-success" : "text-danger"
                )}
              >
                {formatDelta(diff.summary.deltaTtcCents, currency)}
              </dd>
            </div>
          </dl>
        </section>
      </Card>

      <section className="space-y-4">
        {diff.entries.length === 0 ? (
          <Card className="p-card text-sm text-foreground-secondary">
            Aucune ligne modifiée. L&apos;écart de total provient des paramètres
            globaux du devis (remise, coefficient global ou arrondi).
          </Card>
        ) : null}
        {diff.entries.map((entry) =>
          mode === "inline" ? (
            <InlineEntry key={entry.key} entry={entry} currency={currency} proofs={planEvidence?.get(entry.key)} />
          ) : (
            <SideBySideEntry
              key={entry.key}
              entry={entry}
              proofs={planEvidence?.get(entry.key)}
              previousVersionLabel={previousVersionLabel}
              currentVersionLabel={currentVersionLabel}
              currency={currency}
            />
          )
        )}
      </section>
    </div>
  );
}
