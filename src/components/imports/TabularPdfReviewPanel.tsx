"use client";

import { useId, useState } from "react";
import { TabularPdfRegionEditor } from "./TabularPdfRegionEditor";
import { compareReviewedPdfZones, resolveReviewedPdfOrder, type ReviewedDpgfZone } from "@/lib/imports/pdf-zone-contract";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import type {
  ApprovedPdfTable,
  TabularPdfReviewPayload,
} from "@/hooks/useImportFlow";
import { cn } from "@/lib/utils";
import { plural } from "@/lib/text/plural";

type TabularPdfReviewPanelProps = {
  fileName: string;
  fileSizeLabel: string;
  pdfReview: TabularPdfReviewPayload;
  approvedTables: ApprovedPdfTable[];
  onToggleTable: (table: ApprovedPdfTable) => void;
  onClearFile: () => void;
  onSubmit: (zones?: ReviewedDpgfZone[]) => void;
  loadFile: () => Promise<File>;
  isSubmitting: boolean;
  submitLabel?: string;
};

function buildTableKey(sourcePage: number, tableIndex: number) {
  return `${sourcePage}:${tableIndex}`;
}

function isTableApproved(
  approvedTables: ApprovedPdfTable[],
  sourcePage: number,
  tableIndex: number
) {
  const key = buildTableKey(sourcePage, tableIndex);
  return approvedTables.some(
    (table) => buildTableKey(table.sourcePage, table.tableIndex) === key
  );
}

function buildZoneKey({ page, box }: ReviewedDpgfZone) {
  return `${page}-${box.x}-${box.y}-${box.width}-${box.height}`;
}

function withoutNativePlacement(zone: ReviewedDpgfZone) {
  const { nativePlacement, ...geometry } = zone;
  return nativePlacement ? geometry : zone;
}

function reviewStateLabel(reviewState: TabularPdfReviewPayload["review"]["review_state"]) {
  switch (reviewState) {
    case "light_validation":
      return "Validation légère";
    case "reinforced_validation":
      return "Validation renforcée";
    default:
      return "Reprise manuelle";
  }
}

function reviewStateTone(reviewState: TabularPdfReviewPayload["review"]["review_state"]) {
  switch (reviewState) {
    case "light_validation":
      return "border-success-border bg-success-subtle";
    case "reinforced_validation":
      return "border-warning-border bg-warning-subtle";
    default:
      return "border-danger-border bg-danger-subtle";
  }
}

export function TabularPdfReviewPanel({
  fileName,
  fileSizeLabel,
  loadFile,
  pdfReview,
  approvedTables,
  onToggleTable,
  onClearFile,
  onSubmit,
  isSubmitting,
  submitLabel = "Valider les tableaux et lancer l'import",
}: TabularPdfReviewPanelProps) {
  const [zones, setZones] = useState<ReviewedDpgfZone[]>([]);
  const placementId = useId();
  const order = resolveReviewedPdfOrder({ approvedTables, reviewedZones: zones });
  const retainedNative = pdfReview.review.tables.filter(table =>
    isTableApproved(approvedTables, table.source_page, table.table_index)).sort((a, b) => a.table_index - b.table_index);
  const approvedCount = approvedTables.length + zones.length;
  const approvedRows = zones.reduce((count, zone) => count + zone.rows.length, 0) +
    pdfReview.review.tables.reduce((count, table) =>
      count + (isTableApproved(approvedTables, table.source_page, table.table_index) ? table.row_count : 0), 0);
  const reviewState = zones.length ? "reinforced_validation" : pdfReview.review.review_state;
  function acceptZone(zone: ReviewedDpgfZone) {
    // When rereading a page, let the user explicitly add any other native table from it.
    if (!zones.some(previous => previous.page === zone.page)) {
      approvedTables.filter(table => table.sourcePage === zone.page).forEach(onToggleTable);
    }
    const key = buildZoneKey(zone);
    setZones(current => {
      const index = current.findIndex(previous => buildZoneKey(previous) === key);
      return index < 0 ? [...current, zone] : current.map((previous, i) => (
        i === index ? { ...zone, ...(previous.nativePlacement && { nativePlacement: previous.nativePlacement }) } : previous
      ));
    });
  }

  function toggleTable(table: ApprovedPdfTable) {
    // Relative positions were checked against the previous selection on this page.
    setZones(current => current.map(zone => zone.page === table.sourcePage ? withoutNativePlacement(zone) : zone));
    onToggleTable(table);
  }

  const hasSelectableTable = pdfReview.review.tables.some(
    (table) => table.decision !== "reject"
  );
  const { summary } = pdfReview.review;

  return (
    <div
      className={cn(
        "animate-fade-in rounded-control border-2 p-4 sm:p-6",
        reviewStateTone(reviewState)
      )}
    >
      <div className="flex flex-wrap items-start gap-4 sm:flex-nowrap sm:gap-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-foreground">
            {fileName}
            <span className="ml-2 text-xs font-normal text-muted-foreground">
              {fileSizeLabel}
            </span>
          </p>
          <p className="mt-1 text-xs font-medium text-foreground-secondary">
            {reviewStateLabel(reviewState)} ·{" "}
            {plural(summary.approvable_tables + zones.length, "tableau exploitable", "tableaux exploitables")} sur{" "}
            {summary.total_tables + zones.length}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            Le PDF rejoint le mapping standard uniquement après approbation explicite
            des tableaux retenus.
          </p>
        </div>
        <Button variant="outline" size="md" onClick={onClearFile} disabled={isSubmitting}>
          Retirer
        </Button>
      </div>

      <div className="mt-4 space-y-2">
        <TabularPdfRegionEditor loadFile={loadFile} onAccept={acceptZone} disabled={isSubmitting || zones.length >= 32} />
        {[...zones].sort(compareReviewedPdfZones).map((zone, index) => {
          const zoneKey = buildZoneKey(zone);
          const nativeTables = retainedNative.filter(table => table.source_page === zone.page);
          const choices = nativeTables.flatMap(table => (["before", "after"] as const).map(side => ({
            side, tableIndex: table.table_index,
            value: `${side}:${table.table_index}`,
            label: `Placer ${side === "before" ? "avant" : "après"} ${table.title ? `« ${table.title} » (tableau ${table.table_index + 1})`
              : `le tableau ${table.table_index + 1}`}`,
          })));
          const nativePlacement = zone.nativePlacement;
          const fieldId = `${placementId}-${index}`;
          return (
            <div className="space-y-2 rounded-control border border-border-subtle bg-surface p-4"
              key={zoneKey}>
              <div className="flex items-center justify-between gap-2">
                <strong>Zone validée · page {zone.page} · {zone.method === "ocr" ? "scan" : "texte PDF"}</strong>
                <Button type="button" variant="outline" size="sm" disabled={isSubmitting}
                  aria-label={`Retirer la zone ${index + 1} de la page ${zone.page}`}
                  onClick={() => setZones(current => current.filter(candidate => buildZoneKey(candidate) !== zoneKey))}>Retirer la zone</Button>
              </div>
              <p className="text-sm">{zone.headers.join(" · ")} · {plural(zone.rows.length, "ligne", "lignes")}</p>
              {choices.length > 0 && (
                <Field>
                  <FieldLabel htmlFor={fieldId}>Ordre de la zone {index + 1}, page {zone.page}</FieldLabel>
                  <NativeSelect id={fieldId} required disabled={isSubmitting}
                    value={nativePlacement ? `${nativePlacement.side}:${nativePlacement.tableIndex}` : ""}
                    onChange={event => {
                      const choice = choices.find(option => option.value === event.target.value);
                      setZones(current => current.map(candidate => {
                        if (buildZoneKey(candidate) !== zoneKey) return candidate;
                        if (!choice) return withoutNativePlacement(candidate);
                        return { ...candidate, nativePlacement: { side: choice.side, tableIndex: choice.tableIndex } };
                      }));
                    }}>
                    <option value="">Choisir la position de la zone</option>
                    {choices.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </NativeSelect>
                </Field>
              )}
            </div>
          );
        })}
        {zones.length > 0 && pdfReview.tables.some(table => zones.some(zone => zone.page === table.page)) &&
          <p className="text-sm">Sur une page relue, cochez les tableaux automatiques supplémentaires à importer en plus des zones validées.</p>}
      </div>

      <dl className="mt-4 grid gap-4 sm:grid-cols-3">
        {[
          { label: "Tableaux proposés", value: summary.approvable_tables + zones.length },
          { label: "Tableaux rejetés", value: summary.rejected_tables },
          { label: "Lignes retenues", value: approvedRows },
        ].map((stat) => (
          <div key={stat.label} className="rounded-control border border-border-subtle bg-surface px-4 py-2">
            <dt className="text-micro uppercase tracking-wide text-muted-foreground">{stat.label}</dt>
            <dd className="mt-1 text-lg font-semibold text-foreground">{stat.value}</dd>
          </div>
        ))}
      </dl>

      <div className="mt-4 space-y-4">
        {pdfReview.review.tables.map((table) => {
          const selected = isTableApproved(
            approvedTables,
            table.source_page,
            table.table_index
          );
          const selectable = table.decision !== "reject";

          return (
            <label
              key={buildTableKey(table.source_page, table.table_index)}
              className={cn(
                "block rounded-control border bg-surface px-4 py-4",
                selected ? "border-primary ring-1 ring-primary/20" : "border-border-subtle",
                selectable ? "cursor-pointer" : "cursor-not-allowed opacity-80"
              )}
            >
              <div className="flex items-start gap-4">
                <input
                  type="checkbox"
                  className="mt-1 size-4 accent-primary"
                  checked={selected}
                  disabled={!selectable || isSubmitting}
                  onChange={() =>
                    toggleTable({
                      sourcePage: table.source_page,
                      tableIndex: table.table_index,
                    })
                  }
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-foreground">
                      {table.title || `Tableau page ${table.source_page}`}
                    </p>
                    <Badge size="sm">
                      p.{table.source_page} · tableau {table.table_index + 1}
                    </Badge>
                    <Badge size="sm">
                      {plural(table.row_count, "ligne", "lignes")}
                    </Badge>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Colonnes : {table.headers.join(" · ") || "Aucune"}
                  </p>
                  {table.issues.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {table.issues.map((issue) => (
                        <Badge
                          key={`${table.source_page}:${table.table_index}:${issue.code}`}
                          size="sm"
                          variant={issue.severity === "error" ? "danger" : "warning"}
                          className="h-auto min-h-5 whitespace-normal py-1"
                        >
                          {issue.message}
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                  {table.sample_rows.length > 0 ? (
                    <div
                      className="relative mt-2 overflow-x-auto rounded-control border border-border bg-surface-subtle"
                      role="region"
                      aria-label={`Exemple de lignes, page ${table.source_page}`}
                      tabIndex={0}
                    >
                      <table className="sheet-table min-w-full text-left text-xs text-foreground-secondary">
                        <caption className="sr-only">
                          Exemple de lignes du tableau page {table.source_page}
                        </caption>
                        <tbody>
                          {table.sample_rows.slice(0, 2).map((row, rowIndex) => (
                            <tr
                              key={`${table.source_page}:${table.table_index}:sample:${rowIndex}`}
                              className="border-t border-border first:border-t-0"
                            >
                              {row.map((cell, cellIndex) => (
                                <td
                                  key={`${table.source_page}:${table.table_index}:sample:${rowIndex}:${cellIndex}`}
                                  className="px-cell-x py-cell-y"
                                >
                                  {cell || "—"}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </div>
              </div>
            </label>
          );
        })}
      </div>

      {!order.ok && <p role="status" className="mt-4 text-sm text-warning">{order.error}</p>}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-border-subtle pt-4">
        <p className="text-xs text-foreground-secondary">
          {approvedCount > 0
            ? `${plural(approvedCount, "tableau retenu", "tableaux retenus")} avant mapping canonique.`
            : hasSelectableTable
              ? "Sélectionnez au moins un tableau à retenir."
              : "Aucun tableau exploitable n’a été retenu pour ce PDF."}
        </p>
        <Button
          size="lg"
          disabled={approvedCount === 0 || !order.ok}
          loading={isSubmitting}
          onClick={() => {
            if (!order.ok) return;
            onSubmit(zones.length ? order.zones.map(({ zone }) =>
              order.nativeIndexesByPage.has(zone.page) ? zone : withoutNativePlacement(zone)) : undefined);
          }}
        >
          {submitLabel}
        </Button>
      </div>
    </div>
  );
}
