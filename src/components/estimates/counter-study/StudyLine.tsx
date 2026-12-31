"use client";

import { memo } from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { simulate, statuses, type StudyFile, type StudyRow } from "@/lib/estimates/counter-study";
import { euroInputFromCents, formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { StudyEvidence } from "./StudyEvidence";
import css from "./study.module.css";

type Kind = StudyFile["records"][number]["kind"];
const digits = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 4 });

export function quantity(value: number | null, unit: string) {
  return value === null ? "" : digits.format(value) + " " + unit;
}
export function editable(row: StudyRow) {
  return row.kind === "missing" || row.kind === "add";
}

type Props = {
  row: StudyRow;
  edit: string | undefined;
  plans?: StudyFile["plans"];
  reviewable: boolean;
  currency: SupportedEstimateCurrency;
  classify: (row: StudyRow, kind: Kind) => void;
  changePrice: (id: string, value: string) => void;
};

// The list is not paged: memoised so that a typed price only renders its own line.
export const StudyLine = memo(function StudyLine({
  row,
  edit,
  plans,
  reviewable,
  currency,
  classify,
  changePrice,
}: Props) {
  const value = simulate(row, edit);
  const invalid = !!edit?.trim() && value === null;
  const money = (cents: number) => formatCurrency(cents, currency);
  return (
    <div className={css.line}>
      <div className={css.lineTitle}>
        <span className={css.badge} data-kind={row.kind}>
          {statuses[row.kind]}
        </span>
        <small>
          {row.section} - {row.level} - {row.network}
        </small>
        <b>{row.title}</b>
        <StudyEvidence row={row} plans={plans} />
        {reviewable && (
          <label className={css.review}>
            Décision locale
            <NativeSelect
              size="sm"
              value={row.kind}
              onChange={(e) => classify(row, e.target.value as Kind)}
            >
              <option value="check">À vérifier</option>
              {row.quantity && row.unit && <option value="add">Simuler en complément</option>}
              <option value="sold">Déjà vendu</option>
              <option value="excluded">Écarter</option>
            </NativeSelect>
          </label>
        )}
      </div>
      <span>{quantity(row.quantity, row.unit)}</span>
      <div>
        {editable(row) && row.quantity && row.quantity > 0 ? (
          <>
            <Input
              size="sm"
              aria-label={"PU simulé " + row.title}
              inputMode="decimal"
              maxLength={11}
              placeholder="À saisir"
              aria-invalid={invalid}
              value={edit ?? (row.price ? euroInputFromCents(row.price) : "")}
              onChange={(e) => changePrice(row.id, e.target.value)}
            />
            {invalid && (
              <small role="alert" className={css.error}>
                Vérifiez le PU et le montant.
              </small>
            )}
          </>
        ) : row.price && row.kind === "priced" ? (
          money(row.price)
        ) : (
          "-"
        )}
      </div>
      <b className={editable(row) ? css.accent : undefined}>
        {row.kind === "priced" ? money(row.base) : value !== null ? "+ " + money(value) : "-"}
        {editable(row) && (
          <small>
            {value === null
              ? "En attente"
              : row.approved && edit === undefined
                ? "PU validé - relevé"
                : "Hypothèse"}
          </small>
        )}
      </b>
    </div>
  );
});
