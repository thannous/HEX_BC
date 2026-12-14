"use client";

import { observeTableRows } from "@/components/ui/observe-table-rows";

export type DraftLineText = {
  title: string;
  quantity: string;
  unit: { code: string; label: string } | null;
  status: string | null;
  tax: string;
  price: string;
  total: string;
};

const BATCH_SIZE = 32;

/** Server-formatted text only. Keep the complete table in the initial HTML
 * for printing and find-in-page, without sending every cell twice in React. */
export function EstimateV3LineRows({
  rows,
  grouped,
}: Readonly<{ rows: readonly DraftLineText[]; grouped: boolean }>) {
  const bodies = [];
  const size = grouped ? BATCH_SIZE : rows.length;
  for (let offset = 0; offset < rows.length; offset += size) {
    const group = grouped ? rows.slice(offset, offset + size) : rows;
    bodies.push(
      <tbody
        key={offset}
        ref={grouped && offset === 0 ? observeTableRows : undefined}
        role="rowgroup"
        style={grouped ? { "--lines": group.length } as React.CSSProperties : undefined}
      >
        {group.map((row, index) => (
          <tr key={index} role="row">
            <th scope="row" role="rowheader">{row.title}</th>
            <td role="cell" data-label="Quantité">
              {row.quantity}
              {row.unit ? <> <abbr title={row.unit.label}>{row.unit.code}</abbr></> : null}
            </td>
            <td role="cell" data-label="Statut">{row.status}</td>
            <td role="cell" data-label="TVA">{row.tax}</td>
            <td role="cell" data-label="PU HT">{row.price}</td>
            <td role="cell" data-label="Net HT">{row.total}</td>
          </tr>
        ))}
      </tbody>
    );
  }
  return bodies;
}
