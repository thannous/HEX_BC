"use client";

import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import type { TakeoffDpgfComparisonRow } from "@/lib/takeoff/types";

import { STATUS_LABELS, STATUS_SIGN } from "@/components/takeoff/takeoff-dpgf-compare-view/constants";
import { formatNumber, formatPercent } from "@/components/takeoff/takeoff-dpgf-compare-view/utils";

type DpgfRowListProps = {
  filteredRows: TakeoffDpgfComparisonRow[];
  /** All the lines of the view, before the filters: the count the visible ones are read against. */
  total: number;
  selectedRowId: string | null;
  onSelectRow: (rowId: string) => void;
};

const quantity = (value: number | null, unit: string | null) =>
  value === null ? "—" : `${formatNumber(value)} ${unit ?? ""}`.trim();

/**
 * The DPGF lines as one register table: one line per row, the figures aligned, the status as its sign and word. The
 * label opens the line's review in the aside, which holds what a row card used to repeat (composition, linked items).
 */
export function DpgfRowList({ filteredRows, total, selectedRowId, onSelectRow }: Readonly<DpgfRowListProps>) {
  return (
    <section className="review-card dpgf-rows" data-flush="" aria-label="Lignes DPGF">
      <header className="review-card-heading">
        <h3>Lignes DPGF</h3>
        <span className="review-card-fact typo-data">{filteredRows.length} / {total}</span>
      </header>
      {filteredRows.length === 0 ? (
        <p className="review-note">Aucun résultat pour ce filtre.</p>
      ) : (
        <div className="review-table-scroll">
          <table className="register-table" data-register="synthese">
            <thead>
              <tr>
                <th scope="col" data-figure="">N°</th>
                <th scope="col">Ligne DPGF</th>
                <th scope="col" data-figure="">DPGF</th>
                <th scope="col" data-figure="">Métré</th>
                <th scope="col" data-figure="">Écart</th>
                <th scope="col" data-figure="">Preuves</th>
                <th scope="col">Statut</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((row) => {
                const selected = row.line_id === selectedRowId;
                // The measure the gap is judged on: the line's total when other takeoffs feed it (TI-696).
                const measured = row.takeoff_quantity === null ? null : row.composition?.total_quantity ?? row.takeoff_quantity;
                return (
                  <tr key={row.line_id} data-selected={selected ? "" : undefined} aria-current={selected ? "true" : undefined}>
                    <td data-figure="">{row.dpgf.position}</td>
                    <td className="dpgf-label-cell">
                      <button type="button" className="review-row-button" onClick={() => onSelectRow(row.line_id)}>
                        <OneLine>{row.line_label}</OneLine>
                      </button>
                    </td>
                    <td data-figure="">{quantity(row.dpgf_quantity, row.dpgf.unit)}</td>
                    <td data-figure="">{quantity(measured, row.quantity_unit)}</td>
                    <td data-figure="">
                      {row.delta_absolute === null ? "—" : `${formatNumber(row.delta_absolute)} · ${formatPercent(row.delta_percent)}`}
                    </td>
                    <td data-figure="">{row.proofs.length}</td>
                    <td>
                      <span className="review-state">
                        <StateSign kind={STATUS_SIGN[row.review_status]} />
                        {STATUS_LABELS[row.review_status]}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
