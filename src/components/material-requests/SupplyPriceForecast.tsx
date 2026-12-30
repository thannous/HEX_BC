"use client";

import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { InfoPopover } from "@/components/ui/info-popover";
import { RegisterTableScroll } from "@/components/ui/register-card";
import type { SupplyForecast } from "@/lib/material-requests/supply-cost-contracts";
import { formatEUR } from "@/lib/money";
import { displayUnit } from "@/lib/units/display";

import { formatQuantity } from "./format";

const PAGE_SIZE = 25;

export function SupplyPriceForecast({
  forecast,
}: Readonly<{ forecast?: SupplyForecast | null }>) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const rows = forecast?.rows ?? [];
  return (
    <Disclosure label="Surcoûts prévisibles par article" open={open} onOpenChange={setOpen}
      className="border-t border-border-subtle">
        {open && forecast?.order_scope === "own" && (
          <p className="mb-2 text-sm text-muted-foreground">
            Calculé sur vos bons seulement ; un administrateur voit tous les bons de l&apos;affaire.
          </p>
        )}
        {open &&
          (!forecast?.available ? (
            <p className="text-sm text-muted-foreground">
              Le détail par article est indisponible pour cette affaire.
            </p>
          ) : rows.length === 0 ? (
            <p className="text-sm">
              Aucun surcoût prévisible sur les quantités restant à acheter.
            </p>
          ) : (
            <div className="space-y-4">
              <RegisterTableScroll label="Surcoûts prévisibles par article">
                <table className="register-table" data-register="synthese">
                  <caption className="sr-only">
                    Surcoûts prévisibles par article
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Article du devis</th>
                      <th scope="col" data-figure>Reste à acheter</th>
                      <th scope="col" data-figure>Prix d&apos;achat du devis HT</th>
                      <th scope="col" data-figure>Offre fournisseur HT</th>
                      <th scope="col" data-figure>
                        <span className="inline-flex items-center gap-1">
                          Surcoût prévisible HT
                          <InfoPopover size="sm" label="Calcul du surcoût" title="Calcul du surcoût">
                            <p>Reste à acheter : quantités du devis moins celles des bons.</p>
                            <p>Surcoût : prix du fournisseur, conditionnement compris, moins prix d&apos;achat du devis avant coefficients.</p>
                          </InfoPopover>
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, limit).map((row) => (
                      <tr key={row.item_id}>
                        <th scope="row" className="min-w-48 whitespace-normal">{row.title}</th>
                        <td data-figure>
                          {row.remaining === null
                            ? "-"
                            : `${formatQuantity(row.remaining)} ${displayUnit(row.unit)}`}
                        </td>
                        <td data-figure>
                          {row.base_cents === null
                            ? "-"
                            : `${formatEUR(row.base_cents)} / ${displayUnit(row.unit ?? "?")}`}
                        </td>
                        <td data-figure>
                          {row.price_cents === null ? (
                            "-"
                          ) : (
                            <>
                              <span>
                                {formatQuantity(row.purchase_qty)} ×{" "}
                                {formatEUR(row.price_cents)} /{" "}
                                {displayUnit(row.purchase_unit)}
                              </span>
                              <span className="block font-sans text-xs whitespace-normal">
                                {row.supplier} {row.reference}
                              </span>
                              {row.product_id && (
                                <Link
                                  className="font-sans text-xs text-primary underline"
                                  prefetch={false}
                                  href={`/dashboard/prices?product_id=${row.product_id}`}
                                >
                                  Voir les tarifs de l&apos;article
                                </Link>
                              )}
                            </>
                          )}
                        </td>
                        <td data-figure>
                          {row.reason ? (
                            <>
                              <strong>À vérifier</strong>
                              <span className="block font-sans text-xs whitespace-normal">
                                {row.reason}
                              </span>
                            </>
                          ) : (
                            row.overrun_cents !== null && (
                              <strong>{formatEUR(row.overrun_cents)}</strong>
                            )
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </RegisterTableScroll>
              {rows.length > limit && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLimit(limit + PAGE_SIZE)}
                >
                  Afficher les articles suivants ({limit} sur {rows.length})
                </Button>
              )}
            </div>
          ))}
    </Disclosure>
  );
}
