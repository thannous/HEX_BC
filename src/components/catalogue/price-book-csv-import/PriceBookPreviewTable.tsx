"use client";

import type { PriceBookPreviewRow, PriceBookValidationResult } from "@/lib/catalogue/csv-import";
import { euroInputFromCents, formatCurrency, normalizeEstimateCurrency } from "@/lib/money";
import { measurementUnitSymbol } from "@/lib/units/normalize";

import { EmptyTableRow } from "@/components/layout/empty-state";
import { Badge, type BadgeProps } from "@/components/ui/badge";

const COLUMN_COUNT = 7;

function statusBadge(status: string): { label: string; variant: NonNullable<BadgeProps["variant"]> } {
  if (status === "valid") return { label: "Valide", variant: "success" };
  if (status === "ignored") return { label: "Ignorée (hors périmètre)", variant: "neutral" };
  return { label: "À corriger", variant: "danger" };
}

/** Said under a price whose unit the file did not give in a unit cell. */
export const PRICE_UNIT_FROM_DESIGNATION = "Unité lue dans la désignation";
export const PRICE_UNIT_DEFAULTED = "Unité absente : « u » retenue";

function unitNote(metadata: PriceBookPreviewRow["metadata"]): string | null {
  if (!metadata?.unit) return PRICE_UNIT_DEFAULTED;
  return metadata.unitFromDesignation ? PRICE_UNIT_FROM_DESIGNATION : null;
}

/**
 * The price with the unit it is for (« 24,00 €/ml »), so that a price is never read in another unit than the one the
 * offer will carry; an offer written without a unit takes the database's « u ». The amount is the one the validation
 * read, in cents, never the file's text read again: what is shown is what is sent.
 */
function PriceWithUnit({ row }: Readonly<{ row: PriceBookPreviewRow }>) {
  if (!row.values.unit_price) return <>-</>;
  const cents = row.unitPriceCents;
  if (typeof cents !== "number") return <>{row.values.unit_price}</>;
  const currency = normalizeEstimateCurrency(row.values.currency || "EUR");
  const price = currency ? formatCurrency(cents, currency) : `${euroInputFromCents(cents)} ${row.values.currency}`;
  const unit = row.metadata?.unit;
  const note = unitNote(row.metadata);
  return (
    <>
      <span className="whitespace-nowrap tabular-nums">{`${price}/${unit ? measurementUnitSymbol(unit) : "u"}`}</span>
      {note ? <span className="block text-xs text-muted-foreground">{note}</span> : null}
    </>
  );
}

export function PriceBookPreviewTable({
  validation,
}: Readonly<{
  validation: PriceBookValidationResult;
}>) {
  return (
    <section data-slot="card" className="min-w-0 overflow-hidden rounded-card border border-border bg-surface shadow-card">
      <div className="border-b border-border px-card py-section-y">
        <h3 className="text-sm font-semibold text-foreground">Aperçu — 10 premières lignes</h3>
      </div>

      <div className="table-scroll relative overflow-x-auto" role="region" aria-label="Aperçu des lignes du fichier" tabIndex={0}>
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Ligne</th>
              <th scope="col">Fournisseur</th>
              <th scope="col">Produit</th>
              <th scope="col">Prix</th>
              <th scope="col">Devise</th>
              <th scope="col">Statut</th>
              <th scope="col">Motif</th>
            </tr>
          </thead>
          <tbody>
            {validation.previewRows.length === 0 ? (
              <EmptyTableRow colSpan={COLUMN_COUNT} variant="compact" title="Aucun aperçu disponible" />
            ) : (
              validation.previewRows.map((row) => {
                const supplierCsv = row.values.supplier_name;
                const productCsv = row.values.product_reference || row.values.product_designation;
                const supplierResolved = row.resolved?.supplier_name;
                const productResolved = row.resolved?.product_name;
                const badge = statusBadge(row.status);

                return (
                  <tr key={`${row.lineNumber}-${row.values.unit_price}-${row.values.supplier_name}`}>
                    <td>{row.lineNumber}</td>
                    <td className="text-sm">
                      {supplierResolved ? (
                        <span className="inline-flex flex-wrap items-center gap-1 text-foreground">
                          {supplierResolved}
                          <Badge variant="success" size="sm">
                            OK
                          </Badge>
                          {row.metadata?.autofilledSupplier ? (
                            <Badge variant="warning" size="sm">
                              Auto
                            </Badge>
                          ) : null}
                        </span>
                      ) : supplierCsv ? (
                        <span className="text-danger">{supplierCsv}</span>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className="text-sm">
                      {productResolved ? (
                        <span className="inline-flex flex-wrap items-center gap-1 text-foreground">
                          {productResolved}
                          <Badge variant="success" size="sm">
                            OK
                          </Badge>
                        </span>
                      ) : productCsv ? (
                        <span className="text-danger">{productCsv}</span>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td><PriceWithUnit row={row} /></td>
                    <td>{row.values.currency || "EUR"}</td>
                    <td>
                      <Badge variant={badge.variant} size="sm">
                        {badge.label}
                      </Badge>
                    </td>
                    <td className="text-sm text-foreground-secondary">{row.reason ?? "-"}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
