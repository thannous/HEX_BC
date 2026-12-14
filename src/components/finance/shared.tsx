import { Button } from "@/components/ui/button";
import type { ReactNode } from "react";
import { InfoPopover } from "@/components/ui/info-popover";
import { cn } from "@/lib/utils";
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

export type Help = { meaning: string; formula: string; detail?: string; source: string };
export function Explain({ title, meaning, formula, detail, source }: Help & { title: string }) {
  return (
    <InfoPopover title={title} label={"Comprendre · " + title}>
      <p>{meaning}</p>
      <p>
        <b className="block font-medium text-foreground">Calcul</b>
        {formula}
      </p>
      {detail && (
        <p className="tabular-nums">
          <b className="block font-medium text-foreground">Détail</b>
          {detail}
        </p>
      )}
      <p className="border-t border-border pt-2 text-xs">Source · {source}</p>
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
  note: string;
  help: Help;
  alert?: boolean;
  onClick?: () => void;
}) {
  return (
    <div className="min-w-0 bg-surface px-2 pb-2 pt-2 sm:px-4 sm:pb-4">
      <div className="flex items-center justify-between gap-1 text-sm text-muted-foreground">
        <span>{label}</span>
        <Explain title={label} {...help} />
      </div>
      <div
        className={cn(
          "mt-1 break-words text-xl sm:text-2xl font-medium tracking-heading tabular-nums",
          value === "—" && "text-muted-foreground",
        )}
      >
        {onClick ? (
          <Button
            variant="link"
            type="button"
            className="whitespace-normal text-xl sm:text-2xl font-medium text-foreground cursor-pointer rounded-control text-left hover:underline focus-visible:outline-ring"
            onClick={onClick}
            aria-label={label + " · " + value}
          >
            {value}
          </Button>
        ) : (
          value
        )}
      </div>
      <p className={cn("mt-1 text-xs sm:text-sm text-muted-foreground", alert && "text-danger")}>{note}</p>
    </div>
  );
}

export function Figures({ children, four }: { children: ReactNode; four?: boolean }) {
  return (
    <div
      className={cn(
        "grid overflow-hidden rounded-card border border-border bg-border gap-px",
        four ? "min-[370px]:grid-cols-2 xl:grid-cols-4" : "sm:grid-cols-3",
      )}
    >
      {children}
    </div>
  );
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
    <section className="min-w-0 rounded-card border border-border bg-surface p-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <h2 className="typo-h2">{title}</h2>
          {help && <Explain title={title} {...help} />}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Table({ title, headers, children }: { title: string; headers: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm tabular-nums">
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr>
            {headers.map((text) => (
              <th
                key={text}
                scope="col"
                className="whitespace-nowrap border-b border-border py-2 pr-4 text-left font-medium text-muted-foreground last:pr-0"
              >
                {text}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border [&_td]:py-2 [&_td]:pr-4 [&_td]:whitespace-nowrap [&_td:last-child]:pr-0 [&_th]:pr-4 [&_th]:text-left [&_th]:font-medium">
          {children}
        </tbody>
      </table>
    </div>
  );
}

export const muted = "text-sm leading-relaxed text-muted-foreground";
export const companySource = "Situation renseignée dans « Données entreprise ».";
