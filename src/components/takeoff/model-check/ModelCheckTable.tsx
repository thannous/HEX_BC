"use client";

import { Fragment, memo, useEffect, useMemo, useRef } from "react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { observeTableRows } from "@/components/ui/observe-table-rows";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { MODEL_CHECK_STATUS_LABELS, type ModelCheckRow } from "@/lib/takeoff/model-check/model-comparison";
import { cn } from "@/lib/utils";

import { formatModelGap, formatModelQuantity, isFlaggedModelRow, MODEL_CHECK_STATUS_TONES } from "./model-check-format";

import styles from "./model-check-table.module.css";

const GROUP_ROWS = 32;

type Props = {
  rows: readonly ModelCheckRow[];
  notes: Readonly<Record<string, string>>;
  onNoteChange: (levelKey: string, note: string) => void;
};

const ROW_TONES: Partial<Record<ModelCheckRow["status"], string>> = {
  gap: "bg-warning-light/50",
  model_partial: "bg-warning-light/50",
  absent_takeoff: "bg-danger-subtle/60",
  absent_model: "bg-danger-subtle/60",
  unmatched: "bg-surface-subtle",
  unit_mismatch: "bg-surface-subtle",
};

function byLevel(rows: readonly ModelCheckRow[]) {
  const levels: Array<{ key: string; label: string; remaining: number; rows: ModelCheckRow[] }> = [];
  for (const [index, row] of rows.entries()) {
    const last = levels.at(-1);
    if (last?.key === row.levelKey) last.rows.push(row);
    else levels.push({ key: row.levelKey, label: row.levelLabel, remaining: rows.length - index, rows: [row] });
  }
  return levels;
}

// Notes are held by the level heading. A note does not change any quantity,
// and a new threshold only changes rows that cross it.
const ComparisonRow = memo(function ComparisonRow({ row }: { row: ModelCheckRow }) {
  return (
    <tr role="row" data-status={row.status} className={cn(ROW_TONES[row.status])}>
      <td role="cell" className="font-medium">{row.label}</td>
      <td role="cell" data-figure>
        {formatModelQuantity(row.takeoff, row.unit)}
        {row.partial && <span className="block text-xs text-muted-foreground">métré partiel</span>}
      </td>
      <td role="cell" data-figure>
        {formatModelQuantity(row.model, row.unit)}
        {row.modelMissing > 0 && <span className="block text-xs text-muted-foreground">
          total partiel : {row.modelMissing} ligne{row.modelMissing > 1 ? "s" : ""} sans {row.measure === "length" ? "longueur" : "nombre"}
        </span>}
      </td>
      <td role="cell" data-figure>{formatModelGap(row.gap, row.unit)}</td>
      <td role="cell" data-figure
        className={isFlaggedModelRow(row.status) && row.gapPercent !== null ? "font-semibold" : undefined}>
        {row.gapPercent === null ? "—" : `${formatModelGap(row.gapPercent, "", 1)} %`}
      </td>
      <td role="cell">
        <Badge variant={MODEL_CHECK_STATUS_TONES[row.status]} size="sm">{MODEL_CHECK_STATUS_LABELS[row.status]}</Badge>
      </td>
      <td role="cell" className="min-w-48 whitespace-normal py-1 text-muted-foreground">{row.postes.join(" · ") || "—"}</td>
    </tr>
  );
});

const LevelRows = memo(function LevelRows({
  rows, grouped, remaining,
}: Pick<Props, "rows"> & { grouped: boolean; remaining: number }) {
  const renderRow = (row: ModelCheckRow) => <ComparisonRow key={row.id} row={row} />;
  if (!grouped) return rows.map(renderRow);
  const groups = [];
  for (let offset = 0; offset < rows.length; offset += GROUP_ROWS) {
    const group = rows.slice(offset, offset + GROUP_ROWS);
    // Keep at least 64 rows laid out at the end, even across one-row levels.
    const atEnd = remaining - offset - group.length < 2 * GROUP_ROWS;
    groups.push(
      <tbody
        key={offset}
        data-table-end={atEnd ? "" : undefined}
        role="rowgroup"
        className={styles.batch}
        style={{ "--rows": group.length } as React.CSSProperties}
      >
        {group.map(renderRow)}
      </tbody>
    );
  }
  return groups;
});

/** The comparison, level by level: each level's note in its heading, the rows to look at tinted. */
export function ModelCheckTable({ rows, notes, onNoteChange }: Props) {
  const levels = useMemo(() => byLevel(rows), [rows]);
  const grouped = rows.length >= 256;
  const table = useRef<HTMLTableElement>(null);
  // Grouping replaces the row groups, typing in a note leaves them in place.
  useEffect(() => {
    if (grouped) return observeTableRows(table.current);
  }, [grouped, levels]);

  const body = levels.map((level) => {
    const heading = (
      <tr role="row" className="bg-surface">
        <th role="columnheader" scope="colgroup" colSpan={7} className="py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-foreground">{level.label}</span>
            <Input size="sm" className="max-w-md" value={notes[level.key] ?? ""} placeholder="Note du niveau"
              aria-label={`Note du niveau ${level.label}`} maxLength={500}
              onValueChange={(value) => onNoteChange(level.key, value)} />
          </div>
        </th>
      </tr>
    );
    return (
      <Fragment key={level.key}>
        {grouped ? <tbody role="rowgroup" data-group-heading="">{heading}</tbody> : heading}
        <LevelRows rows={level.rows} grouped={grouped} remaining={level.remaining} />
      </Fragment>
    );
  });
  return (
    <RegisterTableScroll label="Comparaison avec la maquette">
      <table ref={table} role="table" data-register="atelier" className={cn("register-table", grouped && styles.longTable)}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">Réseau et diamètre</th>
            <th role="columnheader" scope="col" data-figure>Métré MergeOne</th>
            <th role="columnheader" scope="col" data-figure>Maquette</th>
            <th role="columnheader" scope="col" data-figure>Écart</th>
            <th role="columnheader" scope="col" data-figure>Écart %</th>
            <th role="columnheader" scope="col">Statut</th>
            <th role="columnheader" scope="col">Postes MergeOne</th>
          </tr>
        </thead>
        {grouped ? body : <tbody role="rowgroup">{body}</tbody>}
      </table>
    </RegisterTableScroll>
  );
}
