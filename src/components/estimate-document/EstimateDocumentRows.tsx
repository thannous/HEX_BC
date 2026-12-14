"use client";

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
  cellPadding: string;
};

function SectionRow({ row, cellPadding }: RowProps<"section">) {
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
    <tr className={sectionRowClassName}>
      <td
        className={`px-4 sm:px-6 print:px-4 ${cellPadding} ${depth === 2 ? "border-l-4 border-l-brand-orange" : ""}`}
      >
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
      <td className={`w-16 px-2 text-center sm:px-3 print:px-2 ${cellPadding}`}>
        -
      </td>
      <td className={`w-14 px-2 text-center sm:px-3 print:px-2 ${cellPadding}`}>
        -
      </td>
      {row.prices.length === 1 ? (
        <td className={`w-24 px-2 text-right sm:px-3 print:px-2 ${cellPadding}`}>
          -
        </td>
      ) : null}
      {row.prices.length === 2 ? (
        <>
          <td className={`w-24 px-2 text-right font-semibold sm:px-3 print:px-2 ${cellPadding}`}>
            {row.prices[0]}
          </td>
          <td className={`w-24 px-2 text-right font-semibold sm:px-3 print:px-2 ${cellPadding}`}>
            {row.prices[1]}
          </td>
        </>
      ) : null}
      <td className={`w-28 px-3 text-right font-bold sm:px-4 print:px-2 ${cellPadding}`}>
        {row.total}
      </td>
    </tr>
  );
}

function LineRow({ row, cellPadding }: RowProps<"line">) {
  return (
    <tr className="bg-white print-color-adjust print-avoid-break-inside">
      <td className={`px-4 font-medium text-slate-800 sm:px-6 print:px-4 print:text-slate-900 ${cellPadding}`}>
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
      <td className={`w-16 px-2 text-center font-semibold sm:px-3 print:px-2 ${cellPadding}`}>
        {row.quantity}
      </td>
      <td className={`w-14 px-2 text-center sm:px-3 print:px-2 ${cellPadding}`}>
        {row.unit}
      </td>
      {row.prices.length === 1 ? (
        <td className={`w-24 px-2 text-right sm:px-3 print:px-2 ${cellPadding}`}>
          {row.prices[0]}
        </td>
      ) : null}
      {row.prices.length === 2 ? (
        <>
          <td className={`w-24 px-2 text-right sm:px-3 print:px-2 ${cellPadding}`}>
            {row.prices[0]}
          </td>
          <td className={`w-24 px-2 text-right sm:px-3 print:px-2 ${cellPadding}`}>
            {row.prices[1]}
          </td>
        </>
      ) : null}
      <td className={`w-28 px-3 text-right font-bold sm:px-4 print:px-2 ${cellPadding}`}>
        {row.total}
      </td>
    </tr>
  );
}

export function EstimateDocumentRows({
  rows,
  density,
}: Readonly<{ rows: readonly DocumentRowText[]; density: EstimatePdfDensity }>) {
  const cellPadding =
    density === "compact" ? "py-1.5" : density === "comfortable" ? "py-3.5" : "py-2.5";
  // A read-only document has no per-row state. Do not send an extra UUID for every line.
  return rows.map((row, index) => row.kind === "section" ? (
    <SectionRow key={index} row={row} cellPadding={cellPadding} />
  ) : (
    <LineRow key={index} row={row} cellPadding={cellPadding} />
  ));
}
