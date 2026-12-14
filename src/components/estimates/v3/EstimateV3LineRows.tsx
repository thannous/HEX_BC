"use client";

export type DraftLineText = {
  title: string;
  quantity: string;
  unit: { code: string; label: string } | null;
  status: string | null;
  tax: string;
  price: string;
  total: string;
};

/** Server-formatted text only. Keep the complete table in the initial HTML
 * for printing and find-in-page, without sending every cell twice in React. */
export function EstimateV3LineRows({ rows }: Readonly<{ rows: readonly DraftLineText[] }>) {
  return (
    <tbody role="rowgroup">
      {rows.map((row, index) => (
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
