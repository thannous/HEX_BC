import type { ReactNode } from "react";
import { InfoPopover } from "@/components/ui/info-popover";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import type { Metrics } from "@/lib/finance/metrics";
import type {
  Credit,
  DocumentNumbers,
  Job,
  Invoice,
  Flow,
  Guarantee,
  Plan,
  ProjectSource,
} from "@/lib/finance/plan";

export const tabs = {
  overview: "Synthèse",
  jobs: "Rentabilité",
  cash: "Trésorerie",
  invoices: "Facturation",
  guarantees: "Garanties",
};
export type Tab = keyof typeof tabs;
export type Edit =
  | { kind: "credits"; item?: Credit; invoiceId: string }
  | { kind: "company" }
  | { kind: "jobs"; item?: Job; source?: ProjectSource }
  | { kind: "flows"; item?: Flow }
  | { kind: "invoices"; item?: Invoice }
  | { kind: "guarantees"; item?: Guarantee };

export type View = {
  numbers: DocumentNumbers;
  numbering: boolean;
  plan: Plan;
  metrics: Metrics;
  edit: (view: Edit) => void;
};

export const stateNames = { draft: "À facturer", issued: "Émise", dispute: "En litige" };
export const releaseNames = {
  watch: "À vérifier",
  blocked: "Bloquée",
  confirmed: "Confirmée",
  released: "Libérée",
};

export function num(v: number, precision = 2) {
  return (v === 0 ? 0 : v).toLocaleString("fr-FR", { maximumFractionDigits: precision }).replace("-", "−");
}
// An amount with cents shows both decimals: 1 368,50 €, never 1 368,5 €.
export function eur(cents: number | null) {
  if (cents === null) return "—";
  const euros = (cents === 0 ? 0 : cents / 100).toLocaleString("fr-FR", {
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return euros.replace("-", "−") + " €";
}
export const signed = (c: number) => (c > 0 ? "+" : "") + eur(c);
export const percent = (ratio: number | null) => (ratio === null ? "—" : num(100 * ratio, 1) + " %");
export function date(day: string | null, full = false) {
  if (!day) return "—";
  return new Date(day + "T00:00:00Z").toLocaleDateString("fr-FR", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: full ? "numeric" : undefined,
  });
}

export type Help = { meaning?: string; formula?: string; detail?: string; source?: string };
export function Explain({ title, meaning, formula, detail, source, size }: Help & { title: string; size?: "sm" }) {
  return (
    <InfoPopover size={size} title={title} label={"Comprendre · " + title}>
      {meaning && <p>{meaning}</p>}
      {formula && (
        <p>
          <b className="block font-medium text-foreground">Calcul</b>
          {formula}
        </p>
      )}
      {detail && (
        <p className="tabular-nums">
          <b className="block font-medium text-foreground">Détail</b>
          {detail}
        </p>
      )}
      {source && <p className="border-t border-border pt-2 text-xs">Source · {source}</p>}
    </InfoPopover>
  );
}

export function Figure({
  label,
  value,
  note,
  help,
  alert,
  onClick,
}: {
  label: string;
  value: string;
  /** Only what the page does not already say. */
  note?: string;
  help: Help;
  alert?: boolean;
  onClick?: () => void;
}) {
  const figure = { label, value, note, tone: alert ? ("danger" as const) : undefined, help: <Explain size="sm" title={label} {...help} /> };
  return onClick ? <KeyFigure {...figure} onClick={onClick} /> : <KeyFigure {...figure} />;
}

export function Figures({ children }: { children: ReactNode }) {
  return <KeyFigureGrid framed>{children}</KeyFigureGrid>;
}

export function Panel({
  title,
  help,
  actions,
  children,
}: {
  title: string;
  help?: Help;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <RegisterCard
      title={title}
      actions={
        help || actions ? (
          <>
            {help && <Explain title={title} {...help} />}
            {actions}
          </>
        ) : undefined
      }
    >
      {children}
    </RegisterCard>
  );
}

/** A column header; `figure` puts its amounts, rates and quantities on the right, with `data-figure` on their cells. */
type Header = string | { label: string; figure: true } | { label: string; className: string };

export function Table({ title, headers, children }: { title: string; headers: Header[]; children: ReactNode }) {
  return (
    // To the edges of its panel: the table brings its own inset.
    <RegisterTableScroll label={title} className="-mx-6">
      <table className="register-table">
        <thead>
          <tr>
            {headers.map((header) => {
              const label = typeof header === "string" ? header : header.label;
              const figure = typeof header === "object" && "figure" in header ? true : undefined;
              const className = typeof header === "object" && "className" in header ? header.className : undefined;
              return (
                <th key={label} scope="col" data-figure={figure} className={className}>
                  {label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </RegisterTableScroll>
  );
}

export const muted = "text-sm leading-relaxed text-muted-foreground";
