"use client";

import { observeTableRows } from "@/components/ui/observe-table-rows";
import type { DocumentMention } from "@/lib/estimates/document-mention";
import type { EstimatePdfDensity } from "@/lib/estimates/pdf-layout";
import { DocumentDesignation } from "./DocumentDesignation";

/** One value per displayed cell. Grouping by column removes repeated field
 * names from the React payload and keeps prices formatted on the server. */
export type DocumentColumns = {
  depth: number[];
  title: string[];
  quantity: string[];
  unit: string[];
  sections: Record<number, { number: string | null }>;
  mentions: Partial<Record<number, DocumentMention>>;
  prices: (string | null)[][];
  total: (string | null)[];
};

function renderSection(rows: DocumentColumns, index: number, number: string | null) {
  const depth = rows.depth[index];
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
    <tr key={index} role="row" data-document-section="" className={sectionRowClassName}>
      <td role="cell" className={depth === 2 ? "border-l-4 border-l-brand-orange" : undefined}>
        <div style={{ paddingLeft: `${depth * 14}px` }}>
          <div className={`${depth === 0 ? "text-[11px]" : "text-xs"} font-bold uppercase tracking-wide`}>
            {number ? (
              <span className={`mr-2 ${depth === 0 ? "text-white/80" : "text-[var(--slate-500)]"}`}>
                {number}
              </span>
            ) : null}
            <span>{rows.title[index]}</span>
          </div>
        </div>
      </td>
      <td role="cell">-</td>
      <td role="cell">-</td>
      {rows.prices.length === 1 ? (
        <td role="cell">-</td>
      ) : null}
      {rows.prices.length === 2 ? (
        <>
          <td role="cell" className="font-semibold">{rows.prices[0][index]}</td>
          <td role="cell" className="font-semibold">{rows.prices[1][index]}</td>
        </>
      ) : null}
      <td role="cell">{rows.total[index]}</td>
    </tr>
  );
}

function renderRow(rows: DocumentColumns, index: number, indent: number) {
  const section = rows.sections[index];
  if (section) return renderSection(rows, index, section.number);
  const inset = rows.depth[index] === indent
    ? undefined
    : { "--line-inset": `${rows.depth[index] * 16}px` } as React.CSSProperties;
  return (
    <tr key={index} role="row">
      <td role="cell"><div style={inset}><DocumentDesignation mention={rows.mentions[index]} title={rows.title[index]} /></div></td>
      <td role="cell">{rows.quantity[index]}</td>
      <td role="cell">{rows.unit[index]}</td>
      {rows.prices.length > 0 ? <td role="cell">{rows.prices[0][index]}</td> : null}
      {rows.prices.length > 1 ? <td role="cell">{rows.prices[1][index]}</td> : null}
      <td role="cell">{rows.total[index]}</td>
    </tr>
  );
}

const BATCH_SIZE = 32;
const BODY_CLASSES = "divide-y divide-[var(--slate-300)] text-[13px] print:text-foreground";

export function EstimateDocumentRows({
  rows,
  density,
  grouped,
}: Readonly<{ rows: DocumentColumns; density: EstimatePdfDensity; grouped: boolean }>) {
  const count = rows.title.length;
  function body(offset: number) {
    const end = grouped ? Math.min(count, offset + BATCH_SIZE) : count;
    const indent = grouped ? rows.depth[offset] : 0;
    const lines = [];
    for (let i = offset; i < end; i++) lines.push(renderRow(rows, i, indent));
    return (
      <tbody
        className={BODY_CLASSES}
        data-row-density={density}
        ref={grouped && offset === 0 ? observeTableRows : undefined}
        key={offset}
        role="rowgroup"
        style={grouped ? {
          "--lines": end - offset,
          "--line-inset": `${indent * 16}px`,
        } as React.CSSProperties : undefined}
      >
        {lines}
      </tbody>
    );
  }
  if (!grouped) return body(0);
  const bodies = [];
  for (let offset = 0; offset < count; offset += BATCH_SIZE) bodies.push(body(offset));
  return bodies;
}
