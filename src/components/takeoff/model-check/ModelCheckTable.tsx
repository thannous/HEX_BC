"use client";

import { Fragment } from "react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { MODEL_CHECK_STATUS_LABELS, type ModelCheckRow } from "@/lib/takeoff/model-check/model-comparison";
import { cn } from "@/lib/utils";

import { formatModelGap, formatModelQuantity, isFlaggedModelRow, MODEL_CHECK_STATUS_TONES } from "./model-check-format";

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

/** The comparison, level by level: each level's note in its heading, the rows to look at tinted. */
export function ModelCheckTable({ rows, notes, onNoteChange }: Props) {
  const levels: Array<{ key: string; label: string; rows: ModelCheckRow[] }> = [];
  for (const row of rows) {
    const last = levels.at(-1);
    if (last?.key === row.levelKey) last.rows.push(row);
    else levels.push({ key: row.levelKey, label: row.levelLabel, rows: [row] });
  }
  return (
    <div className="overflow-x-auto rounded-control border border-border" role="region" tabIndex={0}
      aria-labelledby="model-check-table-title">
      <table className="sheet-table w-full min-w-[860px] text-left text-sm">
        <thead className="bg-surface-subtle text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-cell-x py-cell-y">Réseau et diamètre</th>
            <th scope="col" className="px-cell-x py-cell-y text-right">Métré MergeOne</th>
            <th scope="col" className="px-cell-x py-cell-y text-right">Maquette</th>
            <th scope="col" className="px-cell-x py-cell-y text-right">Écart</th>
            <th scope="col" className="px-cell-x py-cell-y text-right">Écart %</th>
            <th scope="col" className="px-cell-x py-cell-y">Statut</th>
            <th scope="col" className="px-cell-x py-cell-y">Postes MergeOne</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {levels.map((level) => (
            <Fragment key={level.key}>
              <tr className="bg-surface">
                <th scope="colgroup" colSpan={7} className="px-cell-x py-cell-y">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-foreground">{level.label}</span>
                    <Input size="sm" className="max-w-md" value={notes[level.key] ?? ""} placeholder="Note du niveau"
                      aria-label={`Note du niveau ${level.label}`} maxLength={500}
                      onValueChange={(value) => onNoteChange(level.key, value)} />
                  </div>
                </th>
              </tr>
              {level.rows.map((row) => (
                <tr key={row.id} data-status={row.status} className={cn(ROW_TONES[row.status])}>
                  <td className="px-cell-x py-cell-y font-medium">{row.label}</td>
                  <td className="px-cell-x py-cell-y text-right tabular-nums">
                    {formatModelQuantity(row.takeoff, row.unit)}
                    {row.partial && <span className="block text-xs text-muted-foreground">métré partiel</span>}
                  </td>
                  <td className="px-cell-x py-cell-y text-right tabular-nums">
                    {formatModelQuantity(row.model, row.unit)}
                    {row.modelMissing > 0 && <span className="block text-xs text-muted-foreground">
                      total partiel : {row.modelMissing} ligne{row.modelMissing > 1 ? "s" : ""} sans {row.measure === "length" ? "longueur" : "nombre"}
                    </span>}
                  </td>
                  <td className="px-cell-x py-cell-y text-right tabular-nums">{formatModelGap(row.gap, row.unit)}</td>
                  <td className={cn("px-cell-x py-cell-y text-right tabular-nums", isFlaggedModelRow(row.status) && row.gapPercent !== null
                    && "font-semibold")}>
                    {row.gapPercent === null ? "—" : `${formatModelGap(row.gapPercent, "", 1)} %`}
                  </td>
                  <td className="px-cell-x py-cell-y">
                    <Badge variant={MODEL_CHECK_STATUS_TONES[row.status]} size="sm">{MODEL_CHECK_STATUS_LABELS[row.status]}</Badge>
                  </td>
                  <td className="px-cell-x py-cell-y text-xs text-muted-foreground">{row.postes.join(" · ") || "—"}</td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}
