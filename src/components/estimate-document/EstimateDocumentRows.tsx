"use client";

import { observeTableRows } from "@/components/ui/observe-table-rows";
import type { EstimatePdfDensity } from "@/lib/estimates/pdf-layout";

/** Only text printed in the chosen layout crosses the server/client boundary.
 * No item records, internal rates, or hidden columns are needed for hydration. */
type Prices = [] | [unit: string] | [fo: string | null, mo: string | null];
export type DocumentRowText = {
  depth: number;
  title: string;
  prices: Prices;
  total: string | null;
} & (
  | { kind: "section"; number: string | null }
  | { kind: "line"; quantity: string; unit: string }
);

type RowProps<Kind extends DocumentRowText["kind"]> = {
  row: Extract<DocumentRowText, { kind: Kind }>;
};

function SectionRow({ row }: RowProps<"section">) {
  const { depth } = row;
  const sectionRowClassName = [
    "print-color-adjust print-avoid-break-inside",
    depth === 0
      ? "bg-brand-blue text-white"
      : depth === 1
        ? "bg-[var(--slate-200)] text-[var(--slate-800)]"
        : depth === 2
          ? "bg-white text-[var(--slate-800)]"
          : "bg-[var(--slate-50)] text-[var(--slate-700)]",
  ].join(" ");
  return (
    <tr role="row" className={sectionRowClassName}>
      <td role="cell" className={depth === 2 ? "border-l-4 border-l-brand-orange" : undefined}>
        <div style={{ paddingLeft: `${depth * 14}px` }}>
          <div className={`${depth === 0 ? "text-[11px]" : "text-xs"} font-bold uppercase tracking-wide`}>
            {row.number ? (
              <span className={`mr-2 ${depth === 0 ? "text-white/80" : "text-[var(--slate-500)]"}`}>
                {row.number}
              </span>
            ) : null}
            <span>{row.title}</span>
          </div>
        </div>
      </td>
      <td role="cell">-</td>
      <td role="cell">-</td>
      {row.prices.length === 1 ? (
        <td role="cell">-</td>
      ) : null}
      {row.prices.length === 2 ? (
        <>
          <td role="cell" className="font-semibold">{row.prices[0]}</td>
          <td role="cell" className="font-semibold">{row.prices[1]}</td>
        </>
      ) : null}
      <td role="cell">{row.total}</td>
    </tr>
  );
}

function LineRow({ row }: RowProps<"line">) {
  return (
    <tr role="row" className="bg-white print-color-adjust print-avoid-break-inside">
      <td role="cell" className="font-medium text-slate-800 print:text-slate-900">
        <div
          style={{ paddingLeft: `${row.depth * 16}px` }}
          className="flex items-center gap-2"
        >
          <span>
            {/* TI-539 : même mention et même forme que la copie commerciale émise. */}
            {row.title}
          </span>
        </div>
      </td>
      <td role="cell" className="font-semibold">{row.quantity}</td>
      <td role="cell">{row.unit}</td>
      {row.prices.length === 1 ? (
        <td role="cell">{row.prices[0]}</td>
      ) : null}
      {row.prices.length === 2 ? (
        <>
          <td role="cell">{row.prices[0]}</td>
          <td role="cell">{row.prices[1]}</td>
        </>
      ) : null}
      <td role="cell">{row.total}</td>
    </tr>
  );
}

const BATCH_SIZE = 32;
const BODY_CLASSES = "divide-y divide-[var(--slate-300)] text-[13px] print:text-foreground";

function renderRow(row: DocumentRowText, index: number) {
  return row.kind === "section"
    ? <SectionRow key={index} row={row} />
    : <LineRow key={index} row={row} />;
}

export function EstimateDocumentRows({
  rows,
  density,
  grouped,
}: Readonly<{ rows: readonly DocumentRowText[]; density: EstimatePdfDensity; grouped: boolean }>) {
  if (!grouped) {
    return (
      <tbody className={BODY_CLASSES} data-row-density={density} role="rowgroup">
        {rows.map(renderRow)}
      </tbody>
    );
  }
  const bodies = [];
  for (let offset = 0; offset < rows.length; offset += BATCH_SIZE) {
    const group = rows.slice(offset, offset + BATCH_SIZE);
    bodies.push(
      <tbody
        className={BODY_CLASSES}
        data-row-density={density}
        ref={offset === 0 ? observeTableRows : undefined}
        key={offset}
        role="rowgroup"
        style={{ "--lines": group.length } as React.CSSProperties}
      >
        {group.map(renderRow)}
      </tbody>
    );
  }
  return bodies;
}
