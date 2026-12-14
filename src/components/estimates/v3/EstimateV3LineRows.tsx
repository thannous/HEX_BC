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

const BATCH_SIZE = 32;

// A wrapped designation changes the average height. Sample only the first
// three full groups, which are always laid out, and ignore isolated tall rows.
function observeRowSize(first: HTMLTableSectionElement | null) {
  const table = first?.closest("table");
  if (!table || typeof ResizeObserver === "undefined") return;
  const heights = new Map<Element, number>();
  const observer = new ResizeObserver((entries) => {
    for (const { target, contentRect } of entries) heights.set(target, contentRect.height);
    if (heights.size !== 3) return;
    const median = Array.from(heights.values()).sort((a, b) => a - b)[1];
    if (median > 0) table.style.setProperty("--observed-row-size", `${median / BATCH_SIZE}px`);
  });
  for (const body of Array.from(table.tBodies).slice(0, 3)) observer.observe(body);
  return () => {
    observer.disconnect();
    table.style.removeProperty("--observed-row-size");
  };
}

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
        ref={grouped && offset === 0 ? observeRowSize : undefined}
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
