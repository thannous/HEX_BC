"use client";

import { useState, type ReactNode } from "react";

import { LoadingState } from "@/components/layout/loading-state";
import { Disclosure } from "@/components/ui/disclosure";
import { InfoPopover } from "@/components/ui/info-popover";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { fetchAffaireSupplyCost } from "@/lib/material-requests/client";
import type {
  AffaireSupplyCost as SupplyCost,
  AffaireSupplyCostAmounts,
  AffaireSupplyCostRow,
} from "@/lib/material-requests/supply-cost-contracts";
import { formatEUR } from "@/lib/money";

import { SupplyPriceForecast } from "./SupplyPriceForecast";
import { SUPPLY_COST_ANCHOR } from "./format";
import { LoadFailure } from "./LoadFailure";
import { useRetryableLoad } from "./useRetryableLoad";
import { plural } from "@/lib/text/plural";

function rowLabel(row: AffaireSupplyCostRow): string {
  if (row.kind === "unclassified") return "Non classé";
  if (row.kind === "shipping_discount") return "Port et remises";
  return row.name ?? row.code ?? "Famille de fourniture";
}

/** Which budget the figures are read against, as the card's fact. */
function budgetSource(cost: SupplyCost): string {
  const version = cost.budget_version;
  if (!version) return "Budget en attente du devis accepté.";
  return `Budget : version ${version.version_number}${version.variant_label ? `, variante ${version.variant_label}` : ""}`;
}

/** No estimate budgets shipping and discounts: their row has neither a budget nor what is left of one. */
function shownAmounts(row: AffaireSupplyCostRow): AffaireSupplyCostAmounts {
  return row.kind === "shipping_discount" ? { ...row, budget_cents: null } : row;
}

function amountText(cents: number | null): string {
  return cents === null ? "-" : formatEUR(cents);
}

function Amount({ cents }: Readonly<{ cents: number | null }>) {
  if (cents === null) return <span className="text-muted-foreground">-</span>;
  return <>{formatEUR(cents)}</>;
}

/** Budget, ordered, pending, and what is left of the budget once both are taken out (« — » without budget). */
function AmountCells(amounts: Readonly<AffaireSupplyCostAmounts>) {
  const { budget_cents, ordered_cents, pending_cents } = amounts;
  const left = leftOf(amounts);
  return (
    <>
      <td data-figure><Amount cents={budget_cents} /></td>
      <td data-figure><Amount cents={ordered_cents} /></td>
      <td data-figure><Amount cents={pending_cents} /></td>
      <td data-figure>
        {left !== null && left < 0
          ? <span className="font-semibold text-danger">{`Dépassé de ${formatEUR(-left)}`}</span>
          : <Amount cents={left} />}
      </td>
    </>
  );
}

/** What is left of a budget once the ordered and the pending are taken out; null without budget. */
function leftOf({ budget_cents, ordered_cents, pending_cents }: AffaireSupplyCostAmounts): number | null {
  return budget_cents === null ? null : budget_cents - ordered_cents - pending_cents;
}

/**
 * The four figures of the affaire, read before anything else on the purchasing page (TI-691: the owner looked for
 * the supply cost under the list of requests and asked where it was).
 */
function Totals({ totals }: Readonly<{ totals: AffaireSupplyCostAmounts }>) {
  const left = leftOf(totals);
  const figures: Array<{ name: string; value: string; over?: boolean }> = [
    { name: "Budget", value: amountText(totals.budget_cents) },
    { name: "Commandé", value: amountText(totals.ordered_cents) },
    { name: "En cours", value: amountText(totals.pending_cents) },
    left !== null && left < 0
      ? { name: "Reste", value: `Dépassé de ${formatEUR(-left)}`, over: true }
      : { name: "Reste", value: amountText(left) },
  ];
  return (
    <KeyFigureGrid label="Coût des fournitures">
      {figures.map((figure) => (
        <KeyFigure key={figure.name} label={`${figure.name} HT`} value={figure.value} tone={figure.over ? "danger" : "default"} />
      ))}
    </KeyFigureGrid>
  );
}

function SupplyCostTable({ cost }: Readonly<{ cost: SupplyCost }>) {
  return (
    <RegisterTableScroll label="Budget et commandé par famille de fourniture">
      <table className="register-table min-w-[640px]" data-register="synthese">
        <caption className="sr-only">Budget et commandé par famille de fourniture</caption>
        <thead>
          <tr>
            <th scope="col">Famille de fourniture</th>
            <th scope="col" data-figure>Budget</th>
            <th scope="col" data-figure>Commandé</th>
            <th scope="col" data-figure>En cours</th>
            <th scope="col" data-figure>Reste</th>
          </tr>
        </thead>
        <tbody>
          {cost.rows.map((row) => (
            <tr key={`${row.kind}:${row.supply_type_id ?? ""}`}>
              <th scope="row" className="whitespace-normal">{rowLabel(row)}</th>
              <AmountCells {...shownAmounts(row)} />
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-border-strong font-semibold text-foreground">
          <tr>
            <th scope="row">Total HT</th>
            <AmountCells {...cost.totals} />
          </tr>
        </tfoot>
      </table>
    </RegisterTableScroll>
  );
}

function Section({ fact, action, children }: Readonly<{ fact?: ReactNode; action?: ReactNode; children: ReactNode }>) {
  return (
    <RegisterCard id={SUPPLY_COST_ANCHOR} title="Coût des fournitures" fact={fact} actions={action} className="scroll-mt-4">
      <div className="min-w-0 space-y-4">{children}</div>
    </RegisterCard>
  );
}

function SupplyCostBody({ cost }: Readonly<{ cost: SupplyCost }>) {
  const [open, setOpen] = useState(false);
  const unresolvedOrders = cost.not_counted.unresolved_orders;
  const hasRows = cost.rows.length > 0;
  const accepted = cost.budget_version?.accepted_count ?? 0;
  return (
    <Section
      fact={hasRows ? budgetSource(cost) : undefined}
      action={hasRows ? (
        <InfoPopover label="Calcul du coût des fournitures" title="Calcul du coût">
          <p>Commandé : bons confirmés ou reçus, au prix réel.</p>
          <p>En cours : brouillons et bons envoyés.</p>
          <p>Port et remises : comptés, sans budget.</p>
          <p>Frais généraux : hors calcul.</p>
        </InfoPopover>
      ) : undefined}
    >
      {hasRows ? (
        <Totals totals={cost.totals} />
      ) : (
        <p className="text-sm text-foreground">Aucun budget ni aucune commande pour l&apos;instant.</p>
      )}
      {accepted > 1 ? (
        <p className="text-sm text-muted-foreground">{`${accepted} versions sont acceptées : la plus haute fait le budget.`}</p>
      ) : null}
      {unresolvedOrders > 0 ? (
        <p className="text-sm text-muted-foreground">
          {plural(unresolvedOrders, "bon écarté du total faute de rattachement certain à l'affaire.",
            "bons écartés du total faute de rattachement certain à l'affaire.")}
        </p>
      ) : null}
      {hasRows || cost.budget_version ? (
        <div>
          {hasRows ? (
            <Disclosure label="Détail par famille de fourniture" open={open} onOpenChange={setOpen} className="border-t border-border-subtle">
              {open ? <SupplyCostTable cost={cost} /> : null}
            </Disclosure>
          ) : null}
          {cost.budget_version ? <SupplyPriceForecast forecast={cost.forecast} /> : null}
        </div>
      ) : null}
    </Section>
  );
}

/**
 * The supply cost of an affaire (TI-691, delivery 4): per supply type, the budget of the version the client accepted
 * face to what its orders cost (« commandé »: confirmed or received, at their real price; « en cours »: drafts and sent
 * orders, at their stored HT price). Without accepted version, there is no budget. The totals lead the
 * purchasing page; the table per supply type opens under them.
 */
export function AffaireSupplyCost({ projectId }: Readonly<{ projectId: string }>) {
  const { data: cost, error, reload } = useRetryableLoad(
    fetchAffaireSupplyCost, projectId, "Le coût des fournitures n'a pas pu être chargé.",
  );

  if (error && !cost) {
    return (
      <Section>
        <LoadFailure title="Le coût des fournitures n'a pas pu être affiché." message={error} onRetry={reload} />
      </Section>
    );
  }
  if (!cost) {
    return (
      <Section>
        <LoadingState label="Calcul du coût des fournitures…" />
      </Section>
    );
  }
  return <SupplyCostBody cost={cost} />;
}
